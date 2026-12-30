// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The bus-wired DocBar — what apps actually mount.
 *
 * Deliberately router-free: `hooks.tsx` imports `react-router-dom` at module
 * scope and the router is only a devDependency here, so anything that reaches
 * it drags the router into every app bundle. This talks to `getAppBus()`
 * directly instead.
 */

import { type DocInfo, docRef, getAppBus, type PresenceEntry, parseAppHash } from '@cloudillo/core'
import * as React from 'react'
import type { Awareness } from 'y-protocols/awareness'
import type { WebsocketProvider } from 'y-websocket'

import { Button } from './components/Button/Button.js'
import { DocBarUserClickContext } from './components/DocBar/DocBarPresence.js'
import { DocBar, type DocBarSubItem } from './components/DocBar/index.js'
import { useToast } from './components/Toast/index.js'
import { useLibTranslation } from './i18n.js'
import { IcLink, IcShare } from './icons.js'
import { useDocPresence, usePresenceContext } from './presence.js'

// Re-exported here so an app can type an `AppDocBar` `sub` object without
// reaching into `components/`.
export type { DocBarSubItem }

export interface UseDocBarReturn {
	info?: DocInfo
	/** The name to display — optimistically the pending one during a rename. */
	title?: string
	/** Resolution state of the document. `undefined` until the shell's first push. */
	state?: DocInfo['state']
	canRename: boolean
	/** The viewer may share this document to their feed: a signed-in identity plus write access
	 *  to a local row that ORIGINATES here. Not the rename rule — rename reaches a mirrored
	 *  copy, a post cannot widen one. False for a guest. */
	canPost: boolean
	rename(name: string): Promise<void>
	renaming: boolean
	/** True in an embedded document, where no chrome of any kind belongs. */
	hidden: boolean
}

/**
 * What the shell last told about the open document; `undefined` until its first push. The shell
 * pushes `doc:info` unprompted, so there is nothing to poll and no fetch here.
 */
export function useBusDocInfo(): DocInfo | undefined {
	const [info, setInfo] = React.useState<DocInfo | undefined>(undefined)
	React.useEffect(() => {
		const bus = getAppBus()
		return bus.onDocInfo((next) => {
			// Drop a push for the document we navigated away from. Standalone and test
			// mounts have no resId on the bus: dropping there would blank the bar for good.
			if (bus.resId && next.resId && next.resId !== bus.resId) return
			setInfo(next)
		})
	}, [])
	return info
}

/** Document identity and rename, straight from the shell. */
export function useDocBar(): UseDocBarReturn {
	const { t } = useLibTranslation()
	const { error: toastError } = useToast()
	const info = useBusDocInfo()
	// Set while a rename is in flight so the name changes under the user's
	// cursor immediately rather than after the shell's round trip.
	const [pendingTitle, setPendingTitle] = React.useState<string | undefined>(undefined)
	const [renaming, setRenaming] = React.useState(false)
	// An embed has no bar at all. Read from the hash rather than from
	// `bus.embedded`: this runs before `bus.init()` has parsed it, so the bus would
	// still say false and the bar would render inside every embed. Resolved once,
	// since it cannot change.
	const [hidden] = React.useState(() => parseAppHash(window.location.hash).isEmbed)

	// Retire the optimistic name only once a push confirms it. A push
	// that lands mid-rename (a pin change, say) must not revert the box.
	React.useEffect(() => {
		setPendingTitle((pending) => (info?.fileName === pending ? undefined : pending))
	}, [info])

	// `AppDocBar` reads `getAppBus().access` at render time (the "View only" chip); a
	// corrective `auth:init.push` can change it with no `doc:info` push, so re-render on it.
	const [, bump] = React.useReducer((n: number) => n + 1, 0)
	React.useEffect(() => getAppBus().onIdentityChange(() => bump()), [])

	const rename = React.useCallback(
		async (name: string) => {
			const fileName = name.trim()
			if (!fileName) return

			const bus = getAppBus()
			setPendingTitle(fileName)
			setRenaming(true)
			try {
				// `renameDocument` reports a refused rename through `ok`, but
				// still throws outright if the bus was never initialized.
				const res = await bus.renameDocument(fileName)
				if (!res.ok) {
					setPendingTitle(undefined)
					toastError(res.error || t('Could not rename the document'))
					return
				}
				// The resolver may hand back a different name than the one asked
				// for — a de-duplicating rename turns "Notes" into "Notes (2)".
				// Without re-pointing the optimistic name the confirming push never
				// matches, and the bar shows the requested name until remount.
				// Setting rather than clearing avoids a flash of the old name.
				const applied = res.fileName ?? fileName
				setPendingTitle(applied)
				// Keep the shell's tab title in step: an `appManaged` app owns
				// that string, so the shell will not update it on its own.
				bus.setTitle(applied)
			} catch (err) {
				setPendingTitle(undefined)
				toastError((err as Error).message || t('Could not rename the document'))
			} finally {
				setRenaming(false)
			}
		},
		[t, toastError]
	)

	return {
		info,
		title: pendingTitle ?? info?.fileName,
		state: info?.state,
		canRename: !!info?.canRename,
		canPost: !!info?.canPost,
		rename,
		renaming,
		hidden
	}
}

/** What the bar says about the connection; none while all is well. */
type ConnectionNote = 'offline' | 'reconnecting' | 'synced'

/**
 * A non-Yjs connection the bar can report on — `RtdbClient` satisfies it structurally.
 * `onConnectionChange` fires on transitions only and returns an unsubscribe.
 */
export type ConnectionSource = {
	isConnected(): boolean
	onConnectionChange(cb: (connected: boolean) => void): () => void
}

function isConnectionSource(src: WebsocketProvider | ConnectionSource): src is ConnectionSource {
	return typeof (src as ConnectionSource).onConnectionChange === 'function'
}

/**
 * Connection state off a y-websocket provider or a `ConnectionSource`: "Offline" at once when
 * the browser is offline, "Reconnecting…" after 3 s down otherwise, then a brief "Synced" — only
 * after a note was shown, so a blip nobody saw stays silent. A provider counts as synced on its
 * `sync` event; a `ConnectionSource` has none, so reconnecting (after its queue flush) counts.
 * Exported for tests (`@internal`).
 */
export function useConnectionNote(
	source?: WebsocketProvider | ConnectionSource | null
): ConnectionNote | undefined {
	const [note, setNote] = React.useState<ConnectionNote>()
	React.useEffect(() => {
		setNote(undefined)
		const src = source
		if (!src) return
		let timer: ReturnType<typeof setTimeout> | undefined
		let shown = false
		const show = (n: ConnectionNote | undefined, ms = 0) => {
			clearTimeout(timer)
			timer = setTimeout(() => {
				if (n === 'offline' || n === 'reconnecting') shown = true
				setNote(n)
			}, ms)
		}
		const isUp = isConnectionSource(src) ? () => src.isConnected() : () => src.wsconnected
		const onStatus = () => {
			if (isUp()) clearTimeout(timer)
			else show(navigator.onLine ? 'reconnecting' : 'offline', navigator.onLine ? 3000 : 0)
		}
		const onSynced = () => {
			if (shown) {
				shown = false
				setNote('synced')
				show(undefined, 2000)
			} else show(undefined)
		}
		let unsubscribe: () => void
		if (isConnectionSource(src)) {
			unsubscribe = src.onConnectionChange((connected) => {
				if (connected) onSynced()
				else onStatus()
			})
		} else {
			const onSync = (synced: boolean) => {
				if (synced && src.wsconnected) onSynced()
			}
			src.on('status', onStatus)
			src.on('sync', onSync)
			unsubscribe = () => {
				src.off('status', onStatus)
				src.off('sync', onSync)
			}
		}
		onStatus()
		window.addEventListener('online', onStatus)
		window.addEventListener('offline', onStatus)
		return () => {
			clearTimeout(timer)
			unsubscribe()
			window.removeEventListener('online', onStatus)
			window.removeEventListener('offline', onStatus)
		}
	}, [source])
	return note
}

export interface AppDocBarProps {
	/**
	 * Yjs awareness for the presence roster, for an app that has one and no
	 * `PresenceProvider` above this bar. A provider always wins, which is how the
	 * RTDB apps feed the same slot without a prop. With neither, it renders empty.
	 */
	awareness?: Awareness | null
	/** CRDT provider: when given, the bar shows the connection state (offline, reconnecting). */
	provider?: WebsocketProvider | null
	/**
	 * A non-Yjs connection (an `RtdbClient`) whose state the bar shows the same way.
	 * `provider` wins when both are given.
	 */
	connection?: ConnectionSource | null
	className?: string
	/** Unsaved changes: rendered as the leading `*` the tab title also uses. */
	dirty?: boolean
	/**
	 * The item inside the document you are looking at — notillo's current page.
	 * Rendered as a second crumb after the document name.
	 */
	sub?: DocBarSubItem
	/** Rendered before the title — e.g. notillo's mobile sidebar toggle. */
	start?: React.ReactNode
	/** Actions scoped to `sub`, rendered right after it. */
	subActions?: React.ReactNode
	maxAvatars?: number
	/** A collaborator's face / roster row was clicked (e.g. scroll to their caret or page). */
	onUserClick?(user: PresenceEntry): void
	/** Document-wide actions. Anything scoped to `sub` belongs in `subActions`. */
	children?: React.ReactNode
}

/**
 * The DocBar, wired to the app bus. Mount it as the first row of the app root.
 *
 * Renders `null` in an embedded document.
 */
export function AppDocBar({
	awareness,
	provider,
	connection,
	className,
	dirty,
	sub,
	start,
	subActions,
	maxAvatars,
	onUserClick,
	children
}: AppDocBarProps) {
	const { info, title, state, canRename, canPost, rename, renaming, hidden } = useDocBar()
	const { t } = useLibTranslation()
	const { success: toastSuccess, error: toastError } = useToast()
	// An app that computed the roster once — RTDB apps do, and so does any Yjs app
	// that needs presence outside the bar — provides it here. Only without a
	// provider does the bar subscribe on its own, and never in an embed.
	const provided = usePresenceContext()
	const own = useDocPresence(hidden || provided ? undefined : awareness)
	const { users } = provided ?? own
	const note = useConnectionNote(hidden ? undefined : (provider ?? connection))

	if (hidden) return null

	return (
		// DocBar renders DocBarPresence and has no prop for the click: hand it down past it.
		<DocBarUserClickContext.Provider value={onUserClick}>
			<DocBar
				className={className}
				owner={info?.owner}
				showOwner={!!info?.isCrossOwner}
				title={title}
				// No push yet is the same thing as still resolving, as far as the
				// title area is concerned.
				state={state ?? 'loading'}
				dirty={dirty}
				canRename={canRename}
				onRename={rename}
				renaming={renaming}
				sub={sub}
				// With the name, not in the trailing cluster: what it copies is the
				// document's identity, while the trailing cluster is the app's own actions.
				//
				// `docRef` is the same writer the shell's `buildRef` uses for a document
				// route. Built here rather than asked of the shell — one getter beats a new
				// message type. No `?nav=`: an app never pushes it back into the shell URL.
				//
				// `immediate` keeps the clipboard write inside the click's user-activation
				// window — `Button` otherwise defers the handler past its press animation,
				// which Safari and Firefox reject as a user-gesture-less clipboard write.
				titleActions={
					state === 'ready' &&
					info?.resId && (
						<Button
							variant="link"
							immediate
							icon={<IcLink />}
							title={t('Copy reference')}
							aria-label={t('Copy reference')}
							onClick={() =>
								navigator.clipboard
									.writeText(docRef(getAppBus().appName ?? '', info.resId))
									.then(() => toastSuccess(t('Reference copied')))
									.catch((err: Error) => {
										console.error('[DocBar] Copy reference failed', err)
										toastError(t('Failed to copy reference'))
									})
							}
						/>
					)
				}
				start={start}
				subActions={subActions}
				presence={users}
				maxAvatars={maxAvatars}
			>
				{/* Not `Tag`: it pulls in react-router, and this module stays router-free.
				    Read at render time; `useDocBar` re-renders on identity changes. */}
				{state === 'ready' && getAppBus().accessCapped && (
					<span
						className="c-tag small"
						title={
							getAppBus().accessCapReason === 'old'
								? t(
										'This document uses an old format that this app version can no longer edit.'
									)
								: t(
										'This document was saved by a newer app version. Reload to edit.'
									)
						}
					>
						{getAppBus().accessCapReason === 'old'
							? t('Read-only: old format')
							: t('Read-only: newer version')}
					</span>
				)}
				{state === 'ready' &&
					!getAppBus().accessCapped &&
					getAppBus().access !== 'write' &&
					getAppBus().access !== 'comment' && (
						<span className="c-tag small">{t('View only')}</span>
					)}
				{note && (
					<span role="status" className="text-muted small">
						{note === 'offline'
							? // An RTDB queue lives in memory: nothing is saved on the device.
								provider
								? t('Offline · changes saved on this device')
								: t('Offline · changes will sync when you reconnect')
							: note === 'reconnecting'
								? t('Reconnecting…')
								: t('Synced')}
					</span>
				)}
				{/* An embedded document never gets here — `hidden` returned above. A
			    document that has not resolved yet has nothing to post, and a
			    share-link guest has no feed to post it to: the click would only
			    navigate them out of the document they were sent. */}
				{state === 'ready' && canPost && (
					<Button
						variant="link"
						icon={<IcShare />}
						title={t('Share to feed')}
						aria-label={t('Share to feed')}
						onClick={() =>
							getAppBus()
								.postToFeed()
								.catch((err: Error) => {
									// The wire message is a protocol string, not UI copy — log it,
									// never toast it. The toast needs an app-mounted <Toasts/> sink;
									// the log always lands.
									console.error('[DocBar] Share to feed failed', err)
									toastError(t('Could not share this document'))
								})
						}
					/>
				)}
				{children}
			</DocBar>
		</DocBarUserClickContext.Provider>
	)
}

// vim: ts=4
