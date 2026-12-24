// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiKeyListItem, WebAuthnCredential } from '@cloudillo/core'
import {
	Button,
	friendlyError,
	HBox,
	IcGoTo,
	IconText,
	IcRefresh,
	Link,
	List,
	ListItem,
	Panel,
	Text,
	useApi,
	useAuth,
	useDialog,
	useToast
} from '@cloudillo/react'
import { browserSupportsWebAuthn } from '@simplewebauthn/browser'
import { useAtomValue } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { retryAfterMinutes } from '../auth/utils.js'
import { activeContextAtom, isContextLeader, useContextAwareApi, useCtx } from '../context/index.js'
import { useBackgroundTask } from '../hooks/useBackgroundTask.js'
import {
	IcDevice,
	IcInstall,
	IcNotifications,
	IcPasskey,
	IcReindex,
	IcServer,
	IcSync
} from '../icons.js'
import { resetAppCache, type UsePWA } from '../pwa.js'
import { settingsPath, siteAdminPath } from '../routes.js'
import { subscribeNotifications } from './notifications.js'
import { usePushAllowed } from './settings.js'

interface SettingsOverviewProps {
	pwa: UsePWA
}

export function SettingsOverview({ pwa }: SettingsOverviewProps) {
	const { t } = useTranslation()
	const dialog = useDialog()
	const { error: toastError } = useToast()
	const { api } = useApi()
	const [auth] = useAuth()
	const activeContext = useAtomValue(activeContextAtom)
	const pushAllowed = usePushAllowed()
	// In a community the overview is the community's: the passkey/device/install/SADM blocks
	// are the signed-in user's own and would read as the community's.
	const isCommunity = activeContext?.type === 'community'
	// The reindex and the profile re-sync both act on the tenant the request authenticates
	// as, so they must go through the active context's proxy token — `useApi()` above is
	// bound to the user's own idTag and would hit the wrong tenant in a community.
	const { api: contextApi } = useContextAwareApi()
	const basePath = settingsPath(useCtx().base)

	// Security data
	// `undefined` while loading, `null` when the load failed.
	const [passkeys, setPasskeys] = React.useState<WebAuthnCredential[] | null>()
	const [apiKeys, setApiKeys] = React.useState<ApiKeyListItem[] | null>()
	const [notificationSubscription, setNotificationSubscription] = React.useState<
		PushSubscription | undefined
	>()
	const reindex = useBackgroundTask()
	const resync = useBackgroundTask()

	// Feature detection
	const isInstalled = React.useMemo(
		() => window.matchMedia('(display-mode: standalone)').matches,
		[]
	)
	const canInstall = !isInstalled && !!pwa.doInstall
	const webAuthnSupported = React.useMemo(() => browserSupportsWebAuthn(), [])

	// Load security data
	React.useEffect(
		function loadSecurityData() {
			if (!api || !auth || isCommunity) return

			// Catch each independently: a single Promise.all rejection would
			// blank both lists, and `hasPasskeys` would then read as false and
			// prompt the user to add a passkey they already have.
			async function load() {
				await Promise.all([
					api!.auth
						.listWebAuthnCredentials()
						.then(setPasskeys)
						.catch((err) => {
							console.error('Failed to load passkeys:', err)
							setPasskeys(null)
						}),
					api!.auth
						.listApiKeys()
						.then(setApiKeys)
						.catch((err) => {
							console.error('Failed to load API keys:', err)
							setApiKeys(null)
						})
				])
			}
			load()
		},
		[api, auth, isCommunity]
	)

	// Check notification subscription status
	React.useEffect(function checkNotifications() {
		;(async function () {
			if (window.Notification?.permission === 'granted') {
				const sw = await navigator.serviceWorker.ready
				const subscription = (await sw?.pushManager?.getSubscription()) || undefined
				setNotificationSubscription(subscription)
			}
		})()
	}, [])

	const notificationsEnabled =
		window.Notification?.permission === 'granted' && !!notificationSubscription
	const canEnableNotifications =
		'Notification' in window && window.Notification?.permission !== 'denied' && pushAllowed
	// Only a successful load may prompt for a passkey; unknown or failed reads as "has one".
	const hasPasskeys = !passkeys || passkeys.length > 0
	// Mirrors the backend's leader gate on POST /api/search/reindex and /api/profiles/resync.
	const isLeader = isContextLeader(activeContext, auth?.idTag)

	// Handlers
	async function handleInstall() {
		if (pwa.doInstall) {
			await pwa.doInstall()
		}
	}

	async function handleResetCache() {
		const confirmed = await dialog.confirm(
			t('Reset App Cache'),
			t(
				'This will clear cached files and reload the page. Your data and login will not be affected. Continue?'
			)
		)
		if (confirmed) {
			await resetAppCache()
		}
	}

	// The 202 only says the sweep was scheduled; the outcome arrives over the WS bus,
	// which `useSearchReindexNotifications` toasts globally. The spinner therefore
	// covers the request, not the minutes-long sweep behind it.
	function handleReindex() {
		if (!contextApi) return
		return reindex.run({
			title: t('Rebuild Search Index'),
			confirm: t(
				'This re-scans all files, documents, profiles and posts to rebuild the search index. It runs in the background and may take several minutes. Continue?'
			),
			started: t('Rebuilding search index'),
			notify: !isCommunity,
			call: () => contextApi.search.reindex()
		})
	}

	// Through `contextApi` so a community re-syncs its own mirrors. The server allows one
	// run per hour and answers 429 with `retryAfter` inside that window.
	function handleResyncProfiles() {
		if (!contextApi) return
		return resync.run({
			title: t('Re-sync Profiles'),
			confirm: t(
				'This fetches every profile you are connected to or follow again, including pictures. It runs in the background and may take several minutes. Continue?'
			),
			started: t('Re-syncing profiles'),
			notify: !isCommunity,
			call: () => contextApi.profiles.resync(),
			errorMessage: (err) => {
				const count = retryAfterMinutes(err)
				return count === undefined
					? undefined
					: t('Profiles were re-synced recently. Please try again in {{count}} minute', {
							count
						})
			}
		})
	}

	async function handleEnableNotifications() {
		try {
			const subscription = await subscribeNotifications(api, pwa)
			if (subscription) {
				setNotificationSubscription(subscription)
			}
		} catch (err) {
			console.error('Failed to enable notifications:', err)
			toastError(friendlyError(t, err))
		}
	}

	// Check if we have any recommendations to show
	const hasRecommendations =
		!isCommunity &&
		(canInstall ||
			(!notificationsEnabled && canEnableNotifications) ||
			(!hasPasskeys && webAuthnSupported))
	const isSiteAdmin = !isCommunity && !!auth?.roles?.includes('SADM')

	return (
		<>
			{hasRecommendations && (
				<Panel title={t('Get more out of Cloudillo')}>
					<List variant="divided">
						{canInstall && (
							<ListItem
								leading={<IcInstall size={24} />}
								title={t('Install App')}
								subtitle={t('Get faster access with the app on your device')}
								trailing={
									<Button variant="soft" onClick={handleInstall}>
										{t('Install')}
									</Button>
								}
							/>
						)}
						{!notificationsEnabled && canEnableNotifications && (
							<ListItem
								leading={<IcNotifications size={24} />}
								title={t('Enable Notifications')}
								subtitle={t('Stay updated when someone messages you')}
								trailing={
									<Button variant="soft" onClick={handleEnableNotifications}>
										{t('Enable')}
									</Button>
								}
							/>
						)}
						{!hasPasskeys && webAuthnSupported && (
							<ListItem
								leading={<IcPasskey size={24} />}
								title={t('Add a Passkey')}
								subtitle={t('Login faster with fingerprint or face ID')}
								href={`${basePath}/security`}
							/>
						)}
					</List>
				</Panel>
			)}

			{!isCommunity && (
				<Panel title={t('Security')}>
					<HBox gap={4} className="py-2">
						<IconText icon={<IcPasskey className="text-muted" />}>
							{passkeys === null ? (
								<Text color="error">{t("Couldn't load passkeys")}</Text>
							) : (
								<>
									{passkeys?.length ?? '…'}{' '}
									{passkeys?.length === 1 ? t('Passkey') : t('Passkeys')}
								</>
							)}
						</IconText>
						<IconText icon={<IcDevice className="text-muted" />}>
							{apiKeys === null ? (
								<Text color="error">{t("Couldn't load API keys")}</Text>
							) : (
								<>
									{apiKeys?.length ?? '…'}{' '}
									{apiKeys?.length === 1 ? t('Device') : t('Devices')}
								</>
							)}
						</IconText>
					</HBox>
					<HBox gap={4} className="mt-2">
						<Link href={`${basePath}/security`}>
							{t('Security Settings')}
							<IcGoTo />
						</Link>
						<Link href={`${basePath}/keys`}>
							{t('Access keys')}
							<IcGoTo />
						</Link>
					</HBox>
				</Panel>
			)}

			{isSiteAdmin && (
				<Panel>
					<List>
						<ListItem
							href={siteAdminPath()}
							leading={<IcServer className="text-primary" size={24} />}
							title={t('Server Settings')}
							subtitle={t('Configure server-wide settings and policies')}
						/>
					</List>
				</Panel>
			)}

			<Panel title={t('Troubleshooting')}>
				<List variant="divided">
					<ListItem
						leading={<IcRefresh size={24} />}
						title={t('Reset App Cache')}
						subtitle={t(
							'Clear cached files and reload. Use if the app behaves unexpectedly.'
						)}
						trailing={
							<Button variant="soft" onClick={handleResetCache}>
								{t('Reset')}
							</Button>
						}
					/>
					{isLeader && (
						<ListItem
							leading={<IcReindex size={24} />}
							title={t('Rebuild Search Index')}
							subtitle={t(
								'Re-scan your files and posts. Use if search results are missing or stale.'
							)}
							trailing={
								<Button
									variant="soft"
									onClick={handleReindex}
									loading={reindex.busy}
								>
									{t('Rebuild')}
								</Button>
							}
						/>
					)}
					{isLeader && (
						<ListItem
							leading={<IcSync size={24} />}
							title={t('Re-sync Profiles')}
							subtitle={t(
								'Fetch all connected and followed profiles again. Use if names or pictures are outdated.'
							)}
							trailing={
								<Button
									variant="soft"
									onClick={handleResyncProfiles}
									loading={resync.busy}
								>
									{t('Re-sync')}
								</Button>
							}
						/>
					)}
				</List>
				<Text as="p" size="sm" emphasis="muted" className="pt-2">
					{t('Version')}: {process.env.CLOUDILLO_VERSION}
				</Text>
			</Panel>
		</>
	)
}

// vim: ts=4
