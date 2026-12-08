// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { NotificationCounts } from '@cloudillo/core'
import { useApi } from '@cloudillo/react'
import { type ActionView, type Notification, tNotification } from '@cloudillo/types'
import * as T from '@symbion/runtype'
import { atom, useAtom, useStore } from 'jotai'
import * as React from 'react'

import type { WsBusMsg } from '../ws-bus.js'
import { getKind } from './kinds.js'

export interface NotificationStore {
	/** Unarchived rows of the home tenant (`/ws/bus` and `useApi()` both resolve to it), keyed by id. */
	items: Map<string, Notification>
	counts: NotificationCounts
	/** Referenced actions of decision-kind rows, keyed by action id; null: the fetch failed. */
	actionStates: Map<string, ActionView | null>
}

const notificationStoreAtom = atom<NotificationStore>({
	items: new Map(),
	counts: { unread: 0, unseen: 0, pending: 0 },
	actionStates: new Map()
})

// Latest request per action id with a fetch in flight: repeated loads / frames don't refetch,
// only the latest response (a forced refetch's) is applied, and the toast awaits it.
const actionFetches = new Map<string, { seq: number; promise: Promise<ActionView | null> }>()
let lastFetchSeq = 0

/** The bell store's in-flight fetch of an action, if any. */
export function inflightAction(actionId: string) {
	return actionFetches.get(actionId)?.promise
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

export function useNotifications() {
	const { api } = useApi()
	const [store, setStore] = useAtom(notificationStoreAtom)
	const jotaiStore = useStore()

	/** Newest activity first (`seq` is bumped on a group upsert). */
	const notifications = React.useMemo(
		() => [...store.items.values()].sort((a, b) => b.seq - a.seq),
		[store.items]
	)

	const fetchAction = React.useCallback(
		function fetchAction(actionId: string, force: boolean) {
			if (!api || (!force && actionFetches.has(actionId))) return
			// A cached non-null state needs no refetch; a cached `null` (failed fetch) is retried.
			if (!force && jotaiStore.get(notificationStoreAtom).actionStates.get(actionId)) return
			const seq = ++lastFetchSeq
			const isLatest = () => actionFetches.get(actionId)?.seq === seq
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
					if (isLatest()) actionFetches.delete(actionId)
				})
			actionFetches.set(actionId, { seq, promise })
		},
		[api, setStore, jotaiStore]
	)

	const fetchActionStates = React.useCallback(
		function fetchActionStates(rows: Notification[], force = false) {
			for (const n of rows) {
				if (n.ref && getKind(n.kind).decision) fetchAction(n.ref, force)
			}
		},
		[fetchAction]
	)

	/** First page of unarchived rows; replaces the store's items. */
	const load = React.useCallback(
		async function load() {
			if (!api) return
			const rows = await api.notifications.list({ archived: false })
			setStore((s) => ({ ...s, items: new Map(rows.map((n) => [n.id, n])) }))
			fetchActionStates(rows)
		},
		[api, setStore, fetchActionStates]
	)

	const loadCounts = React.useCallback(
		async function loadCounts() {
			if (!api) return
			const counts = await api.notifications.count()
			setStore((s) => ({ ...s, counts }))
		},
		[api, setStore]
	)

	const reload = React.useCallback(
		function reload() {
			load().catch((err) => console.warn('[notifications] reload failed', err))
			loadCounts().catch((err) => console.warn('[notifications] count failed', err))
		},
		[load, loadCounts]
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
			}
		},
		[api, setStore, reload]
	)

	const archive = React.useCallback(
		async function archive(n: Notification) {
			if (!api) return
			closeOsNotifications(n)
			putRow({ ...n, archivedAt: new Date().toISOString() })
			try {
				await api.notifications.update(n.id, { archived: true })
				await loadCounts()
			} catch {
				reload()
			}
		},
		[api, putRow, loadCounts, reload]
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
				await loadCounts()
			} catch {
				reload()
			}
		},
		[api, markAllRead, setStore, loadCounts, reload]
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
			switch (msg.type) {
				case 'notification': {
					const res = T.decode(tNotification, msg.data, { unknownFields: 'drop' })
					if (!T.isOk(res)) {
						console.warn('[notifications] bad frame', msg.data)
						return
					}
					const n = res.ok
					const prev = jotaiStore.get(notificationStoreAtom).items.get(n.id)
					if (n.readAt && !prev?.readAt) closeOsNotifications(n)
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
			loadCounts().catch((err) => console.warn('[notifications] count failed', err))
		},
		[jotaiStore, putRow, fetchActionStates, markAllRead, loadCounts]
	)

	/** Re-read one action's status after a decision, and the counts (`pending`). */
	const refreshAction = React.useCallback(
		function refreshAction(actionId: string) {
			fetchAction(actionId, true)
			loadCounts().catch(() => {})
		},
		[fetchAction, loadCounts]
	)

	/** Accept the referenced action (`parentId`: file-share target folder). */
	const accept = React.useCallback(
		async function accept(actionId: string, opts?: { parentId?: string }) {
			if (!api) return false
			try {
				await api.actions.accept(actionId, opts)
				return true
			} catch (err) {
				console.warn('[notifications] accept failed', actionId, err)
				return false
			} finally {
				refreshAction(actionId)
			}
		},
		[api, refreshAction]
	)

	const reject = React.useCallback(
		async function reject(actionId: string) {
			if (!api) return false
			try {
				await api.actions.reject(actionId)
				return true
			} catch (err) {
				console.warn('[notifications] reject failed', actionId, err)
				return false
			} finally {
				refreshAction(actionId)
			}
		},
		[api, refreshAction]
	)

	return {
		notifications,
		items: store.items,
		counts: store.counts,
		actionStates: store.actionStates,
		load,
		loadCounts,
		reload,
		markRead,
		archive,
		readAll,
		markSeen,
		applyFrame,
		accept,
		reject
	}
}

// vim: ts=4
