// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * CRDT Document Offline Persistence
 *
 * Stores incremental Yjs updates via the shell's encrypted cache for
 * near-zero data loss. Mirrors y-indexeddb's approach: each update is
 * persisted immediately as a separate log entry, with periodic compaction.
 *
 * An own edit is logged with a mark, which makes the shell count it as unsynced. Only the server's
 * confirmation of that very edit removes the mark: whatever goes wrong in between leaves it there.
 */

import { type AppMessageBus, type CrdtCacheData, randomId } from '@cloudillo/core'
import * as Y from 'yjs'

import type { SyncTracker } from './sync-tracker.js'

const COMPACT_THRESHOLD = 300

/** The document's epoch, `none` without a valid one. A document replaced by its converted copy
 *  gets a new epoch. Same rule as the server: cloudillo-rs `crates/cloudillo-crdt/src/websocket.rs`
 *  `read_epoch`. */
export function docEpoch(yDoc: Y.Doc): string {
	const epoch = yDoc.getMap('m').get('epoch')
	return typeof epoch === 'string' && /^[A-Za-z0-9_-]{8,64}$/.test(epoch) ? epoch : 'none'
}

export class CrdtPersistence {
	private updateCount = 0
	private listening = false
	private wsSynced = false
	/** Set by the first `startPersisting()`. Before that the document may be incomplete, and a cold
	 *  open must not find a cache of a few edits only. */
	private started = false
	/** Of edits that this document holds and the server has not confirmed: own ones, and those of
	 *  other tabs that came with a read */
	private marks = new Set<string>()
	/** The last compact, and those before it */
	private compacting = Promise.resolve()
	/** The shell knows no marks, only one flag for the whole cache, which a compact clears */
	private oldShell = false
	/** That flag may be set, and no compact has tried to clear it since. `markConfirmed` does so;
	 *  if that fails, the flag stays until the next regular compact. */
	private flagged = false
	/** The shell does not let this app use the cache: nothing is written */
	private refused = false
	/** The cache was loaded with edits the server may not have, or the shell cannot tell */
	loadedDirty = false
	/** Learns which edits are cached, and knows whether all are on the server */
	tracker?: Pick<SyncTracker, 'markSafe' | 'markUnsent' | 'confirmed' | 'isOwn'>
	/** Set once the document was replaced: nothing is written from then on */
	private discarding?: Promise<void>

	/** `canWrite`: the connection is opened for writing. The server drops the edits of any other,
	 *  so its sync leaves the marks for the next writable open. */
	constructor(
		private bus: AppMessageBus,
		private docId: string,
		private yDoc: Y.Doc,
		private canWrite: boolean
	) {}

	/**
	 * Signal that the websocket has reached a synced state. Called from crdt.ts on the WS 'sync'
	 * event (both initial sync and reconnect-sync). The marks stay: our edits were sent, but the
	 * server has not confirmed them yet (`markConfirmed`).
	 */
	markSynced(): void {
		if (this.wsSynced) return
		this.wsSynced = true
		// Only this compact claims the cold open (`claim`): a later one may hold a document the
		// server has replaced since. If it races a conversion, the next open heals it: the server
		// refuses the old epoch, which drops its cache.
		void this.compact(true)
	}

	/** The server has every edit of the document: remove their marks, or an older shell's flag.
	 *  Never rejects. After a failure the next confirmation sends the marks again; the flag waits
	 *  for the next regular compact, as each try writes the whole document. */
	async markConfirmed(): Promise<void> {
		if (!this.canWrite) return
		if (this.oldShell) {
			if (this.flagged && this.wsSynced) {
				// First: the merge of this compact confirms again
				this.flagged = false
				void this.compact()
			}
			return
		}
		if (!this.marks.size || this.hasPending()) return
		const marks = [...this.marks]
		this.marks.clear()
		try {
			await this.bus.crdtCacheConfirm(this.docId, marks)
		} catch (err) {
			console.error('[CRDT] Failed to confirm cached edits:', err)
			for (const mark of marks) this.marks.add(mark)
		}
	}

	/** Whether the document holds updates that wait for missing ones. Yjs tells nobody of these, so
	 *  they are not sent and not tracked. */
	private hasPending(): boolean {
		const { pendingStructs, pendingDs } = this.yDoc.store
		return !!(pendingStructs || pendingDs)
	}

	/** Signal that the websocket has disconnected — subsequent updates count as offline. */
	markDisconnected(): void {
		this.wsSynced = false
	}

	/** Load cached state from shell storage. Returns true if cache existed. */
	async loadCached(): Promise<boolean> {
		const updates = await this.bus.crdtCacheRead(this.docId)
		this.refused = !!updates?.refused
		this.oldShell = !this.refused && !updates?.marks
		if (!updates || updates.length === 0) return false

		// Yield to the browser event loop so Chrome's 'message' handler
		// measurement completes before expensive Y.js processing.
		await new Promise<void>((resolve) => setTimeout(resolve, 0))

		this.loadedDirty = updates.dirty !== false
		this.flagged = this.oldShell && this.loadedDirty
		this.merge(updates)
		this.updateCount = updates.length
		return true
	}

	/** Apply cached updates. The origin is not the provider, so it sends them to the server. Their
	 *  marks come in the same tick: a confirmation before it does not cover them. */
	private merge(updates: CrdtCacheData): void {
		Y.transact(
			this.yDoc,
			() => {
				for (const update of updates) {
					Y.applyUpdate(this.yDoc, update)
				}
			},
			this,
			false
		)
		for (const mark of updates.marks ?? []) this.marks.add(mark)
		if (this.hasPending()) this.tracker?.markUnsent()
		// Without news in it, no update event leads to a confirmation
		if (this.tracker?.confirmed) void this.markConfirmed()
	}

	/** Start listening for doc updates and persisting them. Call after WS sync, or at once when
	 *  opening offline from the cache. */
	startPersisting(): void {
		if (this.listening || this.discarding) return
		this.listening = true
		this.started = true
		this.yDoc.on('update', this.handleUpdate)
	}

	private handleUpdate = (update: Uint8Array, origin: unknown): void => {
		if (origin === this) return
		// A reader has no edits to send, and what comes from the server is there already
		const own = this.canWrite && (this.tracker?.isOwn(origin) ?? true)
		void this.append(update, own, own && !this.wsSynced).then((written) => {
			if (written) this.tracker?.markSafe(update)
		})
		// Marks are left after a refused confirm, or this brought what `hasPending()` waited for
		if (!own && this.tracker?.confirmed) void this.markConfirmed()
		if (++this.updateCount >= COMPACT_THRESHOLD) void this.compact()
	}

	/** Log `update` in the cache, with a mark if it is an `own` edit; resolves true only if the
	 *  shell wrote it. `offline` is for older shells. Never rejects. */
	private async append(update: Uint8Array, own: boolean, offline: boolean): Promise<boolean> {
		if (this.refused) return false
		const { clientID } = this.yDoc
		const epoch = docEpoch(this.yDoc)
		const mark = own && !this.oldShell ? `${epoch}:sent:${randomId()}` : undefined
		// Before the answer: a confirmation may come first
		if (mark) this.marks.add(mark)
		if (this.oldShell && offline) this.flagged = true
		// Extract current clock for our clientId
		const sv = Y.encodeStateVector(this.yDoc)
		const decoded = Y.decodeStateVector(sv)
		const clock = decoded.get(clientID) ?? 0
		try {
			return await this.bus.crdtCacheAppend(
				this.docId,
				update,
				clientID,
				clock,
				offline,
				epoch,
				mark
			)
		} catch (err) {
			console.error('[CRDT] Failed to persist update:', err)
			return false
		}
	}

	/**
	 * The connection dropped before the server confirmed `updates`, and the cache may not have
	 * them: log them (again). Also after `destroy()`, as closing the document drops the connection.
	 * Resolves whether they are in the cache.
	 */
	async saveUnconfirmed(updates: Uint8Array[]): Promise<boolean> {
		if (!this.canWrite || !this.started || this.discarding) return false
		return this.append(Y.mergeUpdates(updates), true, true)
	}

	/**
	 * Write the whole document to the cache, in place of the log entries it covers: the shell deletes
	 * those this window has read or appended. All tabs of a document share the cache, and the state
	 * replaces theirs: so a compact only starts while synced, and merges the cache into the document
	 * first. The merge goes upstream (its origin is not the provider): safe because
	 * the shell keeps what callers without write access cache apart (`cacheKey` in
	 * `shell/src/message-bus/handlers/crdt.ts`). A reader skips it: the server would drop it anyway.
	 * An update another tab logs between the read and the write stays in the log.
	 * `claim`: the first compact after this tab's server sync, which makes the document's epoch the
	 * one a cold open reads.
	 */
	private compact(claim = false): Promise<void> {
		if (this.refused || !this.wsSynced || this.discarding) return Promise.resolve()
		// Reset now, or every update made during the read would start another compact
		this.updateCount = 0
		// One at a time: the shell deletes every row this window has read, so the write of one
		// compact would delete a row that only the read of the next one has returned
		this.compacting = this.compacting.then(() => this.runCompact(claim))
		return this.compacting
	}

	/** Never rejects */
	private async runCompact(claim: boolean): Promise<void> {
		if (this.discarding) return
		try {
			const epoch = docEpoch(this.yDoc)
			if (this.canWrite) this.merge(await this.bus.crdtCacheRead(this.docId, epoch))
			if (this.discarding) return
			// Only an older shell needs its flag cleared, and only if the server has all this
			// holds: it may have disconnected meanwhile, or the merge brought edits of another
			// tab. If not, the next confirmation starts another compact.
			const clearDirty =
				this.oldShell && this.canWrite && this.wsSynced && !!this.tracker?.confirmed
			if (this.oldShell) this.flagged = !clearDirty
			await this.bus.crdtCacheCompact(
				this.docId,
				Y.encodeStateAsUpdate(this.yDoc),
				clearDirty,
				epoch,
				claim
			)
		} catch (err) {
			// An older shell's flag may stay set, the safe direction: the next regular compact
			// decides again whether to clear it. Trying at once would repeat on every confirmation.
			console.error('[CRDT] Failed to compact cache:', err)
		}
	}

	/**
	 * Stop persisting and, while synced, flush a final compact. Returns a Promise so callers
	 * that want flush-on-leave semantics (visibilitychange / beforeunload)
	 * can await the IPC round-trip; React effect cleanups can fire-and-
	 * forget via `void persistence.destroy()`.
	 */
	async destroy(): Promise<void> {
		if (this.listening) {
			this.yDoc.off('update', this.handleUpdate)
			this.listening = false
			await this.compact()
		}
	}

	/**
	 * The document was replaced on the server: stop persisting without a final compact and drop
	 * the cached copy. Resolves when the shell has answered; the shell itself warns when that copy
	 * held edits the server never received. A failed drop is only logged.
	 */
	discard(): Promise<void> {
		this.discarding ??= this.drop()
		return this.discarding
	}

	private async drop(): Promise<void> {
		const epoch = docEpoch(this.yDoc)
		this.yDoc.off('update', this.handleUpdate)
		this.listening = false
		try {
			await this.bus.crdtCacheDrop(this.docId, epoch)
		} catch (err) {
			console.error('[CRDT] Failed to drop the cache of a replaced document:', err)
		}
	}
}

// vim: ts=4
