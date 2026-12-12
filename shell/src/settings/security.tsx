// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	type ApiClient,
	errorMessage,
	FetchError,
	type SigningKey,
	setApiToken,
	type TotpEnrollResult,
	type TotpStatus,
	type WebAuthnCredential
} from '@cloudillo/core'
import {
	ActionBar,
	Alert,
	Badge,
	Button,
	Field,
	HBox,
	IcAdd,
	IcDelete,
	IcRefresh,
	Input,
	InputGroup,
	List,
	ListItem,
	LoadError,
	LoadingSpinner,
	Panel,
	PasswordInput,
	PasswordStrengthBar,
	Text,
	useApi,
	useAuth,
	useDialog,
	useToast,
	VBox
} from '@cloudillo/react'
import { browserSupportsWebAuthn } from '@simplewebauthn/browser'
import * as React from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'

import { AuditCategorySwitches } from '../audit/audit-log.js'
import { deviceName, TotpCodeField, TotpEnrollInfo } from '../auth/auth.js'
import { useCtx } from '../context/index.js'
import { IcApiKey, IcPasskey } from '../icons.js'
import {
	deleteApiKey as swDeleteApiKey,
	getApiKey as swGetApiKey,
	installToken,
	setApiKey as swSetApiKey
} from '../pwa.js'
import { settingsPath } from '../routes.js'
import { registerPasskey } from './passkey.js'
import { finishPasswordChange } from './password-change.js'
import { useReauth } from './reauth.js'
import { SettingsDenied, SwitchRow, useSettings } from './settings.js'

/** TOTP enroll / status / disable. Hidden while the server's `auth.mfa` is off and the
 *  user has nothing to disable (`GET /auth/totp` carries the mode; users cannot read it). */
export function TwoFactorPanel({
	onStatus,
	onAddPasskey
}: {
	onStatus?: (s: TotpStatus) => void
	onAddPasskey?: () => void
}) {
	const { t } = useTranslation()
	const { api } = useApi()
	const { error: toastError } = useToast()
	const [status, setStatus] = React.useState<TotpStatus>()
	const [enroll, setEnroll] = React.useState<TotpEnrollResult>()
	const [disabling, setDisabling] = React.useState(false)
	const [code, setCode] = React.useState('')
	const [busy, setBusy] = React.useState(false)
	const [justEnrolled, setJustEnrolled] = React.useState(false)

	React.useEffect(
		function reportStatus() {
			if (status) onStatus?.(status)
		},
		[status, onStatus]
	)

	React.useEffect(
		function loadTotp() {
			if (!api) return
			api.auth.getTotp().then(setStatus, (err) => {
				console.error('Failed to load TOTP status:', err)
			})
		},
		[api]
	)

	/** The server answers a bare 403 for a wrong code *and* for a mode that changed under
	 *  us, so `forbidden` is the caller's best guess and the status is re-read on any 403. */
	async function run(fn: (api: ApiClient) => Promise<void>, forbidden: string) {
		if (!api) return
		setBusy(true)
		try {
			await fn(api)
		} catch (err) {
			const isForbidden = err instanceof FetchError && err.httpStatus === 403
			toastError(
				isForbidden ? forbidden : err instanceof Error ? err.message : t('Failed to save')
			)
			if (isForbidden) {
				api.auth.getTotp().then(setStatus, (err) => {
					console.error('Failed to reload TOTP status:', err)
				})
			}
		} finally {
			setBusy(false)
			setCode('')
		}
	}

	if (!status || (status.mode === 'off' && !status.enrolled)) return null

	const codeReady = code.length === 6

	return (
		<Panel
			title={t('Two-factor authentication')}
			description={t(
				'Ask for a code from an authenticator app when you sign in with a password.'
			)}
		>
			<VBox gap={3}>
				<HBox gap={2} align="center">
					{status.enrolled ? (
						<Badge color="success">{t('Enabled')}</Badge>
					) : (
						<Badge>{t('Not enabled')}</Badge>
					)}
					{status.mode === 'required' && (
						<Text size="sm" emphasis="muted">
							{t('Required by the server administrator.')}
						</Text>
					)}
				</HBox>

				{justEnrolled && status.enrolled && (
					<Alert color="info" compact>
						<VBox gap={2}>
							<Text>
								{t(
									'Keep a way back in: add a passkey, or ask your server administrator to reset two-factor if you lose this device.'
								)}
							</Text>
							{onAddPasskey && (
								<HBox>
									<Button size="sm" icon={<IcPasskey />} onClick={onAddPasskey}>
										{t('Add passkey')}
									</Button>
								</HBox>
							)}
						</VBox>
					</Alert>
				)}

				{status.enrolled ? (
					status.mode !== 'required' &&
					status.mode !== 'unknown' &&
					(disabling ? (
						<>
							<TotpCodeField value={code} onChange={setCode} />
							<ActionBar>
								<Button
									onClick={() => {
										setDisabling(false)
										setCode('')
									}}
								>
									{t('Cancel')}
								</Button>
								<Button
									color="error"
									loading={busy}
									disabled={!codeReady}
									onClick={() =>
										run(async (api) => {
											setStatus(await api.auth.totpDisable({ code }))
											setDisabling(false)
										}, t('Invalid code. Please try again.'))
									}
								>
									{t('Disable')}
								</Button>
							</ActionBar>
						</>
					) : (
						<ActionBar>
							<Button color="error" onClick={() => setDisabling(true)}>
								{t('Disable two-factor authentication')}
							</Button>
						</ActionBar>
					))
				) : enroll ? (
					<>
						<TotpEnrollInfo secret={enroll.secret} otpauthUri={enroll.otpauthUri} />
						<TotpCodeField value={code} onChange={setCode} />
						<ActionBar>
							<Button
								onClick={() => {
									setEnroll(undefined)
									setCode('')
								}}
							>
								{t('Cancel')}
							</Button>
							<Button
								color="primary"
								loading={busy}
								disabled={!codeReady}
								onClick={() =>
									run(async (api) => {
										setStatus(await api.auth.totpEnrollConfirm({ code }))
										setEnroll(undefined)
										setJustEnrolled(true)
									}, t('Invalid code. Please try again.'))
								}
							>
								{t('Verify')}
							</Button>
						</ActionBar>
					</>
				) : (
					<ActionBar>
						<Button
							color="primary"
							loading={busy}
							onClick={() =>
								run(async (api) => {
									setEnroll(await api.auth.totpEnrollStart())
								}, t('Two-factor authentication is not available right now.'))
							}
						>
							{t('Enable')}
						</Button>
					</ActionBar>
				)}
			</VBox>
		</Panel>
	)
}

/** Profile signing keys: list, rotate, revoke verify-only keys. Owner-only on the server. */
function SigningKeysPanel() {
	const { t } = useTranslation()
	const { api } = useApi()
	const dialog = useDialog()
	const { error: toastError } = useToast()
	const [keys, setKeys] = React.useState<SigningKey[]>()

	const loadKeys = React.useCallback(
		async function loadKeys() {
			if (!api) return
			try {
				setKeys(await api.auth.listSigningKeys())
			} catch (err) {
				// Owner-only endpoint: other users simply get no panel
				if (err instanceof FetchError && err.httpStatus === 403) return
				toastError(errorMessage(err))
			}
		},
		[api, toastError]
	)

	React.useEffect(() => {
		void loadKeys()
	}, [loadKeys])

	async function run(action: () => Promise<unknown>) {
		try {
			await action()
		} catch (err) {
			toastError(errorMessage(err))
		}
		await loadKeys()
	}

	async function rotateKey() {
		if (!api) return
		const confirmed = await dialog.confirm(
			t('Rotate signing key?'),
			t(
				'A new key will sign your actions from now on. The current key becomes verify-only, so everything signed with it stays valid.'
			),
			{ confirmLabel: t('Rotate') }
		)
		if (confirmed) await run(() => api.auth.rotateSigningKey())
	}

	async function revokeKey(keyId: string) {
		if (!api) return
		const confirmed = await dialog.confirm(
			t('Revoke signing key?'),
			t(
				'Actions signed with this key will no longer verify at other servers. This cannot be undone.'
			),
			{ color: 'error', confirmLabel: t('Revoke') }
		)
		if (confirmed) await run(() => api.auth.revokeSigningKey(keyId))
	}

	if (!keys) return null
	return (
		<Panel
			title={t('Signing keys')}
			description={t('Keys that sign your actions so other servers can verify them.')}
			actions={
				<Button size="sm" icon={<IcRefresh />} onClick={rotateKey}>
					{t('Rotate key')}
				</Button>
			}
		>
			<List variant="divided">
				{keys.map((key) => (
					<ListItem
						key={key.keyId}
						leading={<IcApiKey />}
						title={
							<>
								{key.keyId}{' '}
								{key.status === 'active' ? (
									<Badge size="sm" color="success" className="ms-1">
										{t('Active')}
									</Badge>
								) : key.status === 'verifyOnly' ? (
									<Badge size="sm" className="ms-1">
										{t('Verify-only')}
									</Badge>
								) : (
									<Badge size="sm" color="error" className="ms-1">
										{t('Revoked')}
									</Badge>
								)}
							</>
						}
						subtitle={t('Created {{date}}', {
							date: new Date(key.createdAt).toLocaleDateString()
						})}
						trailing={
							key.status === 'verifyOnly' && (
								<Button
									variant="ghost"
									size="sm"
									className="danger-hover"
									icon={<IcDelete />}
									aria-label={t('Revoke')}
									onClick={() => revokeKey(key.keyId)}
								/>
							)
						}
					/>
				))}
			</List>
		</Panel>
	)
}

/** Tenant-level audit category choice; the categories come from the owner's audit list */
function AuditCategoriesPanel() {
	const { t } = useTranslation()
	const { api } = useApi()
	const { error: toastError } = useToast()
	const [auth] = useAuth()
	// The tenant category setting is SADM-only on the server
	const isSiteAdmin = !!auth?.roles?.includes('SADM')
	const [tenantCategories, setTenantCategories] = React.useState<string[]>()
	const [globalCategories, setGlobalCategories] = React.useState<string[]>([])

	React.useEffect(() => {
		if (!api) return
		api.auth.listAudit({ limit: 1 }).then(
			(res) => {
				setTenantCategories(res.data.tenantCategories)
				setGlobalCategories(res.data.globalCategories)
			},
			(err) => {
				// Owner-only endpoint: other users simply get no panel
				if (err instanceof FetchError && err.httpStatus === 403) return
				toastError(errorMessage(err))
			}
		)
	}, [api, toastError])

	async function saveCategories(next: string[]) {
		if (!api) return
		await api.settings.update('audit.tenant_categories', { value: next })
		setTenantCategories(next)
	}

	if (!tenantCategories) return null
	return (
		<Panel
			title={t('Security log')}
			description={
				isSiteAdmin
					? t('Choose which extra security events are logged for your account.')
					: t(
							'Security events logged for your account. The server administrator chooses the categories.'
						)
			}
		>
			<AuditCategorySwitches
				enabled={tenantCategories}
				locked={globalCategories}
				readOnly={!isSiteAdmin}
				onSave={saveCategories}
			/>
		</Panel>
	)
}

export function SecuritySettings() {
	const { t } = useTranslation()
	const [auth, setAuth] = useAuth()
	const { api } = useApi()
	const dialog = useDialog()
	const { settings, onSettingChange, denied, error, refresh } = useSettings(['sec', 'auth'])
	// auth.remember_days is PermissionLevel::Admin: listed to every owner, writable by SADM only.
	// Only the remember-days field reads settings, so its load state gates that field alone.
	const isSiteAdmin = !!auth?.roles?.includes('SADM')

	// Password change state
	const [currentPassword, setCurrentPassword] = React.useState('')
	const [newPassword, setNewPassword] = React.useState('')
	const [confirmNewPassword, setConfirmNewPassword] = React.useState('')
	const [passwordError, setPasswordError] = React.useState<string | undefined>()

	// WebAuthn state
	const [passkeys, setPasskeys] = React.useState<WebAuthnCredential[]>([])
	const [passkeysError, setPasskeysError] = React.useState<unknown>()
	const [passkeyDescription, setPasskeyDescription] = React.useState('')
	const [isAddingPasskey, setIsAddingPasskey] = React.useState(false)
	const [webAuthnSupported] = React.useState(() => browserSupportsWebAuthn())

	const keysPath = settingsPath(useCtx().base, 'keys')

	const [stayLoggedIn, setStayLoggedIn] = React.useState(false)
	const [totpBlocks, setTotpBlocks] = React.useState(false)
	const onTotpStatus = React.useCallback((s: TotpStatus) => {
		setTotpBlocks(s.enrolled || s.mode === 'required' || s.mode === 'unknown')
	}, [])
	const stayLoggedInBlocked = !stayLoggedIn && totpBlocks
	const [currentDeviceKeyPrefix, setCurrentDeviceKeyPrefix] = React.useState<string | undefined>()

	const [reauthDialog, promptReauth] = useReauth(
		t('Keeping you logged in on this device requires re-authentication.')
	)

	React.useEffect(
		function loadCredentials() {
			if (!api) return
			loadPasskeys()
			checkStayLoggedIn()
		},
		[api]
	)

	async function loadPasskeys() {
		if (!api) return
		try {
			const credentials = await api.auth.listWebAuthnCredentials()
			setPasskeys(credentials)
			setPasskeysError(undefined)
		} catch (err) {
			console.error('Failed to load passkeys:', err)
			setPasskeysError(err)
		}
	}

	async function checkStayLoggedIn() {
		const storedKey = await swGetApiKey()
		setStayLoggedIn(!!storedKey)
		if (storedKey) {
			setCurrentDeviceKeyPrefix(storedKey.substring(0, 8))
		} else {
			setCurrentDeviceKeyPrefix(undefined)
		}
	}

	async function addPasskey() {
		if (!api) return
		const reauth = await promptReauth({
			description: t('Adding a passkey requires re-authentication.'),
			allowWithMfa: true
		})
		if (!reauth) return
		setIsAddingPasskey(true)

		try {
			await registerPasskey(api, passkeyDescription || undefined, reauth)

			setPasskeyDescription('')
			await loadPasskeys()

			await dialog.tell(
				t('Passkey added'),
				t('Your passkey has been registered successfully.')
			)
		} catch (err: unknown) {
			console.error('Failed to add passkey:', err)
			// NotAllowedError means user cancelled - don't show error
			if (err instanceof Error && err.name !== 'NotAllowedError') {
				await dialog.tell(t('Error'), err.message || t('Failed to add passkey'))
			}
		} finally {
			setIsAddingPasskey(false)
		}
	}

	async function deletePasskey(credentialId: string) {
		if (!api) return

		const confirmed = await dialog.confirm(
			t('Delete passkey?'),
			t(
				'This passkey will be permanently removed. You may lose access to your account if this is your only authentication method.'
			),
			{ color: 'error', confirmLabel: t('Delete') }
		)

		if (!confirmed) return

		try {
			await api.auth.deleteWebAuthnCredential(credentialId)
			await loadPasskeys()
		} catch (err: unknown) {
			if (err instanceof Error) {
				await dialog.tell(t('Error'), err.message || t('Failed to delete passkey'))
			}
		}
	}

	async function toggleStayLoggedIn(enabled: boolean) {
		if (!api) return

		if (enabled) {
			// Show security warning
			const confirmed = await dialog.confirm(
				t('Enable stay logged in?'),
				t(
					'This will create an API key stored on this device. Only use this on trusted devices. Anyone with access to this device will be able to access your account.'
				),
				{ confirmLabel: t('Enable') }
			)

			if (!confirmed) return
			const reauth = await promptReauth()
			if (!reauth) return

			try {
				// Create API key with device info as name
				const result = await api.auth.createApiKey({
					name: deviceName(),
					reauth
				})

				// Store the plaintext key in SW encrypted storage
				await swSetApiKey(result.plaintextKey)
				setStayLoggedIn(true)
				setCurrentDeviceKeyPrefix(result.plaintextKey.substring(0, 8))
			} catch (err: unknown) {
				if (err instanceof Error) {
					await dialog.tell(t('Error'), err.message || t('Failed to create API key'))
				}
			}
		} else {
			// Find and delete the API key for this device. Fetch a fresh list
			// from the server — a cached list can be stale if another
			// session rotated keys, and a stale find() would silently leak an
			// active server-side key while we delete only the local SW copy.
			if (currentDeviceKeyPrefix) {
				try {
					const freshKeys = await api.auth.listApiKeys()
					const matchingKey = freshKeys.find(
						(k) => k.keyPrefix === currentDeviceKeyPrefix
					)
					if (matchingKey) {
						await api.auth.deleteApiKey(matchingKey.id)
					}
				} catch (err) {
					// Dropping only the local copy would leave an active server-side
					// key nobody can see or revoke from this device. Keep both and
					// let the user retry.
					console.error('Failed to delete API key:', err)
					await dialog.tell(
						t('Error'),
						err instanceof Error && err.message
							? err.message
							: t('Failed to remove the API key from the server. Please try again.')
					)
					return
				}
			}

			await swDeleteApiKey()
			setStayLoggedIn(false)
			setCurrentDeviceKeyPrefix(undefined)
		}
	}

	async function onChangePassword() {
		if (!api) return
		setPasswordError(undefined)
		try {
			// Older sessions and remembered-kind keys die with the change; user keys ("Stay logged
			// in") survive. Ask for a fresh remembered key when this device holds any key, and
			// settle which kind it was from the key list afterwards.
			const storedKey = await swGetApiKey()
			const res = await api.auth.changePassword({
				currentPassword,
				newPassword,
				...(storedKey ? { remember: true, deviceName: deviceName() } : {})
			})
			const prefix = await finishPasswordChange(res, storedKey, {
				setApiToken,
				setAuth,
				installToken,
				listApiKeys: () => api.auth.listApiKeys(),
				deleteApiKey: (id) => api.auth.deleteApiKey(id),
				storeKey: swSetApiKey,
				forgetKey: () => swDeleteApiKey()
			})
			setCurrentDeviceKeyPrefix(prefix)
			setStayLoggedIn(!!prefix)
			setCurrentPassword('')
			setNewPassword('')
			setConfirmNewPassword('')
			await dialog.tell(
				t('Password changed'),
				t('Your password has been changed successfully.')
			)
		} catch (err) {
			setPasswordError(err instanceof Error ? err.message : t('Failed to change password'))
		}
	}

	return (
		<>
			{reauthDialog}
			<Panel title={t('Change password')}>
				<VBox gap={2}>
					<Field
						label={t('Current password')}
						orientation="horizontal"
						id="sec-current-password"
					>
						<PasswordInput
							id="sec-current-password"
							name="sec.current_password"
							autoComplete="current-password"
							value={currentPassword}
							onChange={(evt) => {
								setCurrentPassword(evt.target.value)
								setPasswordError(undefined)
							}}
						/>
					</Field>
					<Field label={t('New password')} orientation="horizontal" id="sec-new-password">
						<PasswordInput
							id="sec-new-password"
							name="sec.new_password"
							autoComplete="new-password"
							value={newPassword}
							onChange={(evt) => {
								setNewPassword(evt.target.value)
								setPasswordError(undefined)
							}}
						/>
					</Field>
					<PasswordStrengthBar password={newPassword} align="right" />
					<Field
						label={t('Confirm new password')}
						orientation="horizontal"
						id="sec-confirm-new-password"
						error={
							confirmNewPassword && newPassword !== confirmNewPassword
								? t('Passwords do not match')
								: undefined
						}
					>
						<PasswordInput
							id="sec-confirm-new-password"
							name="sec.confirm_new_password"
							autoComplete="new-password"
							value={confirmNewPassword}
							onChange={(evt) => {
								setConfirmNewPassword(evt.target.value)
								setPasswordError(undefined)
							}}
						/>
					</Field>
					{passwordError && <Alert color="error">{passwordError}</Alert>}
					<ActionBar>
						<Button
							color="primary"
							disabled={
								!currentPassword ||
								!newPassword ||
								!confirmNewPassword ||
								newPassword !== confirmNewPassword ||
								newPassword.length < 8
							}
							onClick={onChangePassword}
						>
							{t('Change password')}
						</Button>
					</ActionBar>
				</VBox>
			</Panel>

			{webAuthnSupported && (
				<Panel
					title={t('Passkeys')}
					description={t(
						'Use biometric authentication or security keys for passwordless login.'
					)}
				>
					{!!passkeysError && passkeys.length === 0 && (
						<LoadError
							error={passkeysError}
							onRetry={loadPasskeys}
							title={t("Couldn't load passkeys")}
						/>
					)}
					{passkeys.length > 0 && (
						<List variant="divided">
							{passkeys.map((pk) => (
								<ListItem
									key={pk.credentialId}
									leading={<IcPasskey />}
									title={pk.description}
									trailing={
										<Button
											variant="ghost"
											size="sm"
											className="danger-hover"
											icon={<IcDelete />}
											aria-label={t('Delete passkey')}
											onClick={() => deletePasskey(pk.credentialId)}
										/>
									}
								/>
							))}
						</List>
					)}

					<InputGroup className="mt-3">
						<Input
							aria-label={t('Passkey name (optional)')}
							placeholder={t('Passkey name (optional)')}
							value={passkeyDescription}
							onChange={(e) => setPasskeyDescription(e.target.value)}
						/>
						<Button
							color="primary"
							icon={<IcAdd />}
							loading={isAddingPasskey}
							onClick={addPasskey}
						>
							{t('Add passkey')}
						</Button>
					</InputGroup>
				</Panel>
			)}

			<TwoFactorPanel
				onStatus={onTotpStatus}
				onAddPasskey={webAuthnSupported ? addPasskey : undefined}
			/>

			<Panel title={t('Stay logged in')}>
				<List variant="divided">
					<SwitchRow
						checked={stayLoggedIn}
						disabled={stayLoggedInBlocked}
						onChange={(e) => toggleStayLoggedIn(e.target.checked)}
						label={t('Keep me logged in on this device')}
						description={
							stayLoggedInBlocked
								? t(
										'Not available while two-factor authentication is on. Use "Remember me on this device" when you sign in instead.'
									)
								: undefined
						}
					/>
				</List>
				<Alert color="warning" compact>
					{t(
						'Only enable this on personal, trusted devices. The login credentials will be stored locally.'
					)}
				</Alert>
				{isSiteAdmin && denied && <SettingsDenied />}
				{isSiteAdmin && !denied && !!error && (
					<LoadError
						error={error}
						onRetry={refresh}
						title={t("Couldn't load these settings")}
					/>
				)}
				{isSiteAdmin && !denied && !error && !settings && <LoadingSpinner />}
				{isSiteAdmin && !denied && !error && settings && (
					<Field
						label={t('Remember devices for (days)')}
						orientation="horizontal"
						hint={t(
							'How long a kept login stays valid on a device. 0 turns "stay logged in" off.'
						)}
					>
						<Input
							className="w-sm"
							name="auth.remember_days"
							type="number"
							min="0"
							value={String(settings['auth.remember_days'] ?? 30)}
							onChange={onSettingChange}
						/>
					</Field>
				)}
			</Panel>

			<Text emphasis="muted">
				<Trans
					i18nKey="API keys moved to <0>Access keys</0>"
					components={[<Link key="k" to={keysPath} />]}
				/>
			</Text>

			<SigningKeysPanel />

			<AuditCategoriesPanel />
		</>
	)
}

// vim: ts=4
