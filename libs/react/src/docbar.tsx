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

import {
	closeCodeError,
	type DocInfo,
	docRef,
	formatBytes,
	getAppBus,
	type PresenceEntry,
	parseAppHash,
	type SyncSource,
	type SyncState
} from '@cloudillo/core'
import { docSync } from '@cloudillo/crdt'
import * as React from 'react'
import type { Awareness } from 'y-protocols/awareness'
import type { WebsocketProvider } from 'y-websocket'

import { Button } from './components/Button/Button.js'
import { DocBarUserClickContext } from './components/DocBar/DocBarPresence.js'
import {
	DocBar,
	type DocBarSubItem,
	SyncIndicator,
	type SyncIndicatorState
} from './components/DocBar/index.js'
import { TimeFormat } from './components/TimeFormat/TimeFormat.js'
import { useToast } from './components/Toast/index.js'
import { useLibTranslation } from './i18n.js'
import { IcLink, IcShare } from './icons.js'
import { useOnline } from './online.js'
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

/** How long a phase lasts before the bar puts it into words */
const NOTE_AFTER_MS = { down: 3000, saving: 5000 }

export interface SyncIndicatorInfo {
	state: SyncIndicatorState
	text?: string
	/** `text` warns that the edits may be lost */
	atRisk: boolean
	sync: SyncState
}

/**
 * What the bar shows about saving: "Offline" at once when the browser is offline, "Reconnecting…"
 * after 3 s down, "Saving…" once an edit has waited 5 s, and no text otherwise. A link that the
 * server closed for good says why, at once. `undefined` without a source.
 */
export function useSyncIndicator(given?: SyncSource | null): SyncIndicatorInfo | undefined {
	const { t } = useLibTranslation()
	// An app may bundle an `RtdbClient` from before it was a `SyncSource`
	const source = typeof given?.getSyncState === 'function' ? given : undefined
	const subscribe = React.useCallback(
		(cb: () => void) => source?.onSyncChange(cb) ?? (() => {}),
		[source]
	)
	const sync = React.useSyncExternalStore(subscribe, () => source?.getSyncState())
	const online = useOnline()

	const phase = !sync
		? undefined
		: !sync.connected && sync.closeCode !== undefined
			? 'closed'
			: !online
				? 'offline'
				: !sync.connected
					? 'down'
					: sync.pending
						? 'saving'
						: 'synced'
	// The phase that has lasted long enough to be put into words
	const [noted, setNoted] = React.useState<'down' | 'saving'>()
	// By the oldest edit's age: steady typing is always pending, though each edit is saved soon
	const since = phase === 'saving' ? sync?.pendingSince : undefined
	React.useEffect(() => {
		const left =
			since === undefined ? undefined : Math.max(0, since + NOTE_AFTER_MS.saving - Date.now())
		// "Offline" turns into "Reconnecting…" without a pause that would look like all is well
		setNoted((prev) =>
			phase === 'offline' ? 'down' : prev === phase && !left ? prev : undefined
		)
		if (phase !== 'down' && phase !== 'saving') return
		const timer = setTimeout(() => setNoted(phase), left ?? NOTE_AFTER_MS[phase])
		return () => clearTimeout(timer)
	}, [phase, since])

	if (!sync) return undefined
	if (phase === 'closed') {
		const title = t(closeCodeError(sync.closeCode).title)
		return {
			state: 'unsynced',
			text: sync.lost ? `${title} · ${t('some changes may not be saved')}` : title,
			// Anything typed from now on is lost
			atRisk: true,
			sync
		}
	}
	const trouble =
		phase === 'offline'
			? 'offline'
			: phase === 'down' && noted === 'down'
				? 'reconnecting'
				: undefined
	if (!trouble) {
		// A later successful write proves nothing about the lost one, so this stays
		if (sync.lost && !sync.pending) {
			return {
				state: 'unsynced',
				text: t('Some changes may not be saved'),
				atRisk: true,
				sync
			}
		}
		// A short drop looks as if the link were up
		return {
			state: sync.pending ? 'saving' : 'synced',
			text: phase === 'saving' && noted === 'saving' ? t('Saving…') : undefined,
			atRisk: false,
			sync
		}
	}
	const unsafe = sync.pending && !sync.safeOnDevice
	const text = trouble === 'offline' ? t('Offline') : t('Reconnecting…')
	const suffix = unsafe
		? t("keep this tab open, changes aren't saved yet")
		: sync.lost
			? t('some changes may not be saved')
			: sync.pending && t('unsynced changes')
	return {
		state: trouble,
		text: suffix ? `${text} · ${suffix}` : text,
		atRisk: unsafe || !!sync.lost,
		sync
	}
}

/** The popover's rows. Mounted when it opens, so the time is counted from then. */
function SyncDetails({
	state,
	sync,
	size
}: Pick<SyncIndicatorInfo, 'state' | 'sync'> & Pick<DocInfo, 'size'>) {
	const { t } = useLibTranslation()
	const { connected, pending, safeOnDevice, lost, closeCode } = sync
	const lastSyncedAt = connected && !pending && !lost ? Date.now() : sync.lastSyncedAt
	return (
		<div className="c-vbox g-1">
			<strong>
				{state === 'offline'
					? t('Offline')
					: connected
						? t('Connected')
						: closeCode !== undefined
							? t(closeCodeError(closeCode).title)
							: t('Reconnecting…')}
			</strong>
			{lost && (
				<span>
					{t(
						'Some changes could not be saved. Your latest changes may be missing. Reopen the document to check.'
					)}
				</span>
			)}
			{(pending || !lost) && (
				<span>
					{!pending
						? t('All changes are saved on the server.')
						: connected && state !== 'offline'
							? t('Saving changes to the server…')
							: safeOnDevice
								? t('Unsynced changes are saved on this device.')
								: t("Changes aren't saved yet. Keep this tab open.")}
				</span>
			)}
			{lastSyncedAt !== undefined && (
				<span className="text-muted small">
					{t('Last synced:')} <TimeFormat time={lastSyncedAt} />
				</span>
			)}
			{size !== undefined && (
				<>
					<span className="text-muted small">
						{t('Size:')} ~{formatBytes(size)}
					</span>
					<span className="text-muted small">
						{t('Approximate, updated after editing')}
					</span>
				</>
			)}
		</div>
	)
}

export interface AppDocBarProps {
	/**
	 * Yjs awareness for the presence roster, for an app that has one and no
	 * `PresenceProvider` above this bar. A provider always wins, which is how the
	 * RTDB apps feed the same slot without a prop. With neither, it renders empty.
	 */
	awareness?: Awareness | null
	/** CRDT provider from `openYDoc`: when given, the bar shows whether the edits are saved. */
	provider?: WebsocketProvider | null
	/**
	 * A non-Yjs document (an `RtdbClient`) whose state the bar shows the same way.
	 * `provider` wins when both are given.
	 */
	connection?: SyncSource | null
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
	const indicator = useSyncIndicator(provider ? docSync(provider) : connection)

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
				status={
					indicator && (
						<SyncIndicator
							state={indicator.state}
							text={indicator.text}
							atRisk={indicator.atRisk}
						>
							<SyncDetails
								state={indicator.state}
								sync={indicator.sync}
								size={info?.size}
							/>
						</SyncIndicator>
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
