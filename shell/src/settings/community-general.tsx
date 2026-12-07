// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getInstanceUrl, type ProfilePatch } from '@cloudillo/core'
import {
	Field,
	NativeSelect,
	Panel,
	Text,
	Toggle,
	useApi,
	useAuth,
	useToast,
	VBox
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { canAdminContext, useActiveCommunity, useApiContext } from '../context/index.js'
import { coerceSettingValue } from '../utils.js'
import { DefaultRelationField } from './default-relation-field.js'
import { TabConfigEditor } from './profile-tabs.js'

/**
 * `/@<community>/settings/general`: the community's profile tabs and its connection,
 * visibility and federation settings. Everything goes through a proxy token for the
 * community, read from and written to the community's own node.
 */
export function CommunityGeneralSettings() {
	const { t } = useTranslation()
	const { api } = useApi()
	const [auth] = useAuth()
	const { error: toastError } = useToast()
	const community = useActiveCommunity()
	const { getTokenFor } = useApiContext()
	const idTag = community?.idTag
	const canEdit = !!community && canAdminContext(community, auth?.idTag, 'general')

	const [settings, setSettings] = React.useState<Record<string, string | number | boolean>>({})
	const [extra, setExtra] = React.useState<Record<string, string>>()
	const [loading, setLoading] = React.useState(true)
	const pending = React.useRef<
		Record<string, { timer: ReturnType<typeof setTimeout>; run: () => Promise<void> }>
	>({})

	// Fetch the community's settings and profile from its own node
	React.useEffect(
		function loadSettings() {
			if (!idTag || !api || !canEdit) {
				setLoading(false)
				return
			}
			setLoading(true)
			setExtra(undefined)
			let cancelled = false

			;(async function () {
				try {
					// Leader actively administering the community: explicit intent.
					const proxyResult = await getTokenFor(idTag, { explicit: true })
					if (!proxyResult?.token) {
						console.error('Failed to get proxy token for settings')
						return
					}

					const fetchPrefix = (prefix: string) =>
						fetch(`${getInstanceUrl(idTag)}/api/settings?prefix=${prefix}`, {
							headers: {
								Authorization: `Bearer ${proxyResult.token}`,
								'Content-Type': 'application/json'
							}
						})
					const [profileRes, convRes, profile] = await Promise.all([
						fetchPrefix('profile'),
						fetchPrefix('conv'),
						api.profiles.getRemoteFull(idTag, proxyResult.token)
					])
					if (cancelled) return

					const loaded: [string, string | number | boolean][] = []
					for (const response of [profileRes, convRes]) {
						if (!response.ok) continue
						const data = await response.json()
						// API response wraps array in 'data' field (ApiResponse<Vec<SettingResponse>>)
						for (const s of (data.data || []) as {
							key: string
							value: string | number | boolean
						}[]) {
							loaded.push([s.key, s.value])
						}
					}
					if (cancelled) return
					setSettings(Object.fromEntries(loaded))
					setExtra((profile as { extra?: Record<string, string> }).extra ?? {})
				} catch (err) {
					console.error('Failed to load community settings:', err)
				} finally {
					if (!cancelled) setLoading(false)
				}
			})()

			return () => {
				cancelled = true
			}
		},
		[idTag, api, getTokenFor, canEdit]
	)

	// Flush pending debounced writes on unmount instead of dropping them
	React.useEffect(() => {
		return () => {
			for (const p of Object.values(pending.current)) {
				clearTimeout(p.timer)
				void p.run()
			}
		}
	}, [])

	async function updateProfile(patch: ProfilePatch) {
		if (!idTag) return
		// Explicit user edit — bypass the profile-trust gate and always fetch the proxy token.
		const proxyResult = await getTokenFor(idTag, { explicit: true })
		if (!proxyResult?.token) throw new Error('Failed to get proxy token')
		const response = await fetch(`${getInstanceUrl(idTag)}/api/me`, {
			method: 'PATCH',
			headers: {
				Authorization: `Bearer ${proxyResult.token}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify(patch)
		})
		if (!response.ok) throw new Error(`Profile update failed: ${response.status}`)
	}

	async function onSettingChange(
		evt: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>
	) {
		if (!idTag) return

		const { name, type } = evt.target
		const oldValue = settings[name]

		const value = coerceSettingValue(evt.target, oldValue)
		if (value === undefined) {
			// Empty/partial numeric input (e.g. '' or '-'): keep what the user typed
			// locally so the controlled input isn't reverted, but don't persist a bad
			// value to the typed-settings backend. (See M1.)
			setSettings((prev) => ({ ...prev, [name]: evt.target.value }))
			return
		}

		// Update local state immediately
		setSettings((prev) => ({ ...prev, [name]: value }))

		// Drop a superseded pending write, so the unmount flush never sends a stale value
		const stale = pending.current[name]
		if (stale) {
			clearTimeout(stale.timer)
			delete pending.current[name]
		}

		// Debounce for text inputs, immediate for toggles/selects
		const delay = type === 'checkbox' ? 0 : type === 'text' ? 800 : 300

		const saveToServer = async () => {
			delete pending.current[name]
			try {
				// Explicit user action: writing a community setting.
				const proxyResult = await getTokenFor(idTag, { explicit: true })
				if (!proxyResult?.token) throw new Error('Failed to get proxy token')

				const response = await fetch(
					`${getInstanceUrl(idTag)}/api/settings/${encodeURIComponent(name)}`,
					{
						method: 'PUT',
						headers: {
							Authorization: `Bearer ${proxyResult.token}`,
							'Content-Type': 'application/json'
						},
						body: JSON.stringify({ value })
					}
				)
				if (!response.ok) throw new Error(`Setting update failed: ${response.status}`)
			} catch (err) {
				console.error('Failed to save setting:', name, err)
				setSettings((prev) => ({ ...prev, [name]: oldValue }))
				toastError(t('Failed to save setting. Please try again.'))
			}
		}

		if (delay === 0) {
			await saveToServer()
		} else {
			pending.current[name] = {
				timer: setTimeout(() => void saveToServer(), delay),
				run: saveToServer
			}
		}
	}

	if (!community) return null

	if (!canEdit) {
		return (
			<Panel padding={3}>
				<Text as="p" emphasis="muted">
					{t('You need leader permissions to access community settings.')}
				</Text>
			</Panel>
		)
	}

	if (loading) {
		return (
			<Panel padding={3}>
				<Text as="p" emphasis="muted">
					{t('Loading settings...')}
				</Text>
			</Panel>
		)
	}

	return (
		<>
			{extra && (
				<TabConfigEditor key={idTag} extra={extra} save={updateProfile} isCommunity />
			)}

			<Panel padding={3} className="mb-2" title={t('Connections')} headingLevel={4}>
				<VBox gap={3}>
					<Field
						orientation="horizontal"
						label={t('Connection Mode')}
						hint={
							<>
								{t(
									'Controls how connection requests to this community are handled.'
								)}{' '}
								{settings['profile.connection_mode'] === 'A'
									? t('Anyone can join immediately.')
									: settings['profile.connection_mode'] === 'I'
										? t(
												'Connection requests are auto-rejected. Members can only join via an invitation from a leader or moderator.'
											)
										: t(
												'A leader or moderator must approve each connection request.'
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
							<option value="I">{t('Invite only')}</option>
						</NativeSelect>
					</Field>

					<Toggle
						color="primary"
						name="profile.allow_followers"
						checked={settings['profile.allow_followers'] !== false}
						onChange={onSettingChange}
						label={t('Allow followers')}
						description={t(
							'Allow users to follow this community without becoming members.'
						)}
					/>

					<DefaultRelationField
						settings={settings}
						onChange={onSettingChange}
						connectLabel={t('Join')}
						hint={t('Which option visitors see first on the community profile.')}
					/>
				</VBox>
			</Panel>

			<Panel padding={3} className="mb-2" title={t('Post visibility')} headingLevel={4}>
				<Field
					orientation="horizontal"
					label={t('Visibility cap')}
					hint={t(
						'Limits the maximum visibility of posts in this community. Members cannot publish posts more public than this setting.'
					)}
				>
					<NativeSelect
						name="profile.visibility_cap"
						value={(settings['profile.visibility_cap'] as string) ?? 'public'}
						onChange={onSettingChange}
					>
						<option value="public">{t('Public (no limit)')}</option>
						<option value="followers">{t('Followers')}</option>
						<option value="connected">{t('Connected')}</option>
					</NativeSelect>
				</Field>
			</Panel>

			<Panel padding={3} className="mb-2" title={t('Group chats')} headingLevel={4}>
				<Field
					orientation="horizontal"
					label={t('Minimum role to create group chats')}
					hint={t(
						'Members with this role and above can create group chats owned by this community.'
					)}
				>
					<NativeSelect
						name="conv.create_min_role"
						value={(settings['conv.create_min_role'] as string) ?? 'contributor'}
						onChange={onSettingChange}
					>
						<option value="supporter">{t('Supporter')}</option>
						<option value="contributor">{t('Contributor')}</option>
						<option value="moderator">{t('Moderator')}</option>
						<option value="leader">{t('Leader')}</option>
					</NativeSelect>
				</Field>
			</Panel>

			<Panel padding={3} className="mb-2" title={t('Federation')} headingLevel={4}>
				<Toggle
					color="primary"
					name="profile.auto_approve_actions"
					checked={settings['profile.auto_approve_actions'] === true}
					onChange={onSettingChange}
					label={t('Auto-approve incoming actions')}
					description={t(
						'When enabled, posts and messages from trusted sources are automatically approved.'
					)}
				/>
			</Panel>

			<Panel padding={3} className="mb-2" title={t('Partner communities')} headingLevel={4}>
				<Toggle
					color="primary"
					name="profile.partners_public"
					checked={settings['profile.partners_public'] !== false}
					onChange={onSettingChange}
					label={t('Show partner communities publicly')}
					description={t('Members always see the partner list.')}
				/>
			</Panel>
		</>
	)
}

// vim: ts=4
