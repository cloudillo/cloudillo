// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	Fcd,
	FcdFilterContext,
	IcAppearance,
	LoadingSpinner,
	Nav,
	PageHeader,
	ProfilePicture,
	useAuth,
	useFcdDocked,
	VBox
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Navigate, Outlet, Route, useLocation, useMatch, useParams } from 'react-router-dom'

import {
	type ActiveContext,
	canAdminContext,
	useActiveCommunity,
	useCtx,
	useCurrentContextIdTag
} from '../context/index.js'
import type { UsePWA } from '../pwa.js'
import {
	contextPath,
	feedPath,
	HOME_BASE,
	roomsPath,
	sectionMatch,
	settingsPath
} from '../routes.js'
import { isNativeApp } from '../native-bridge.js'
import { AccessKeysSettings, KeyEdit, KeyNew } from './access-keys/index.js'
import { AppearanceSettings } from './appearance.js'
import { SettingsDetailsContext } from './details-slot.js'
import { DeviceSettings } from './device.js'
import { NotificationSettings } from './notifications.js'
import { SecuritySettings } from './security.js'

export { applyTheme, readStoredTheme, setTheme } from './appearance.js'

import {
	IcApiKey,
	IcApps,
	IcCalendar,
	IcFilesApp,
	IcGeneral,
	IcHistory,
	IcMobilePhone,
	IcNotifications,
	IcPrivacy,
	IcProfile,
	IcRoom,
	IcSecurity,
	IcSite,
	IcTrust,
	IcTrusted
} from '../icons.js'
import { AppVersionSettings } from './app-versions.js'
import { AppMenuSettings } from './apps.js'
import { BadgeSettings } from './badges.js'
import { AuditLogSettings } from './audit-log.js'
import { CalendarSettings } from './calendar.js'
import { CommunityGeneralSettings } from './community-general.js'
import { FilesSettings } from './files.js'
import { SettingsOverview } from './overview.js'
import { PrivacySettings } from './privacy.js'
import { ProfileTabSettings } from './profile-tabs.js'
import { RoomsSettings } from './rooms.js'
import { SiteSettings } from './site.js'
import { TrustSettings } from './trust.js'

/** The personal settings nav (`~/settings/*`), in order. */
const PERSONAL_PAGES = [
	'profile',
	'security',
	'keys',
	'audit-log',
	'privacy',
	'trust',
	'badges',
	'notifications',
	'device',
	'appearance',
	'calendar',
	'apps',
	'app-versions',
	'files',
	'rooms',
	'site'
]

/**
 * The community administration nav (`/@ctx/settings/*`), in order. A new admin page is an
 * entry here, a `settingsTitle` case, a `PAGE_ICONS` entry and a route in `settingsRoutes`;
 * who may see it is `canAdminContext` in `context/hooks.ts`.
 */
const COMMUNITY_ADMIN_PAGES = ['general', 'privacy', 'files', 'rooms', 'keys', 'site']

/**
 * The settings pages the user may open: the admin pages they hold in a community, else all
 * personal ones — `device` only inside the Android app.
 */
export function allowedPages(community: ActiveContext | undefined, authIdTag: string | undefined) {
	return community
		? COMMUNITY_ADMIN_PAGES.filter(
				// The backend refuses key management under a hat
				(page) =>
					canAdminContext(community, authIdTag, page) &&
					!(page === 'keys' && community.hat)
			)
		: PERSONAL_PAGES.filter((page) => page !== 'device' || isNativeApp())
}

const PAGE_ICONS: Record<string, React.ReactNode> = {
	general: <IcGeneral />,
	profile: <IcProfile />,
	security: <IcSecurity />,
	keys: <IcApiKey />,
	'audit-log': <IcHistory />,
	privacy: <IcPrivacy />,
	trust: <IcTrust />,
	badges: <IcTrusted />,
	notifications: <IcNotifications />,
	device: <IcMobilePhone />,
	appearance: <IcAppearance />,
	calendar: <IcCalendar />,
	apps: <IcApps />,
	'app-versions': <IcHistory />,
	files: <IcFilesApp />,
	site: <IcSite />,
	rooms: <IcRoom />
}

interface SettingsProps {
	title: string
	children?: React.ReactNode
}

export function Settings({ title, children }: SettingsProps) {
	const { t } = useTranslation()
	const [auth] = useAuth()
	const basePath = settingsPath(useCtx().base)
	const community = useActiveCommunity()
	const pages = allowedPages(community, auth?.idTag)
	const [target, setTarget] = React.useState<HTMLElement | null>(null)
	const [users, setUsers] = React.useState(0)
	const register = React.useCallback(() => {
		setUsers((n) => n + 1)
		return () => setUsers((n) => n - 1)
	}, [])
	const details = React.useMemo(() => ({ target, register }), [target, register])

	return (
		<SettingsDetailsContext.Provider value={details}>
			<Fcd.Container className="g-1" filterLabel={title}>
				<CloseFilterOnNavigate />
				<Fcd.Filter>
					<Nav aria-label={t('Settings')}>
						{pages.map((page) => (
							<Nav.Item
								key={page}
								href={`${basePath}/${page}`}
								icon={PAGE_ICONS[page]}
								label={settingsTitle(t, page)}
							/>
						))}
					</Nav>
				</Fcd.Filter>
				<Fcd.Content
					width="form"
					header={
						<PageHeader
							title={
								community
									? `${community.name || community.idTag} · ${title}`
									: title
							}
							leading={
								community && (
									<ProfilePicture
										profile={{
											profilePic: community.profilePic,
											type: 'community'
										}}
										srcTag={community.idTag}
										size="sm"
									/>
								)
							}
						/>
					}
				>
					{children}
				</Fcd.Content>
				<SettingsDetailsColumn used={users > 0} setTarget={setTarget} />
			</Fcd.Container>
		</SettingsDetailsContext.Provider>
	)
}

/** The mobile rail drawer has no close-on-navigate of its own: close it once a page is picked */
function CloseFilterOnNavigate() {
	const setFilterOpen = React.useContext(FcdFilterContext)?.setFilterOpen
	const { pathname } = useLocation()
	React.useEffect(() => {
		setFilterOpen?.(false)
	}, [pathname])
	return null
}

/**
 * Docked details column, mounted only while the Fcd docks and a page uses it
 * (`useSettingsDetails`). Unmounting nulls the target, so the page renders inline instead.
 */
function SettingsDetailsColumn({
	used,
	setTarget
}: {
	used: boolean
	setTarget: (el: HTMLElement | null) => void
}) {
	const { t } = useTranslation()
	const docked = useFcdDocked()
	return docked && used ? (
		<Fcd.Details isVisible fit>
			<VBox ref={setTarget} role="complementary" aria-label={t('Summary')} />
		</Fcd.Details>
	) : null
}

/**
 * The heading over the settings page currently showing, and its nav label. A switch rather
 * than a lookup table so every string stays a literal `t('…')` call — `pnpm run l-scan`
 * extracts the keys by reading them, and a `t(variable)` is invisible to it.
 */
function settingsTitle(t: (key: string) => string, page: string | undefined): string {
	switch (page) {
		case 'general':
			return t('General')
		case 'profile':
			return t('Profile')
		case 'security':
			return t('Security')
		case 'keys':
			return t('Access keys')
		case 'audit-log':
			return t('Audit log')
		case 'privacy':
			return t('Privacy')
		case 'trust':
			return t('Trusted profiles')
		case 'badges':
			return t('Badges')
		case 'notifications':
			return t('Notifications')
		case 'device':
			return t('This device')
		case 'appearance':
			return t('Appearance')
		case 'calendar':
			return t('Calendar')
		case 'apps':
			return t('App menu')
		case 'app-versions':
			return t('App versions')
		case 'files':
			return t('Files & Storage')
		case 'site':
			return t('Site')
		case 'rooms':
			return t('Rooms')
		default:
			return t('Settings')
	}
}

/** The chrome every settings page renders through, as one layout route. */
function SettingsLayout() {
	const { t } = useTranslation()
	// The route's own page segment. `useParams()` would be empty here — this IS the
	// `settings` route, so its children's params are not in scope.
	const page = useMatch(sectionMatch('settings', ':page/*'))?.params.page
	const [auth] = useAuth()
	const community = useActiveCommunity()
	const { base, idTag } = useCtx()
	// The active context trails the URL; on a cold deep link the community is not active yet,
	// so `allowedPages` would still be judging home.
	const settled = idTag === useCurrentContextIdTag()

	// A page this context does not offer (`~/settings/general`, a moderator on `general`)
	if (settled && page && !allowedPages(community, auth?.idTag).includes(page)) {
		// Badges are personal: a community path goes to the home page, not this context's settings.
		// Partners moved to the community's Communities section; old links follow.
		const to =
			page === 'badges'
				? settingsPath(HOME_BASE, 'badges')
				: page === 'partners' && community
					? contextPath(base, 'communities')
					: settingsPath(base)
		return <Navigate to={to} replace />
	}

	return (
		<Settings title={settingsTitle(t, page)}>
			{settled ? <Outlet /> : <LoadingSpinner />}
		</Settings>
	)
}

/**
 * `settings/` itself: the overview at home; in a community, the first admin page the user may
 * open (General for leaders, Rooms for moderators — their only page; they reach the rooms
 * themselves through the drawer).
 */
function SettingsIndex({ pwa }: { pwa: UsePWA }) {
	const [auth] = useAuth()
	const community = useActiveCommunity()
	const base = useCtx().base
	if (!community) return <SettingsOverview pwa={pwa} />
	// No admin page at all: back to the community rather than into the guard's loop
	const first = allowedPages(community, auth?.idTag)[0]
	return <Navigate to={first ? settingsPath(base, first) : feedPath(base)} replace />
}

/** Old `settings/rooms/:name` → the room home's Settings tab. */
function OldRoomRedirect() {
	const { name = '' } = useParams()
	return <Navigate to={roomsPath(useCtx().base, name, 'settings')} replace />
}

/**
 * The `settings/…` branch of the context route. A plain function, not a component —
 * see `layout.tsx` for why.
 */
export function settingsRoutes(pwa: UsePWA) {
	return (
		<Route path="settings" element={<SettingsLayout />}>
			<Route index element={<SettingsIndex pwa={pwa} />} />
			<Route path="general" element={<CommunityGeneralSettings />} />
			<Route path="profile" element={<ProfileTabSettings />} />
			<Route path="security" element={<SecuritySettings />} />
			<Route path="keys" element={<AccessKeysSettings />} />
			<Route path="keys/new" element={<KeyNew />} />
			<Route path="keys/:keyId" element={<KeyEdit />} />
			<Route path="audit-log" element={<AuditLogSettings />} />
			<Route path="privacy" element={<PrivacySettings />} />
			<Route path="trust" element={<TrustSettings />} />
			<Route path="badges" element={<BadgeSettings />} />
			<Route path="notifications" element={<NotificationSettings pwa={pwa} />} />
			{isNativeApp() && <Route path="device" element={<DeviceSettings />} />}
			<Route path="appearance" element={<AppearanceSettings />} />
			<Route path="calendar" element={<CalendarSettings />} />
			<Route path="apps" element={<AppMenuSettings />} />
			<Route path="app-versions" element={<AppVersionSettings />} />
			<Route path="files" element={<FilesSettings />} />
			<Route path="site" element={<SiteSettings />} />
			<Route path="rooms" element={<RoomsSettings />} />
			<Route path="rooms/:name" element={<OldRoomRedirect />} />
		</Route>
	)
}

// vim: ts=4
