// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { downloadBlob, type ExportStatus, errorMessage, FetchError } from '@cloudillo/core'
import {
	Button,
	Field,
	IcDownload,
	List,
	LoadError,
	LoadingSpinner,
	NativeSelect,
	Panel,
	Text,
	useApi,
	useToast,
	type VisibilityCode,
	VisibilitySelect
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { useActiveCommunity } from '../context/index.js'
import { formatBytes } from '../utils.js'
import { DefaultRelationField } from './default-relation-field.js'
import { SwitchRow, useSettings } from './settings.js'

const EXPORT_POLL_MS = 5000
// `msg.send_read_receipts` lives under the `msg` prefix (backend `cloudillo-profile` settings.rs)
const PRIVACY_PREFIXES = ['profile', 'msg']

/** "Download my data": request → poll while pending → download the ZIP. Tenant-only on the server. */
export function DataExportPanel() {
	const { t } = useTranslation()
	const { api } = useApi()
	const { error: toastError } = useToast()
	// undefined = loading, null = no export yet
	const [status, setStatus] = React.useState<ExportStatus | null>()
	const [hidden, setHidden] = React.useState(false)
	const [busy, setBusy] = React.useState(false)
	// Toast a persistent error once, not on every poll
	const failedRef = React.useRef(false)

	const loadStatus = React.useCallback(
		async function loadStatus() {
			if (!api) return
			try {
				setStatus(await api.auth.getExport())
				failedRef.current = false
			} catch (err) {
				if (err instanceof FetchError && err.httpStatus === 404) setStatus(null)
				else if (err instanceof FetchError && err.httpStatus === 403) setHidden(true)
				else {
					if (!failedRef.current) toastError(errorMessage(err))
					failedRef.current = true
				}
			}
		},
		[api, toastError]
	)

	React.useEffect(() => {
		void loadStatus()
	}, [loadStatus])

	const pending = status?.status === 'pending'
	React.useEffect(() => {
		if (!pending) return
		const timer = setInterval(() => void loadStatus(), EXPORT_POLL_MS)
		return () => clearInterval(timer)
	}, [pending, loadStatus])

	async function requestExport() {
		if (!api) return
		setBusy(true)
		try {
			setStatus(await api.auth.requestExport())
		} catch (err) {
			// Already pending: show it and start polling
			if (err instanceof FetchError && err.httpStatus === 409) await loadStatus()
			else toastError(errorMessage(err))
		} finally {
			setBusy(false)
		}
	}

	async function download() {
		if (!api) return
		setBusy(true)
		try {
			downloadBlob(await api.auth.downloadExport(), 'cloudillo-export.zip')
		} catch (err) {
			toastError(errorMessage(err))
		} finally {
			setBusy(false)
			// The backend deletes the export on first download
			await loadStatus()
		}
	}

	if (hidden || status === undefined) return null
	return (
		<Panel
			title={t('Download my data')}
			description={t(
				'Get a ZIP archive of your files, documents, posts and profile. The archive is kept for 24 hours.'
			)}
			actions={
				status?.status === 'ready' ? (
					<Button
						color="primary"
						size="sm"
						icon={<IcDownload />}
						disabled={busy}
						onClick={download}
					>
						{t('Download')}
					</Button>
				) : (
					<Button size="sm" disabled={busy || pending} onClick={requestExport}>
						{t('Request export')}
					</Button>
				)
			}
		>
			{pending && (
				<Text emphasis="muted">
					<LoadingSpinner size="sm" /> {t('Preparing your archive...')}
				</Text>
			)}
			{status?.status === 'ready' && (
				<Text>
					{t('Your archive is ready ({{size}}).', {
						size: status.size === undefined ? '?' : formatBytes(status.size)
					})}
				</Text>
			)}
			{status?.status === 'failed' && (
				<Text color="error">{t('The export failed. Please try again.')}</Text>
			)}
		</Panel>
	)
}

export function PrivacySettings() {
	const { t } = useTranslation()
	const community = !!useActiveCommunity()
	const { settings, onSettingChange, error, refresh } = useSettings(PRIVACY_PREFIXES, {
		context: true
	})

	if (error)
		return (
			<LoadError error={error} onRetry={refresh} title={t("Couldn't load these settings")} />
		)
	if (!settings) return <LoadingSpinner className="auto-bg" />

	// VisibilitySelect reports a value, onSettingChange reads a select-shaped event target
	function onVisibilityChange(value: VisibilityCode) {
		void onSettingChange({
			target: {
				name: 'profile.default_visibility',
				value,
				type: 'select-one',
				tagName: 'SELECT'
			}
		} as unknown as React.ChangeEvent<HTMLSelectElement>)
	}

	return (
		<>
			{/* In a community, connection mode, followers and the visibility cap live in
			    Community › General; a default post visibility has no community reader. */}
			{!community && (
				<Panel title={t('Post visibility')}>
					<Field
						label={t('Default visibility for new posts')}
						orientation="horizontal"
						hint={t(
							'You can change visibility for individual posts when creating them.'
						)}
					>
						<VisibilitySelect
							value={
								((settings['profile.default_visibility'] as string) ||
									'followers') as VisibilityCode
							}
							onChange={onVisibilityChange}
						/>
					</Field>
				</Panel>
			)}

			<Panel title={t('Connections')}>
				{!community && (
					<Field
						label={t('Connection mode')}
						orientation="horizontal"
						hint={
							<>
								{t('Controls how connection requests to your profile are handled.')}{' '}
								{settings['profile.connection_mode'] === 'A'
									? t('Anyone can connect with you immediately.')
									: settings['profile.connection_mode'] === 'I'
										? t('Connection requests are automatically rejected.')
										: t(
												'You will be asked to approve each connection request.'
											)}
							</>
						}
					>
						<NativeSelect
							name="profile.connection_mode"
							value={(settings['profile.connection_mode'] as string) ?? 'M'}
							onChange={onSettingChange}
						>
							<option value="M">{t('Manual approval')}</option>
							<option value="A">{t('Auto-accept')}</option>
							<option value="I">{t('Ignore (reject all)')}</option>
						</NativeSelect>
					</Field>
				)}
				<List variant="divided">
					{!community && (
						<SwitchRow
							name="profile.allow_followers"
							checked={settings['profile.allow_followers'] !== false}
							onChange={onSettingChange}
							label={t('Allow others to follow you')}
							description={t(
								'When disabled, new follow requests will be rejected and your posts will only be visible to your connections.'
							)}
						/>
					)}
					<SwitchRow
						name="profile.auto_approve_actions"
						checked={!!settings['profile.auto_approve_actions']}
						onChange={onSettingChange}
						label={t('Auto-approve incoming actions')}
						description={
							community
								? t(
										'When enabled, posts and messages from trusted sources are automatically approved.'
									)
								: t(
										'When enabled, posts and messages from trusted sources are automatically approved without manual review.'
									)
						}
					/>
				</List>
				{!community && (
					<DefaultRelationField
						settings={settings}
						onChange={onSettingChange}
						connectLabel={t('Connect')}
						hint={t('Which option visitors see first on your profile.')}
					/>
				)}
			</Panel>

			<Panel title={t('Messages')}>
				<List variant="divided">
					<SwitchRow
						name="msg.send_read_receipts"
						checked={settings['msg.send_read_receipts'] !== false}
						onChange={onSettingChange}
						label={t('Send read receipts')}
						description={t(
							'Others see when you have read their messages. If you turn this off, you won’t see their read receipts either.'
						)}
					/>
				</List>
			</Panel>

			{!community && <DataExportPanel />}
		</>
	)
}

// vim: ts=4
