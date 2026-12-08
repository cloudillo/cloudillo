// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	Button,
	EmptyState,
	Fcd,
	Heading,
	List,
	Nav,
	NavItem,
	PageHeader,
	useApi,
	useAuth,
	VBox
} from '@cloudillo/react'
import type { Notification } from '@cloudillo/types'
import type { TFunction } from 'i18next'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type { IconType } from 'react-icons'
import { useLocation } from 'react-router-dom'

import { IcAccept, IcNotifications, IcUnread } from '../icons.js'
import { DrawerToggle } from '../ui/DrawerToggle.js'
import { CATEGORIES, getKind, type KindOps, type NotificationCategory } from './kinds.js'
import { NotificationItem } from './NotificationItem.js'
import { useNotifications } from './state.js'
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

export function Notifications() {
	const { t } = useTranslation()
	const location = useLocation()
	const { api } = useApi()
	const [auth] = useAuth()
	const [showFilter, setShowFilter] = React.useState<boolean>(false)
	const [filter, setFilter] = React.useState<NotificationFilter>('unread')
	const { notifications, items, counts, actionStates, markRead, readAll } = useNotifications()
	const kindOps = useKindOps()
	// Unarchived rows paged in beyond the store (which holds the live first page), and the
	// archived tab, which the store never holds.
	const [active, setActive] = React.useState<Page>(EMPTY_PAGE)
	const [archived, setArchived] = React.useState<Page>(EMPTY_PAGE)
	// Rows archived from this page, hidden from the paged-in list too
	const [gone, setGone] = React.useState<Set<string>>(() => new Set())

	// A row on page 2+ archived from another tab/device stays listed until the page
	// remounts; drop it on the archived WS frame if that ever matters.
	const ops = React.useMemo<KindOps>(
		() => ({
			...kindOps,
			archive: (n) => {
				setGone((g) => new Set(g).add(n.id))
				return kindOps.archive(n)
			}
		}),
		[kindOps]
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

	const categories = React.useMemo(() => {
		const set = new Set(unarchived.map((n) => getKind(n.kind).category))
		// Keep the open tab listed after its last row goes
		if (filter !== 'unread' && filter !== 'all' && filter !== 'archived') set.add(filter)
		return set
	}, [unarchived, filter])

	const rows = React.useMemo(() => {
		if (filter === 'archived') return archived.rows
		if (filter === 'all') return unarchived
		if (filter === 'unread') return unarchived.filter((n) => !n.readAt)
		return unarchived.filter((n) => getKind(n.kind).category === filter)
	}, [filter, archived.rows, unarchived])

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

	return (
		<Fcd.Container className="g-1">
			{!!auth && (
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
								title={t('Notifications')}
								subtitle={filter === 'all' ? undefined : label}
								actions={
									<>
										<DrawerToggle onClick={() => setShowFilter(true)} />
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
										// Rows paged in beyond the store's first page get no
										// action state (null), so decision kinds fall back to Dismiss there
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
