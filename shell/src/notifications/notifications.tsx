// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	Button,
	EmptyState,
	Fcd,
	HBox,
	Heading,
	List,
	LoadingSpinner,
	Nav,
	NavItem,
	PageHeader,
	useApi,
	useAuth,
	VBox
} from '@cloudillo/react'
import { type Notification, ROLE_LEVELS, roleLevel } from '@cloudillo/types'
import type { TFunction } from 'i18next'
import { useAtomValue, useSetAtom, useStore } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type { IconType } from 'react-icons'
import { useLocation } from 'react-router-dom'

import { activeContextAtom, communitiesAtom } from '../context/atoms.js'
import { useApiContext, useCtx } from '../context/index.js'
import { activeKeyFor } from '../context/trust-gate.js'
import { IcAccept, IcNotifications, IcUnread } from '../icons.js'
import { communityProbeRequestAtom } from '../read-position.js'
import { contextPath, HOME_BASE } from '../routes.js'
import { DrawerToggle } from '../ui/DrawerToggle.js'
import {
	CATEGORIES,
	getKind,
	type KindOps,
	keepInUnread,
	type NotificationCategory
} from './kinds.js'
import { NotificationItem } from './NotificationItem.js'
import { type NotificationTarget, useNotifications } from './state.js'
import { useKindOps } from './useKindOps.js'

type NotificationFilter = 'unread' | 'all' | 'archived' | NotificationCategory

function filterLabel(filter: NotificationFilter, t: TFunction): string {
	if (filter === 'unread') return t('Unread')
	if (filter === 'all') return t('All')
	if (filter === 'archived') return t('Archived')
	return CATEGORIES.find((c) => c.key === filter)?.label(t) ?? filter
}

function FilterBar({
	filter,
	setFilter,
	categories
}: {
	filter: NotificationFilter
	setFilter: (f: NotificationFilter) => void
	categories: Set<NotificationCategory>
}) {
	const { t } = useTranslation()

	const filters: { key: NotificationFilter; icon: IconType }[] = [
		{ key: 'unread', icon: IcUnread },
		{ key: 'all', icon: IcNotifications },
		...CATEGORIES.filter((c) => categories.has(c.key)),
		{ key: 'archived', icon: IcAccept }
	]

	return (
		<Nav as="div" vertical className="low">
			{filters.map(({ key, icon: Icon }) => (
				<NavItem
					key={key}
					as="button"
					gap={2}
					active={filter === key}
					onClick={() => setFilter(key)}
				>
					<Icon /> {filterLabel(key, t)}
				</NavItem>
			))}
		</Nav>
	)
}

function dateGroup(ts: string | number, nowTs: number, t: (key: string) => string): string {
	const d = typeof ts === 'string' ? new Date(ts).getTime() : ts
	// Compare against calendar boundaries — a timestamp from 23:00 yesterday
	// viewed at 03:00 today belongs in "Yesterday", not "Today" (a naive
	// elapsed-hours / 24 boundary would mislabel it).
	const startOfToday = new Date(nowTs)
	startOfToday.setHours(0, 0, 0, 0)
	const today = startOfToday.getTime()
	if (d >= today) return t('Today')
	if (d >= today - 86_400_000) return t('Yesterday')
	if (d >= today - 7 * 86_400_000) return t('This week')
	if (d >= today - 30 * 86_400_000) return t('This month')
	return t('Earlier')
}

interface Page {
	rows: Notification[]
	next?: string
	loading: boolean
}

const EMPTY_PAGE: Page = { rows: [], loading: false }

/**
 * In a community the user moderates or leads, that community's inbox (read on its own node);
 * null: the personal inbox (home, or below moderator); undefined: still resolving. `refreshChip`
 * reloads the community's chip count, first marking the inbox seen if asked.
 */
export function useCommunityInbox(): {
	target: NotificationTarget | null | undefined
	refreshChip: (markSeen?: boolean) => Promise<void>
} {
	const { idTag, isHome } = useCtx()
	const { getTokenFor, getClientFor } = useApiContext()
	const store = useStore()
	// A deep link resolves before the community is active; re-resolve once it is, so the
	// passive trust gate passes
	const activeIdTag = useAtomValue(activeContextAtom)?.idTag
	const requestProbe = useSetAtom(communityProbeRequestAtom)
	const [target, setTarget] = React.useState<NotificationTarget | null | undefined>(
		isHome ? null : undefined
	)
	React.useEffect(() => {
		if (isHome || !idTag) {
			setTarget(null)
			return
		}
		let live = true
		// The inbox endpoints (`/notifications*`) need moderator or higher
		getTokenFor(idTag)
			.then((tok) => {
				if (!tok || roleLevel(tok.roles) < ROLE_LEVELS.moderator) return null
				// The registry client is the one `useContextTokenRenewal` renews; a worn hat
				// would resolve it to the hatted client, so use the bare token instead.
				// Uncached client while a hat is worn; its token is not renewed
				return activeKeyFor(store, idTag) === idTag
					? (getClientFor(idTag) ?? getClientFor(idTag, { token: tok.token }))
					: getClientFor(idTag, { token: tok.token })
			})
			.catch(() => null)
			.then((api) => {
				if (!live) return
				// A refusal (passive gate, before the community is active) shows the personal
				// inbox; the re-run on `activeIdTag` swaps the community's in once it passes.
				// Keep identity on an equal resolution, so the inbox doesn't reload twice
				setTarget((prev) =>
					prev && api && prev.idTag === idTag ? prev : api ? { idTag, api } : null
				)
			})
		return () => {
			live = false
		}
	}, [idTag, isHome, activeIdTag, store, getTokenFor, getClientFor])
	// The chip count comes from the community's `/me/summary` (`useGlobalUnreadProbe`)
	const refreshChip = React.useCallback(
		async (markSeen = false) => {
			if (!target) return
			if (markSeen && target.api) {
				await target.api.notifications
					.seen()
					.catch((err) => console.warn('[notifications] seen failed', target.idTag, err))
			}
			requestProbe({ idTag: target.idTag })
		},
		[target, requestProbe]
	)
	return { target, refreshChip }
}

/** Remounted per context, so no tenant's rows or filter carry over to another. */
export function Notifications() {
	return <Inbox key={useCtx().base} />
}

function Inbox() {
	const { t } = useTranslation()
	const location = useLocation()
	const home = useApi().api
	const [auth] = useAuth()
	const { target, refreshChip } = useCommunityInbox()
	const api = target ? target.api : home
	const community = useAtomValue(communitiesAtom).find((c) => c.idTag === target?.idTag)
	const [showFilter, setShowFilter] = React.useState<boolean>(false)
	const [filter, setFilter] = React.useState<NotificationFilter>('unread')
	const {
		notifications,
		items,
		counts,
		actionStates,
		markRead,
		readAll,
		reload,
		loadOnce,
		fetchActionStates
	} = useNotifications(target ?? undefined)
	const kindOps = useKindOps(target ?? undefined)
	// Unarchived rows paged in beyond the store (which holds the live first page), and the
	// archived tab, which the store never holds.
	const [active, setActive] = React.useState<Page>(EMPTY_PAGE)
	const [archived, setArchived] = React.useState<Page>(EMPTY_PAGE)
	// Rows archived from this page, hidden from the paged-in list too
	const [gone, setGone] = React.useState<Set<string>>(() => new Set())

	// The community store has no live push: load it here. Opening the inbox is what marks it
	// seen, so the chip drops to `pending`; the store loads after, so its counts aren't stale.
	// Home (`target === null`) loads its list lazily on first view; `undefined` is still resolving.
	React.useEffect(() => {
		if (target === null) {
			loadOnce()
			return
		}
		if (!target) return
		refreshChip(true).finally(reload)
	}, [target, refreshChip, reload, loadOnce])

	// A row on page 2+ archived from another tab/device stays listed until the page
	// remounts; drop it on the archived WS frame if that ever matters.
	// A decision in the community inbox changes its chip count.
	const ops = React.useMemo<KindOps>(
		() => ({
			...kindOps,
			accept: (id, opts) => kindOps.accept(id, opts).finally(() => refreshChip()),
			reject: (id) => kindOps.reject(id).finally(() => refreshChip()),
			archive: async (n) => {
				setGone((g) => new Set(g).add(n.id))
				await kindOps.archive(n)
				refreshChip()
			}
		}),
		[kindOps, refreshChip]
	)

	React.useEffect(
		function onLocationEffect() {
			setShowFilter(false)
		},
		[location]
	)

	// Per-tab request counter: a superseded page response is dropped
	const loadSeq = React.useRef({ active: 0, archived: 0 })
	const loadPage = React.useCallback(
		async function loadPage(isArchived: boolean, cursor?: string) {
			if (!api) return
			const set = isArchived ? setArchived : setActive
			const tab = isArchived ? 'archived' : 'active'
			const seq = ++loadSeq.current[tab]
			const stale = () => loadSeq.current[tab] !== seq
			set((p) => ({ ...p, loading: true }))
			try {
				const res = await api.notifications.listPaginated({
					archived: isArchived,
					...(cursor ? { cursor } : {})
				})
				set((p) =>
					stale()
						? p
						: {
								// The store already holds the unarchived first page: keep only its cursor,
								// so a row archived elsewhere (and dropped from the store) doesn't return
								rows: cursor
									? [...p.rows, ...res.data]
									: isArchived
										? res.data
										: [],
								next: res.meta.next,
								loading: false
							}
				)
			} catch (err) {
				console.error('[notifications] page load failed', err)
				set((p) => (stale() ? p : { ...p, loading: false }))
			}
		},
		[api]
	)

	React.useEffect(
		function onLoadActive() {
			if (auth?.idTag) loadPage(false)
		},
		[auth?.idTag, loadPage]
	)

	const isArchivedTab = filter === 'archived'
	React.useEffect(
		function onLoadArchived() {
			// Refetch on every visit, so rows archived meanwhile show up
			if (auth?.idTag && isArchivedTab) loadPage(true)
		},
		[auth?.idTag, isArchivedTab, loadPage]
	)

	/** Store rows (live) over the paged-in ones, newest activity first. */
	const unarchived = React.useMemo(() => {
		const byId = new Map<string, Notification>()
		for (const n of active.rows) if (!gone.has(n.id)) byId.set(n.id, n)
		for (const n of notifications) byId.set(n.id, n)
		return [...byId.values()].sort((a, b) => b.seq - a.seq)
	}, [active.rows, notifications, gone])

	// Paged-in decision rows: fetch their action state once, so they get buttons too
	React.useEffect(
		function fetchPagedStates() {
			const rows = unarchived.filter(
				(n) =>
					n.ref &&
					getKind(n.kind).decision &&
					!items.has(n.id) &&
					!actionStates.has(n.ref)
			)
			if (rows.length) fetchActionStates(rows)
		},
		[unarchived, items, actionStates, fetchActionStates]
	)

	const categories = React.useMemo(() => {
		const set = new Set(unarchived.map((n) => getKind(n.kind).category))
		// Keep the open tab listed after its last row goes
		if (filter !== 'unread' && filter !== 'all' && filter !== 'archived') set.add(filter)
		return set
	}, [unarchived, filter])

	const rows = React.useMemo(() => {
		if (filter === 'archived') return archived.rows
		if (filter === 'all') return unarchived
		if (filter === 'unread') return unarchived.filter((n) => keepInUnread(n, actionStates))
		return unarchived.filter((n) => getKind(n.kind).category === filter)
	}, [filter, archived.rows, unarchived, actionStates])

	const page = isArchivedTab ? archived : active

	// Re-key the bucketing memo on calendar-day rollover so a panel held open
	// across midnight relabels "Today" → "Yesterday" without needing a new
	// notification to land. Schedules a one-shot timer to the next midnight.
	const [dayKey, setDayKey] = React.useState(() => new Date().toDateString())
	React.useEffect(() => {
		const now = new Date()
		const nextMidnight = new Date(now)
		nextMidnight.setHours(24, 0, 0, 0)
		const handle = setTimeout(() => {
			setDayKey(new Date().toDateString())
		}, nextMidnight.getTime() - now.getTime())
		return () => clearTimeout(handle)
	}, [dayKey])

	const groupedNotifications = React.useMemo(() => {
		const now = Date.now()
		const buckets: { group: string; items: Notification[] }[] = []
		for (const n of rows) {
			const group = dateGroup(n.updatedAt, now, t)
			const bucket = buckets.find((b) => b.group === group)
			if (bucket) {
				bucket.items.push(n)
			} else {
				buckets.push({ group, items: [n] })
			}
		}
		return buckets
	}, [rows, t, dayKey])

	const canMarkAll =
		filter === 'unread' || filter === 'all'
			? counts.unread > 0 || rows.some((n) => !n.readAt)
			: !isArchivedTab && rows.some((n) => !n.readAt)

	function markAllRead() {
		const at = new Date().toISOString()
		if (filter === 'unread' || filter === 'all') {
			readAll()
			setActive((p) => ({
				...p,
				rows: p.rows.map((n) => (n.readAt ? n : { ...n, readAt: at }))
			}))
			return
		}
		const kinds = new Set(rows.filter((n) => !n.readAt).map((n) => n.kind))
		readAll([...kinds])
		setActive((p) => ({
			...p,
			rows: p.rows.map((n) => (n.readAt || !kinds.has(n.kind) ? n : { ...n, readAt: at }))
		}))
	}

	const label = filterLabel(filter, t)
	// Seen, read and archive are tenant-wide on the community node
	const shared = target
		? t('Shared with the community’s other moderators and leaders')
		: undefined
	const subtitle = filter === 'all' ? shared : shared ? `${label} · ${shared}` : label

	return (
		<Fcd.Container className="g-1">
			{!!auth && target === undefined && (
				<HBox justify="center" className="p-4 flex-fill">
					<LoadingSpinner />
				</HBox>
			)}
			{!!auth && target !== undefined && (
				<>
					<Fcd.Filter isVisible={showFilter} hide={() => setShowFilter(false)}>
						<VBox gap={2} padding={2}>
							<FilterBar
								filter={filter}
								setFilter={setFilter}
								categories={categories}
							/>
						</VBox>
					</Fcd.Filter>
					<Fcd.Content
						width="reading"
						header={
							<PageHeader
								title={
									target
										? t('{{name}} notifications', {
												name: community?.name ?? target.idTag
											})
										: t('Notifications')
								}
								subtitle={subtitle}
								actions={
									<>
										<DrawerToggle onClick={() => setShowFilter(true)} />
										{target && (
											<Button
												variant="link"
												href={contextPath(HOME_BASE, 'notifications')}
											>
												{t('My notifications')}
											</Button>
										)}
										{canMarkAll && (
											<Button variant="ghost" onClick={markAllRead}>
												{t('Mark all as read')}
											</Button>
										)}
									</>
								}
							/>
						}
					>
						{!rows.length && !page.loading && (
							<EmptyState
								fill
								icon={<IcNotifications size={48} />}
								title={
									filter === 'all' || filter === 'unread'
										? t('All caught up!')
										: t('No {{category}} notifications', {
												category: label.toLowerCase()
											})
								}
								description={
									filter === 'all' || filter === 'unread'
										? t('You have no new notifications.')
										: undefined
								}
								actions={
									filter !== 'all' && (
										<Button onClick={() => setFilter('all')}>
											{t('Show all')}
										</Button>
									)
								}
							/>
						)}
						{groupedNotifications.map((bucket) => (
							<React.Fragment key={bucket.group}>
								<Heading
									level={4}
									overline
									className="c-notification-group-heading"
								>
									{bucket.group}
								</Heading>
								<List variant="divided" aria-label={bucket.group}>
									{bucket.items.map((n) => (
										// Paged-in decision rows get their state fetched (above);
										// until it lands they show Dismiss only (null)
										<NotificationItem
											key={n.id}
											n={n}
											action={
												n.ref
													? (actionStates.get(n.ref) ??
														(items.has(n.id) ? undefined : null))
													: undefined
											}
											ops={ops}
											markRead={markRead}
											variant="full"
										/>
									))}
								</List>
							</React.Fragment>
						))}
						{!!page.next && (
							<VBox align="center" padding={2}>
								<Button
									variant="ghost"
									disabled={page.loading}
									onClick={() => loadPage(isArchivedTab, page.next)}
								>
									{t('Load more')}
								</Button>
							</VBox>
						)}
					</Fcd.Content>
				</>
			)}
		</Fcd.Container>
	)
}

// vim: ts=4
