// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient } from '@cloudillo/core'
import {
	Button,
	Field,
	List,
	ListItem,
	LoadError,
	LoadingSpinner,
	NativeSelect,
	Panel,
	Slider,
	Table,
	TableCell,
	TableRow,
	Text,
	Toggle,
	useApi,
	useAuth,
	useToast
} from '@cloudillo/react'
import type { TFunction } from 'i18next'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { IcRoom } from '../icons.js'
import { useMutedRooms } from '../lib/room-mute.js'
import {
	ensureDeviceKey,
	getNativeInfo,
	isNativeApp,
	type PushState,
	pushApi
} from '../native-bridge.js'
import { CATEGORIES } from '../notifications/kinds.js'
import {
	clearPushSubscriptionId,
	loadPushSubscriptionId,
	savePushSubscriptionId
} from '../notifications/pushSubscriptionId.js'
import { NOTIFICATION_SOUNDS, SOUND_LABELS } from '../notifications/sounds.js'
import {
	categorySettings,
	type LocalNotifyCategory,
	type LocalNotifySettings,
	useLocalNotifySettings
} from '../notifications/useLocalNotifySettings.js'
import type { UsePWA } from '../pwa.js'
import { isPushAllowed, SwitchRow, useSettings } from './settings.js'

export async function subscribeNotifications(api: ApiClient | null, pwa: UsePWA) {
	if (!api) throw new Error('Not authenticated')
	const vapid = await api.auth.getVapidPublicKey()
	const subscription = await pwa.askNotify?.(vapid.vapidPublicKey)
	if (subscription) {
		// The id is the ONLY handle on the server-side row - DELETE keys on it, it cannot be
		// re-derived from the browser subscription, and there is no GET endpoint - so it is
		// persisted the moment we get it.
		const result = await api.notifications.subscribe({ subscription })
		savePushSubscriptionId(api.idTag, result.id)
		return subscription
	}
}

function SoundSelect({
	label,
	value,
	onChange
}: {
	label: string
	value: string
	onChange: (sound: string) => void
}) {
	const { t } = useTranslation()

	function handleChange(e: React.ChangeEvent<HTMLSelectElement>) {
		const soundKey = e.target.value
		onChange(soundKey)
		// Play preview sound when selected
		if (soundKey && NOTIFICATION_SOUNDS[soundKey]) {
			const audio = new Audio(`/sounds/${NOTIFICATION_SOUNDS[soundKey]}`)
			audio.play().catch(() => {
				// Silently fail if blocked by browser autoplay policy
			})
		}
	}

	return (
		<NativeSelect aria-label={label} value={value} onChange={handleChange}>
			<option value="">{t('Disabled')}</option>
			{Object.entries(SOUND_LABELS).map(([key, soundLabel]) => (
				<option key={key} value={key}>
					{soundLabel}
				</option>
			))}
		</NativeSelect>
	)
}

function VolumeSlider({
	label,
	settingKey,
	localSettings,
	updateSetting
}: {
	label: string
	settingKey: 'volume.active' | 'volume.inactive'
	localSettings: LocalNotifySettings
	updateSetting: ReturnType<typeof useLocalNotifySettings>['updateSetting']
}) {
	const value = localSettings[settingKey] ?? 50
	return (
		<Field label={label} orientation="horizontal">
			<Slider
				min={0}
				max={100}
				step={10}
				value={value}
				format={(v) => `${v}%`}
				onChange={(e) => updateSetting(settingKey, parseInt(e.target.value, 10))}
			/>
		</Field>
	)
}

/**
 * Settings-matrix rows. `server` is the suffix of the backend keys `notify.push.<server>` /
 * `notify.email.<server>`; security (account changes) has none — those always go out.
 */
interface MatrixRow {
	category: LocalNotifyCategory
	label: string
	server?: string
}

function matrixRows(t: TFunction): MatrixRow[] {
	return [
		{ category: 'message', label: t('Direct messages'), server: 'messages' },
		...CATEGORIES.filter((c) => c.key !== 'other').map((c) => ({
			category: c.key as LocalNotifyCategory,
			label: c.label(t),
			server: c.key === 'security' ? undefined : c.key
		}))
	]
}

// `msg.ignore_all` lives under the `msg` prefix (backend `cloudillo-profile` settings.rs)
const NOTIFY_PREFIXES = ['notify', 'msg']

export function NotificationSettings({ pwa }: { pwa: UsePWA }) {
	const { t } = useTranslation()
	const { api } = useApi()
	const [auth] = useAuth()
	const authIdTag = auth?.idTag
	const { error: toastError } = useToast()
	const { settings, onSettingChange, error, refresh } = useSettings(NOTIFY_PREFIXES)
	const { settings: localSettings, updateSetting, updateCategory } = useLocalNotifySettings()
	const { muted: mutedRooms, unmute: unmuteRoom } = useMutedRooms()
	const [notificationSubscription, setNotificationSubscription] = React.useState<
		PushSubscription | undefined
	>()
	const native = isNativeApp()
	const [nativePush, setNativePush] = React.useState<PushState>()
	const [nativePushError, setNativePushError] = React.useState<Error>()

	React.useEffect(
		function () {
			if (native) {
				let cancelled = false
				// Wait for a queued device-key handoff, or `hasDeviceKey` reads stale (never rejects)
				;(authIdTag ? ensureDeviceKey(authIdTag) : Promise.resolve())
					// Rejects readably on an unsupported app before any push call
					.then(() => getNativeInfo())
					.then(() => pushApi.getState())
					.then(
						(s) => {
							if (!cancelled) setNativePush(s)
						},
						(err: unknown) => {
							console.error('Failed to load native push state:', err)
							if (!cancelled)
								setNativePushError(
									err instanceof Error ? err : new Error(String(err))
								)
						}
					)
				return () => {
					cancelled = true
				}
			}
			;(async function () {
				const sw =
					window.Notification?.permission === 'granted'
						? await navigator.serviceWorker.ready
						: undefined
				const subscription = (await sw?.pushManager?.getSubscription()) || undefined
				setNotificationSubscription(subscription)
			})()
		},
		[authIdTag, native]
	)

	// `onChange` cannot await, so anything thrown here would be an unhandled
	// rejection and the toggle would just snap back with no explanation.
	async function onPushChange(evt: React.ChangeEvent<HTMLInputElement>) {
		try {
			if (native) {
				setNativePush(await (evt.target.checked ? pushApi.enable() : pushApi.disable()))
			} else if (evt.target.checked) {
				const subscription = await subscribeNotifications(api, pwa)
				if (subscription) setNotificationSubscription(subscription)
			} else {
				// Server first, browser second: if the DELETE fails the catch below reports it and
				// the browser subscription is left intact, so a retry is possible - rather than
				// leaving an invisible server row that nothing on this device can ever revoke.
				const subscriptionId = api ? loadPushSubscriptionId(api.idTag) : undefined
				if (api && subscriptionId !== undefined) {
					await api.notifications.unsubscribe(subscriptionId)
					clearPushSubscriptionId(api.idTag)
				}
				// No stored id: the subscription predates this change, so its server row is
				// unreachable from here and is left to the backend's own dead-endpoint pruning.
				// There is no GET endpoint to look the id up with.
				await notificationSubscription?.unsubscribe()
				setNotificationSubscription(undefined)
			}
		} catch (err) {
			console.error('Failed to update push subscription:', err)
			toastError(
				err instanceof Error && err.message
					? err.message
					: t('Failed to update push notifications')
			)
		}
	}

	if (error)
		return (
			<LoadError error={error} onRetry={refresh} title={t("Couldn't load these settings")} />
		)
	if (!settings) return <LoadingSpinner className="auto-bg" />

	const pushAllowed = isPushAllowed(settings)
	const pushOn = !!settings['notify.push']
	const emailOn = !!settings['notify.email']
	const toastOn = !!localSettings.toast

	/** A server-side channel cell: a switch on `notify.<channel>.<server>`, or "Always". */
	function serverCell(
		row: MatrixRow,
		channel: 'push' | 'email',
		channelLabel: string,
		enabled: boolean
	) {
		if (!row.server) return <TableCell>{t('Always')}</TableCell>
		const name = `notify.${channel}.${row.server}`
		return (
			<TableCell>
				<Toggle
					color="primary"
					name={name}
					checked={!!settings?.[name]}
					onChange={onSettingChange}
					disabled={!enabled}
					aria-label={`${row.label}: ${channelLabel}`}
				/>
			</TableCell>
		)
	}

	const pushLabel = t('Push')
	const emailLabel = t('Email')
	const toastLabel = t('Toast')
	const soundLabel = t('Sound')

	return (
		<>
			{pushAllowed && (
				<Panel title={t('Push notifications')}>
					<List variant="divided">
						<SwitchRow
							name="notify.push"
							checked={native ? !!nativePush?.enabled : !!notificationSubscription}
							onChange={onPushChange}
							disabled={native && !nativePush?.hasDeviceKey}
							label={t('Enable push notifications on this device')}
							description={
								nativePushError
									? t("Couldn't load notification settings for this device")
									: !nativePush
										? undefined
										: !nativePush.hasDeviceKey
											? t('Link this device first.')
											: nativePush.enabled && nativePush.distributors === 0
												? t(
														'Install a UnifiedPush distributor (e.g. ntfy) for instant notifications; otherwise new notifications are checked every 30 minutes.'
													)
												: undefined
							}
						/>
						<SwitchRow
							name="notify.push"
							checked={pushOn}
							onChange={onSettingChange}
							label={t('Enable push notifications')}
						/>
					</List>
				</Panel>
			)}

			<Panel title={t('Email notifications')}>
				<List variant="divided">
					<SwitchRow
						name="notify.email"
						checked={emailOn}
						onChange={onSettingChange}
						label={t('Enable email notifications')}
					/>
				</List>
				{emailOn && (
					<Text as="p" emphasis="muted">
						{t(
							'While you’re away, we email you about the first item in each group, then pause for a day so your inbox stays calm.'
						)}
					</Text>
				)}
			</Panel>

			<Panel
				title={t('Notification types')}
				description={t('Toast and sound settings are stored locally on this device')}
			>
				<List variant="divided">
					<SwitchRow
						checked={toastOn}
						onChange={(e) => updateSetting('toast', e.target.checked)}
						label={t('Enable toast notifications')}
					/>
				</List>
				<Table
					stack
					aria-label={t('Notification types')}
					columns={[
						t('Type'),
						...(pushAllowed ? [pushLabel] : []),
						emailLabel,
						toastLabel,
						soundLabel
					]}
				>
					{matrixRows(t).map((row) => {
						const local = categorySettings(localSettings, row.category)
						return (
							<TableRow key={row.category}>
								<TableCell label="">{row.label}</TableCell>
								{pushAllowed && serverCell(row, 'push', pushLabel, pushOn)}
								{serverCell(row, 'email', emailLabel, emailOn)}
								<TableCell>
									<Toggle
										color="primary"
										checked={local.toast}
										onChange={(e) =>
											updateCategory(row.category, {
												toast: e.target.checked
											})
										}
										disabled={!toastOn}
										aria-label={`${row.label}: ${toastLabel}`}
									/>
								</TableCell>
								<TableCell>
									<SoundSelect
										label={`${row.label}: ${soundLabel}`}
										value={local.sound}
										onChange={(sound) =>
											updateCategory(row.category, { sound })
										}
									/>
								</TableCell>
							</TableRow>
						)
					})}
				</Table>
			</Panel>

			<Panel title={t('Volume')}>
				<Text as="p" emphasis="muted">
					{t(
						'Browsers may block sounds until you interact with the page. Click the test button to enable sounds.'
					)}
				</Text>
				<Button
					variant="soft"
					className="mt-2 mb-2"
					onClick={() => {
						const firstSound = Object.values(NOTIFICATION_SOUNDS)[0]
						if (firstSound) {
							const audio = new Audio(`/sounds/${firstSound}`)
							audio.play().catch(() => {})
						}
					}}
				>
					{t('Test sound')}
				</Button>

				<VolumeSlider
					label={t('Volume when tab is active')}
					settingKey="volume.active"
					localSettings={localSettings}
					updateSetting={updateSetting}
				/>
				<VolumeSlider
					label={t('Volume when tab is inactive (background)')}
					settingKey="volume.inactive"
					localSettings={localSettings}
					updateSetting={updateSetting}
				/>
			</Panel>

			<Panel title={t('Group chats')}>
				<List variant="divided">
					<SwitchRow
						name="msg.ignore_all"
						checked={!!settings['msg.ignore_all']}
						onChange={onSettingChange}
						label={t('Ignore @all mentions in all group chats')}
						description={t(
							'@all messages notify you like any other message. You can also ignore @all in one group from its Mute menu.'
						)}
					/>
				</List>
			</Panel>

			{mutedRooms.size > 0 && (
				<Panel title={t('Muted rooms')}>
					<List variant="divided">
						{[...mutedRooms].sort().map((channel) => (
							<ListItem
								key={channel}
								leading={<IcRoom />}
								title={channel}
								trailing={
									<Button
										size="sm"
										variant="ghost"
										onClick={() => {
											unmuteRoom(channel).catch((err) => {
												console.error('Failed to unmute room:', err)
												toastError(t('Failed to unmute room'))
											})
										}}
									>
										{t('Unmute')}
									</Button>
								}
							/>
						))}
					</List>
				</Panel>
			)}
		</>
	)
}

// vim: ts=4
