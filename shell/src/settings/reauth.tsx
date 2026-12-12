// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ReauthRequest } from '@cloudillo/core'
import {
	ActionBar,
	Alert,
	Button,
	Dialog,
	Field,
	PasswordInput,
	useApi,
	VBox
} from '@cloudillo/react'
import { browserSupportsWebAuthn, startAuthentication } from '@simplewebauthn/browser'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { webAuthnErrorMessage } from '../auth/auth.js'
import { IcPasskey } from '../icons.js'

export interface ReauthOptions {
	description?: string
	allowWithMfa?: boolean
}
export type ReauthPrompt = (opts?: ReauthOptions) => Promise<ReauthRequest | undefined>

/** Re-authentication the server requires for an unscoped API key or a new passkey (403
 *  without it): the password or a fresh passkey assertion. For API keys it is refused outright
 *  while TOTP is enrolled or MFA is required; the prompt option `allowWithMfa` (passkey
 *  enrollment) skips that, and its `description` overrides the hook's default.
 *  Render the returned node; the prompt resolves `undefined` when the user cancels. */
export function useReauth(description?: string): [React.ReactNode, ReauthPrompt] {
	const { t } = useTranslation()
	const { api } = useApi()
	const resolveRef = React.useRef<(reauth: ReauthRequest | undefined) => void>(undefined)
	const [open, setOpen] = React.useState(false)
	const [password, setPassword] = React.useState('')
	// undefined until `getTotp` answers; on failure the server decides
	const [refused, setRefused] = React.useState<boolean | undefined>()
	const [error, setError] = React.useState<string>()
	const [opts, setOpts] = React.useState<ReauthOptions>({})
	const promptSeq = React.useRef(0)

	const prompt = React.useCallback<ReauthPrompt>(
		(nextOpts = {}) => {
			// A still-pending caller is settled as cancelled
			resolveRef.current?.(undefined)
			setOpts(nextOpts)
			setPassword('')
			setError(undefined)
			setOpen(true)
			// Only the latest prompt's TOTP answer may land
			const seq = ++promptSeq.current
			if (nextOpts.allowWithMfa) {
				setRefused(false)
			} else {
				// Unsubmittable until `getTotp` answers; with no client it never does
				setRefused(undefined)
				api?.auth.getTotp().then(
					(status) => {
						if (seq !== promptSeq.current) return
						setRefused(
							status.enrolled ||
								status.mode === 'required' ||
								status.mode === 'unknown'
						)
					},
					() => {
						if (seq === promptSeq.current) setRefused(false)
					}
				)
			}
			return new Promise((resolve) => {
				resolveRef.current = resolve
			})
		},
		[api]
	)

	function finish(reauth: ReauthRequest | undefined) {
		setOpen(false)
		setPassword('')
		resolveRef.current?.(reauth)
		resolveRef.current = undefined
	}

	async function onPasskey() {
		if (!api) return
		setError(undefined)
		try {
			const challenge = await api.auth.getWebAuthnLoginChallenge()
			const response = await startAuthentication({
				optionsJSON: challenge.options as Parameters<
					typeof startAuthentication
				>[0]['optionsJSON']
			})
			finish({ webauthn: { token: challenge.token, response } })
		} catch (err) {
			const msg = webAuthnErrorMessage(err, t)
			if (msg) setError(msg)
		}
	}

	const canSubmit = refused === false && !!password
	const node = (
		<Dialog
			open={open}
			onClose={() => finish(undefined)}
			title={t('Confirm your identity')}
			description={
				opts.description ??
				description ??
				t('Creating a full-access API key requires re-authentication.')
			}
			onSubmit={() => {
				if (canSubmit) finish({ password })
			}}
			footer={
				<ActionBar>
					<Button onClick={() => finish(undefined)}>{t('Cancel')}</Button>
					{!refused && browserSupportsWebAuthn() && (
						<Button icon={<IcPasskey />} onClick={onPasskey}>
							{t('Use passkey')}
						</Button>
					)}
					<Button type="submit" color="primary" disabled={!canSubmit}>
						{t('Confirm')}
					</Button>
				</ActionBar>
			}
		>
			<VBox gap={3}>
				{error && <Alert color="error">{error}</Alert>}
				{refused ? (
					<Alert color="error">
						{t(
							'Full-access API keys are unavailable while two-factor authentication is enabled or required. Choose at least one scope instead.'
						)}
					</Alert>
				) : (
					<Field label={t('Password')}>
						<PasswordInput
							autoComplete="current-password"
							value={password}
							onChange={(evt) => setPassword(evt.target.value)}
						/>
					</Field>
				)}
			</VBox>
		</Dialog>
	)
	return [node, prompt]
}

// vim: ts=4
