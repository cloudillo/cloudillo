// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Whether the edits of an open document are saved, independent of the transport */
export interface SyncState {
	/** The link is up and the initial sync is done */
	connected: boolean
	/** There are edits the server has not confirmed */
	pending: boolean
	/** ms; when the oldest unconfirmed edit was made. Absent if not known. */
	pendingSince?: number
	/** The local cache confirmed every pending edit */
	safeOnDevice: boolean
	/** ms; the last moment it was connected with nothing pending */
	lastSyncedAt?: number
	/** A write may be missing on the server: it got no answer, or was refused while the edit is
	 *  still shown. Stays set. */
	lost?: boolean
	/** The server closed the link with this code and nothing will reopen it */
	closeCode?: number
}

export interface SyncSource {
	/** The same object until something changes */
	getSyncState(): SyncState
	/** Returns the unsubscribe function */
	onSyncChange(cb: () => void): () => void
}

/** `old` itself when `now` changes nothing, else the new state with its `lastSyncedAt` */
export function nextSyncState(old: SyncState, now: Omit<SyncState, 'lastSyncedAt'>): SyncState {
	if (
		now.connected === old.connected &&
		now.pending === old.pending &&
		now.pendingSince === old.pendingSince &&
		now.safeOnDevice === old.safeOnDevice &&
		now.lost === old.lost &&
		now.closeCode === old.closeCode
	) {
		return old
	}
	// True until now, or from now on
	const saved = !now.lost && ((now.connected && !now.pending) || (old.connected && !old.pending))
	return { ...now, lastSyncedAt: saved ? Date.now() : old.lastSyncedAt }
}

/**
 * One state for a document with a second store beside it, such as its comments. `connected` and
 * `closeCode` are those of `main` only: a refused `extra` link must not look like a lost document.
 */
export function joinSync(main: SyncSource, extra: SyncSource): SyncSource {
	let state = main.getSyncState()
	return {
		getSyncState() {
			const m = main.getSyncState()
			const e = extra.getSyncState()
			const since = [m.pendingSince, e.pendingSince].filter((s) => s !== undefined)
			state = nextSyncState(state, {
				connected: m.connected,
				pending: m.pending || e.pending,
				pendingSince: since.length ? Math.min(...since) : undefined,
				safeOnDevice: (!m.pending || m.safeOnDevice) && (!e.pending || e.safeOnDevice),
				lost: m.lost || e.lost || undefined,
				closeCode: m.closeCode
			})
			return state
		},
		onSyncChange(cb) {
			const stops = [main.onSyncChange(cb), extra.onSyncChange(cb)]
			return () => {
				for (const stop of stops) stop()
			}
		}
	}
}

// vim: ts=4
