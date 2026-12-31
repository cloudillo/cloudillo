// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { nextSyncState, type SyncSource, type SyncState } from '@cloudillo/core'
import * as encoding from 'lib0/encoding'
import { writeSyncStep1 } from 'y-protocols/sync'
import type { WebsocketProvider } from 'y-websocket'

import type { CrdtPersistence } from './crdt-persistence.js'
import { MESSAGE_SYNC, type SyncObserver } from './skip-known-updates.js'

/** An edit without an echo for this long is asked about: a no-op never gets one */
export const PROBE_AFTER_MS = 3000

interface Edit {
	update: Uint8Array
	at: number
	/** The local cache confirmed it */
	safe: boolean
	/** Another client may send the same bytes, so seeing them proves nothing about older edits */
	shared: boolean
}

export interface SyncTrackerOptions {
	/** Opened for writing; a reader never has pending edits */
	canWrite: boolean
	/** Whether the server takes edits from the current connection. It silently ignores those of a
	 *  read-only one but still answers a probe, which then proves nothing. */
	storesEdits: () => boolean
	persistence: Pick<CrdtPersistence, 'loadedDirty' | 'markConfirmed' | 'saveUnconfirmed'>
}

/** Edits that came from the local cache, whose bytes are not known one by one */
function cachedEdits(): Edit {
	return { update: new Uint8Array(), at: 0, safe: true, shared: true }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
	return a.length === b.length && a.every((byte, i) => byte === b[i])
}

/**
 * Knows which local edits the server has not confirmed. The server sends each update back to its
 * sender, with the same bytes, once it is stored. What gets no such echo is confirmed by a probe:
 * the server handles the messages of a connection in order, and closes it when it cannot store
 * one, so its answer to a SyncStep1 confirms everything sent before.
 *
 * Create it right after the provider: its `update` listener must run after y-websocket's.
 */
export class SyncTracker implements SyncSource, SyncObserver {
	/** Sent on this connection, oldest first */
	private sent: Edit[] = []
	/** Made without a connection, or unconfirmed when it dropped. They go out in the handshake, so
	 *  only a probe after the next sync confirms them. */
	private unsent: Edit[] = []
	/** Open POSTs of this connection */
	private posts = 0
	private synced = false
	/** What the answer to the open probe confirms */
	private probed?: Set<Edit>
	private timer?: ReturnType<typeof setTimeout>
	/** See `markUnsent()` */
	private held = false
	private listeners = new Set<() => void>()
	private state: SyncState = { connected: false, pending: false, safeOnDevice: true }

	constructor(
		private provider: WebsocketProvider,
		private opts: SyncTrackerOptions
	) {
		if (opts.canWrite) {
			if (opts.persistence.loadedDirty) this.unsent.push(cachedEdits())
			provider.doc.on('update', this.onEdit)
		}
		provider.on('sync', (synced: boolean) => {
			if (synced) this.onSynced()
		})
		provider.on('status', ({ status }: { status: string }) => {
			if (status === 'disconnected') this.onDrop()
		})
		this.refresh()
	}

	getSyncState(): SyncState {
		return this.state
	}

	onSyncChange(cb: () => void): () => void {
		this.listeners.add(cb)
		return () => {
			this.listeners.delete(cb)
		}
	}

	/** The server has every edit of this document */
	get confirmed(): boolean {
		return this.synced && !this.pending && !this.held
	}

	/** Whether an update of `origin` is an edit to send, not one that came from the server */
	isOwn(origin: unknown): boolean {
		return origin !== this.provider
	}

	/** The local cache holds `update`, the same object that the document emitted */
	markSafe(update: Uint8Array): void {
		const edit = [...this.unsent, ...this.sent].find((e) => e.update === update)
		if (!edit) return
		edit.safe = true
		this.refresh()
	}

	/** The document took cached updates that wait for missing ones. Nothing sends those on this
	 *  connection, not even once the missing ones arrive from the server: only the next handshake
	 *  does, so until then not everything is confirmed. */
	markUnsent(): void {
		if (this.provider.wsconnected) this.held = true
		else this.unsent.push(cachedEdits())
		this.refresh()
	}

	/** The number of open POSTs of the current socket changed; it goes down only on a 2xx */
	onPost(inFlight: number): void {
		this.posts = inFlight
		if (inFlight) {
			this.refresh()
			return
		}
		this.probe()
		this.settle()
	}

	/** An update arrived from the server, as sent */
	onUpdate(update: Uint8Array): void {
		const i = this.sent.findIndex((e) => sameBytes(e.update, update))
		if (i < 0) return
		// An open POST travels apart, so the order of the socket says nothing about it
		if (this.sent[i].shared || this.posts) this.sent.splice(i, 1)
		else this.sent.splice(0, i + 1)
		this.settle()
	}

	/** A SyncStep2 arrived. The handshake's comes before the first probe, so it is no answer. */
	onSyncStep2(): void {
		const { probed } = this
		if (!probed) return
		this.probed = undefined
		this.sent = this.sent.filter((e) => !probed.has(e))
		this.unsent = this.unsent.filter((e) => !probed.has(e))
		this.settle()
	}

	private get pending(): boolean {
		return this.posts > 0 || this.sent.length > 0 || this.unsent.length > 0
	}

	private onEdit = (update: Uint8Array, origin: unknown): void => {
		if (!this.isOwn(origin)) return
		const cached = origin === this.opts.persistence
		// Not by `readyState`: a closing socket confirms nothing before `onDrop` moves the edit
		const list = this.provider.wsconnected ? this.sent : this.unsent
		list.push({
			update,
			at: Date.now(),
			safe: cached,
			// Without items (a leading 0) it is only a deletion, which a peer can make as well
			shared: cached || update[0] === 0
		})
		this.arm()
		this.refresh()
	}

	private onSynced(): void {
		this.synced = true
		// The handshake has just sent `unsent`. Without any there is nothing to ask about.
		if (this.unsent.length) this.probe()
		this.settle()
	}

	private onDrop(): void {
		this.synced = false
		this.probed = undefined
		clearTimeout(this.timer)
		this.timer = undefined
		this.unsent = this.unsent.concat(this.sent)
		this.sent = []
		// Handshake content that was still being posted: not a tracked edit, so from the cache
		if (this.held || (this.posts && !this.unsent.length)) this.unsent.push(cachedEdits())
		this.held = false
		this.posts = 0
		this.refresh()
		// The others are in the cache already, with their mark
		const unsafe = this.unsent.filter((e) => !e.safe)
		if (unsafe.length) void this.save(unsafe)
	}

	private async save(edits: Edit[]): Promise<void> {
		if (!(await this.opts.persistence.saveUnconfirmed(edits.map((e) => e.update)))) return
		for (const edit of edits) edit.safe = true
		this.refresh()
	}

	/** Something was confirmed */
	private settle(): void {
		this.arm()
		this.refresh()
		if (this.confirmed) void this.opts.persistence.markConfirmed()
	}

	/** Ask about the oldest sent edit once it is due */
	private arm(): void {
		if (this.timer || this.probed || !this.synced || !this.sent.length) return
		this.timer = setTimeout(
			() => {
				this.timer = undefined
				if (this.sent.length && Date.now() - this.sent[0].at >= PROBE_AFTER_MS) this.probe()
				else this.arm()
			},
			this.sent[0].at + PROBE_AFTER_MS - Date.now()
		)
	}

	private probe(): void {
		const { ws, wsconnected, doc } = this.provider
		// Not before the sync: the answer to the handshake would pass for this one's
		if (!this.synced || this.probed || !this.pending) return
		// `onPost` comes back here when the last POST is done
		if (this.posts || !this.opts.storesEdits()) return
		if (!wsconnected || !ws || ws.readyState !== ws.OPEN) return
		this.probed = new Set([...this.unsent, ...this.sent])
		const encoder = encoding.createEncoder()
		encoding.writeVarUint(encoder, MESSAGE_SYNC)
		writeSyncStep1(encoder, doc)
		ws.send(encoding.toUint8Array(encoder))
	}

	private refresh(): void {
		const next = nextSyncState(this.state, {
			connected: this.synced,
			pending: this.pending,
			// Not the age of what a handshake or a POST carries
			pendingSince: this.unsent.length || this.posts ? undefined : this.sent[0]?.at,
			safeOnDevice: [...this.unsent, ...this.sent].every((e) => e.safe)
		})
		if (next === this.state) return
		this.state = next
		for (const cb of [...this.listeners]) cb()
	}
}

// vim: ts=4
