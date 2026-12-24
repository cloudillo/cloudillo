// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * CRDT Document Offline Persistence
 *
 * Stores incremental Yjs updates via the shell's encrypted cache for
 * near-zero data loss. Mirrors y-indexeddb's approach: each update is
 * persisted immediately as a separate log entry, with periodic compaction.
 */

import type { AppMessageBus } from '@cloudillo/core'
import * as Y from 'yjs'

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
	/** Set once the document was replaced: nothing is written from then on */
	private discarding?: Promise<void>

	/** `canWrite`: the connection is opened for writing. The server drops the edits of any other,
	 *  so its sync leaves the dirty flag for the next writable open. */
	constructor(
		private bus: AppMessageBus,
		private docId: string,
		private yDoc: Y.Doc,
		private canWrite: boolean
	) {}

	/**
	 * Signal that the websocket has reached a synced state. A writer's cached
	 * updates are now on the server, so we can clear the dirty flag. Called from
	 * crdt.ts on the WS 'sync' event (both initial sync and reconnect-sync).
	 */
	markSynced(): void {
		const wasOffline = !this.wsSynced
		this.wsSynced = true
		// Clears the dirty flag too, and only on the offline→online transition. Only this compact
		// claims the cold open (`claim`): a later one may hold a document the server has replaced
		// since. If it fails, the dirty flag stays until the next sync after a disconnect or the
		// next open. If it races a conversion, the next open heals it: the server refuses the old
		// epoch, which drops its cache.
		if (wasOffline) void this.compact(this.canWrite, true)
	}

	/** Signal that the websocket has disconnected — subsequent updates count as offline. */
	markDisconnected(): void {
		this.wsSynced = false
	}

	/** Load cached state from shell storage. Returns true if cache existed. */
	async loadCached(): Promise<boolean> {
		const updates = await this.bus.crdtCacheRead(this.docId)
		if (!updates || updates.length === 0) return false

		// Yield to the browser event loop so Chrome's 'message' handler
		// measurement completes before expensive Y.js processing.
		await new Promise<void>((resolve) => setTimeout(resolve, 0))

		this.merge(updates)
		this.updateCount = updates.length
		return true
	}

	/** Apply cached updates. The origin is not the provider, so it sends them to the server. */
	private merge(updates: Uint8Array[]): void {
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
	}

	/** Start listening for doc updates and persisting them. Call after WS sync, or at once when
	 *  opening offline from the cache. */
	startPersisting(): void {
		if (this.listening || this.discarding) return
		this.listening = true
		this.yDoc.on('update', this.handleUpdate)
	}

	private handleUpdate = (update: Uint8Array, origin: unknown): void => {
		if (origin === this) return

		// Extract current clock for our clientId
		const sv = Y.encodeStateVector(this.yDoc)
		const decoded = Y.decodeStateVector(sv)
		const clock = decoded.get(this.yDoc.clientID) ?? 0

		// A reader has no edits to send: what it receives while reconnecting is not unsynced
		const offline = this.canWrite && !this.wsSynced
		this.bus
			.crdtCacheAppend(
				this.docId,
				update,
				this.yDoc.clientID,
				clock,
				offline,
				docEpoch(this.yDoc)
			)
			.catch((err) => {
				console.error('[CRDT] Failed to persist update:', err)
			})
		if (++this.updateCount >= COMPACT_THRESHOLD) void this.compact()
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
	private async compact(clearDirty = false, claim = false): Promise<void> {
		if (!this.wsSynced || this.discarding) return
		// Reset now, or every update made during the read would start another compact
		this.updateCount = 0
		try {
			const epoch = docEpoch(this.yDoc)
			if (this.canWrite) this.merge(await this.bus.crdtCacheRead(this.docId, epoch))
			if (this.discarding) return
			// Disconnected meanwhile (always so for the compact of `destroy`): the write loses
			// nothing, but the document may hold edits the server does not have
			await this.bus.crdtCacheCompact(
				this.docId,
				Y.encodeStateAsUpdate(this.yDoc),
				clearDirty && this.wsSynced,
				epoch,
				claim
			)
		} catch (err) {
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
