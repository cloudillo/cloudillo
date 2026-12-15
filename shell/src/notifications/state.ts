// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type ApiClient, type NotificationCounts, tNotificationCounts } from '@cloudillo/core'
import { useApi, useAuth } from '@cloudillo/react'
import { type ActionView, type Notification, tNotification } from '@cloudillo/types'
import * as T from '@symbion/runtype'
import { atom, type PrimitiveAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import * as React from 'react'

import type { WsBusMsg } from '../ws-bus.js'
import { getKind } from './kinds.js'

export interface NotificationStore {
	/** Unarchived rows of the store's tenant (home: `/ws/bus` and `useApi()`), keyed by id. */
	items: Map<string, Notification>
	counts: NotificationCounts
	/** Referenced actions of decision-kind rows, keyed by action id; null: the fetch failed. */
	actionStates: Map<string, ActionView | null>
}

/** Another node's inbox (a led community's), read through its own client. */
export interface NotificationTarget {
	idTag: string
	api: ApiClient | null
}

const HOME_KEY = ''
// One store per tenant; never evicted (a handful of led communities at most)
const storeAtoms = new Map<string, PrimitiveAtom<NotificationStore>>()
function emptyStore(): NotificationStore {
	return {
		items: new Map(),
		counts: { unread: 0, unseen: 0, pending: 0 },
		actionStates: new Map()
	}
}
function storeAtomFor(key: string) {
	let a = storeAtoms.get(key)
	if (!a) {
		a = atom<NotificationStore>(emptyStore())
		storeAtoms.set(key, a)
	}
	return a
}

// When a home frame last applied counts (epoch ms): an own summary started before it is stale.
let homeFrameCountsAt = 0
// The idTag whose home list has loaded (lazy list): set by any home `load()` (bell popover
// open, notifications page, onboarding). Until then home frames update only the counts.
let homeListLoadedFor: string | undefined
// Bumped by `resetNotifications`: a `load()` begun before it drops its response
let resetGen = 0

/**
 * Set the home (bell) store's counts from an own `/me/summary` whose request started at
 * `startedAt` (epoch ms). Dropped if a notification frame applied counts since then.
 */
export function setHomeNotificationCounts(
	jotaiStore: ReturnType<typeof useStore>,
	counts: NotificationCounts,
	startedAt: number
) {
	if (homeFrameCountsAt >= startedAt) return
	jotaiStore.set(storeAtomFor(HOME_KEY), (s) => ({ ...s, counts }))
}

// Latest request per `<store key>:<action id>` with a fetch in flight: repeated loads / frames
// don't refetch, only the latest response (a forced refetch's) is applied, and the toast awaits it.
const actionFetches = new Map<string, { seq: number; promise: Promise<ActionView | null> }>()
let lastFetchSeq = 0

/** Forget every store (home and communities) and the latches: on logout or a change of identity. */
export function resetNotifications(jotaiStore: ReturnType<typeof useStore>) {
	homeListLoadedFor = undefined
	homeFrameCountsAt = 0
	resetGen++
	actionFetches.clear()
	for (const a of storeAtoms.values()) jotaiStore.set(a, emptyStore())
}

/** The bell (home) store's in-flight fetch of an action, if any. */
export function inflightAction(actionId: string) {
	return actionFetches.get(`${HOME_KEY}:${actionId}`)?.promise
}

/** Close the OS (service worker) notifications shown for a row. */
function closeOsNotifications(n: Notification) {
	if (!('serviceWorker' in navigator)) return
	navigator.serviceWorker.ready
		.then((r) => r.getNotifications({ tag: n.groupKey ?? n.id }))
		.then((list) => {
			for (const osn of list) osn.close()
		})
		.catch(() => {})
}

const tReadAllFrame = T.struct({ at: T.string, kindPrefix: T.optional(T.string) })

function matchesKind(n: Notification, kindPrefix?: string) {
	return !kindPrefix || n.kind.startsWith(kindPrefix)
}

/** The bell (home) store, or with `target` that node's own store and client. */
export function useNotifications(target?: NotificationTarget) {
	const store = useAtomValue(storeAtomFor(target?.idTag ?? HOME_KEY))

	/** Newest activity first (`seq` is bumped on a group upsert). */
	const notifications = React.useMemo(
		() => [...store.items.values()].sort((a, b) => b.seq - a.seq),
		[store.items]
	)

	return {
		notifications,
		items: store.items,
		counts: store.counts,
		actionStates: store.actionStates,
		...useNotificationOps(target)
	}
}

/** `useNotifications`' operations without subscribing to the store (no re-render on changes). */
export function useNotificationOps(target?: NotificationTarget) {
	const home = useApi().api
	const api = target ? target.api : home
	const key = target?.idTag ?? HOME_KEY
	const storeAtom = storeAtomFor(key)
	const setStore = useSetAtom(storeAtom)
	const jotaiStore = useStore()
	const isHome = key === HOME_KEY
	const ownIdTag = useAuth()[0]?.idTag

	const fetchAction = React.useCallback(
		function fetchAction(actionId: string, force: boolean) {
			const fetchKey = `${key}:${actionId}`
			if (!api || (!force && actionFetches.has(fetchKey))) return
			// A cached non-null state needs no refetch; a cached `null` (failed fetch) is retried.
			if (!force && jotaiStore.get(storeAtom).actionStates.get(actionId)) return
			const seq = ++lastFetchSeq
			const isLatest = () => actionFetches.get(fetchKey)?.seq === seq
			const put = (action: ActionView | null, overwrite: boolean) =>
				setStore((s) => {
					if (!isLatest() || (!overwrite && s.actionStates.get(actionId) != null))
						return s
					const actionStates = new Map(s.actionStates)
					actionStates.set(actionId, action)
					return { ...s, actionStates }
				})
			// One GET per action — `ListActionsQuery` has no `ids` filter; batch if it gets one
			const promise = api.actions
				.get(actionId)
				.then((action) => {
					put(action, force)
					return action
				})
				.catch((err) => {
					console.warn('[notifications] action fetch failed', actionId, err)
					// Never overwrite: a failed refetch keeps the last good state (and its buttons)
					put(null, false)
					return null
				})
				.finally(() => {
					if (isLatest()) actionFetches.delete(fetchKey)
				})
			actionFetches.set(fetchKey, { seq, promise })
		},
		[api, key, storeAtom, setStore, jotaiStore]
	)

	const fetchActionStates = React.useCallback(
		function fetchActionStates(rows: Notification[], force = false) {
			for (const n of rows) {
				if (n.ref && getKind(n.kind).decision) fetchAction(n.ref, force)
			}
		},
		[fetchAction]
	)

	/** First page of unarchived rows; replaces the store's items (rows framed in meanwhile stay). */
	const load = React.useCallback(
		async function load() {
			if (!api) return
			// Latch before the fetch, so frames arriving during it are kept (merged below)
			if (isHome) homeListLoadedFor = ownIdTag
			const gen = resetGen
			const before = jotaiStore.get(storeAtom).items
			let rows: Notification[]
			try {
				rows = await api.notifications.list({ archived: false })
			} catch (err) {
				if (isHome && homeListLoadedFor === ownIdTag) homeListLoadedFor = undefined
				throw err
			}
			// Logged out / switched identity meanwhile: the response belongs to no store
			if (gen !== resetGen) return
			setStore((s) => {
				const items = new Map(rows.map((n) => [n.id, n]))
				// Keep only rows a frame put in (or replaced) during the fetch
				for (const n of s.items.values()) if (before.get(n.id) !== n) items.set(n.id, n)
				return { ...s, items }
			})
			fetchActionStates(rows)
		},
		[api, setStore, fetchActionStates, isHome, ownIdTag, jotaiStore, storeAtom]
	)

	const loadCounts = React.useCallback(
		async function loadCounts() {
			if (!api) return
			const counts = await api.notifications.count()
			setStore((s) => ({ ...s, counts }))
		},
		[api, setStore]
	)

	// Home counts come from frames and the own summary, never a count GET;
	// other stores get no frames, so they keep it (`refreshAction` aside).
	const reload = React.useCallback(
		function reload() {
			load().catch((err) => console.warn('[notifications] reload failed', err))
			if (!isHome)
				loadCounts().catch((err) => console.warn('[notifications] count failed', err))
		},
		[load, loadCounts, isHome]
	)

	/** Home: `reload()` unless this identity's list has loaded already. Others: `reload()`. */
	const loadOnce = React.useCallback(
		function loadOnce() {
			if (isHome && ownIdTag && homeListLoadedFor === ownIdTag) return
			reload()
		},
		[isHome, ownIdTag, reload]
	)

	/** Home: `reload()` only if this identity's list has loaded (after a WS reconnect). */
	const reloadIfLoaded = React.useCallback(
		function reloadIfLoaded() {
			if (isHome && ownIdTag && homeListLoadedFor === ownIdTag) reload()
		},
		[isHome, ownIdTag, reload]
	)

	const putRow = React.useCallback(
		function putRow(n: Notification) {
			setStore((s) => {
				const items = new Map(s.items)
				if (n.archivedAt) items.delete(n.id)
				else items.set(n.id, n)
				return { ...s, items }
			})
		},
		[setStore]
	)

	const markRead = React.useCallback(
		async function markRead(n: Notification) {
			closeOsNotifications(n)
			if (!api || n.readAt) return
			// Only rows already in the bell store: an archived / paged-in row must not be inserted
			const patchRow = (row: Notification) =>
				setStore((s) =>
					s.items.has(row.id) ? { ...s, items: new Map(s.items).set(row.id, row) } : s
				)
			patchRow({ ...n, readAt: new Date().toISOString() })
			// Archived rows never counted as unread
			if (!n.archivedAt) {
				setStore((s) => ({
					...s,
					counts: { ...s.counts, unread: Math.max(0, s.counts.unread - 1) }
				}))
			}
			try {
				patchRow(await api.notifications.update(n.id, { read: true }))
			} catch {
				reload()
				// Undo the optimistic decrement (home included: no frame will follow)
				if (isHome) loadCounts().catch(() => {})
			}
		},
		[api, setStore, reload, loadCounts, isHome]
	)

	const archive = React.useCallback(
		async function archive(n: Notification) {
			if (!api) return
			closeOsNotifications(n)
			putRow({ ...n, archivedAt: new Date().toISOString() })
			try {
				await api.notifications.update(n.id, { archived: true })
				if (!isHome) await loadCounts()
			} catch {
				reload()
			}
		},
		[api, putRow, loadCounts, reload, isHome]
	)

	const markAllRead = React.useCallback(
		function markAllRead(at: string, kindPrefix?: string) {
			setStore((s) => {
				const items = new Map(s.items)
				for (const n of s.items.values()) {
					if (n.readAt || !matchesKind(n, kindPrefix)) continue
					closeOsNotifications(n)
					items.set(n.id, { ...n, readAt: at })
				}
				return { ...s, items }
			})
		},
		[setStore]
	)

	/** Mark every row (or every row of the given kind prefixes) read. */
	const readAll = React.useCallback(
		async function readAll(kinds?: string | string[]) {
			if (!api) return
			const list = kinds === undefined ? [undefined] : [kinds].flat()
			const at = new Date().toISOString()
			for (const k of list) markAllRead(at, k)
			if (kinds === undefined) setStore((s) => ({ ...s, counts: { ...s.counts, unread: 0 } }))
			try {
				// One POST per kind; switch to a single call once read-all accepts a kind list
				await Promise.all(list.map((k) => api.notifications.readAll(k)))
				if (!isHome) await loadCounts()
			} catch {
				reload()
			}
		},
		[api, markAllRead, setStore, loadCounts, reload, isHome]
	)

	/** Clear the badge (`unseen`); called when the popover opens. */
	const markSeen = React.useCallback(
		async function markSeen() {
			if (!api) return
			setStore((s) => ({ ...s, counts: { ...s.counts, unseen: 0 } }))
			try {
				await api.notifications.seen()
			} catch {
				loadCounts().catch(() => {})
			}
		},
		[api, setStore, loadCounts]
	)

	/** Apply a WS `notification` / `notificationsReadAll` / `notificationsSeen` frame. */
	const applyFrame = React.useCallback(
		function applyFrame(msg: WsBusMsg) {
			// Read before the row decode, which drops unknown fields
			const countsRes = T.decode(
				tNotificationCounts,
				(msg.data as { counts?: unknown } | undefined)?.counts,
				{ unknownFields: 'drop' }
			)
			switch (msg.type) {
				case 'notification': {
					const res = T.decode(tNotification, msg.data, { unknownFields: 'drop' })
					if (!T.isOk(res)) {
						console.warn('[notifications] bad frame', msg.data)
						return
					}
					const n = res.ok
					const prev = jotaiStore.get(storeAtom).items.get(n.id)
					if (n.readAt && !prev?.readAt) closeOsNotifications(n)
					// Lazy list: until the home list has loaded, a frame only updates counts
					if (isHome && homeListLoadedFor !== ownIdTag) break
					putRow(n)
					// An update may mean the referenced action changed (accepted, revoked, …)
					fetchActionStates([n], !!prev)
					break
				}
				case 'notificationsReadAll': {
					const res = T.decode(tReadAllFrame, msg.data, { unknownFields: 'drop' })
					if (!T.isOk(res)) {
						console.warn('[notifications] bad frame', msg.data)
						return
					}
					markAllRead(res.ok.at, res.ok.kindPrefix)
					break
				}
				case 'notificationsSeen':
					break
				default:
					return
			}
			// Any home frame makes an own summary started before it stale, counts or not
			if (isHome) homeFrameCountsAt = Date.now()
			// A frame without counts (older backend): fetch them
			if (!T.isOk(countsRes)) {
				loadCounts().catch((err) => console.warn('[notifications] count failed', err))
				return
			}
			setStore((s) => ({ ...s, counts: countsRes.ok }))
		},
		[
			jotaiStore,
			storeAtom,
			putRow,
			fetchActionStates,
			markAllRead,
			setStore,
			loadCounts,
			isHome,
			ownIdTag
		]
	)

	/**
	 * Re-read one action's status after a decision, and the counts (`pending`). `decided`
	 * patches the cached state first, so a failed refetch cannot leave it 'confirmation'.
	 */
	// Backend accept → 'A' and reject → 'X' for every kind (cloudillo-action handler.rs)
	const refreshAction = React.useCallback(
		function refreshAction(actionId: string, decided?: ActionView['status']) {
			if (decided) {
				setStore((s) => {
					const cur = s.actionStates.get(actionId)
					if (!cur) return s
					const actionStates = new Map(s.actionStates)
					actionStates.set(actionId, { ...cur, status: decided })
					return { ...s, actionStates }
				})
			}
			fetchAction(actionId, true)
			loadCounts().catch(() => {})
		},
		[fetchAction, loadCounts, setStore]
	)

	/** Accept the referenced action (`parentId`: file-share target folder). */
	const accept = React.useCallback(
		async function accept(actionId: string, opts?: { parentId?: string }) {
			if (!api) return false
			let ok = false
			try {
				await api.actions.accept(actionId, opts)
				ok = true
			} catch (err) {
				console.warn('[notifications] accept failed', actionId, err)
			} finally {
				refreshAction(actionId, ok ? 'active' : undefined)
			}
			return ok
		},
		[api, refreshAction]
	)

	const reject = React.useCallback(
		async function reject(actionId: string) {
			if (!api) return false
			let ok = false
			try {
				await api.actions.reject(actionId)
				ok = true
			} catch (err) {
				console.warn('[notifications] reject failed', actionId, err)
			} finally {
				refreshAction(actionId, ok ? 'rejected' : undefined)
			}
			return ok
		},
		[api, refreshAction]
	)

	return {
		load,
		loadOnce,
		reloadIfLoaded,
		loadCounts,
		reload,
		markRead,
		archive,
		readAll,
		markSeen,
		applyFrame,
		fetchActionStates,
		refreshAction,
		accept,
		reject
	}
}

// vim: ts=4
