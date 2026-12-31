// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	getAppBus,
	guardUnsaved,
	nextSyncState,
	type SyncSource,
	type SyncState
} from '@cloudillo/core'

import { CollectionReference } from './collection.js'
import { DocumentReference } from './document.js'
import { RtdbPresence, type RtdbPresenceOptions } from './presence.js'
import type {
	RtdbClientOptions,
	TransactionMessage,
	TransactionOperation,
	UpdateData
} from './types.js'
import { normalizePath } from './utils.js'
import { WebSocketManager } from './websocket.js'

export interface BatchResult {
	ref: string | null
	id: string | null
}

export class WriteBatch {
	private operations: TransactionOperation[] = []

	constructor(private ws: WebSocketManager) {}

	create<T>(
		ref: CollectionReference<T> | DocumentReference<T>,
		data: T,
		options?: { ref?: string }
	): DocumentReference<T> {
		const path = ref.getPath()

		this.operations.push({
			type: 'create',
			path: normalizePath(path),
			data,
			ref: options?.ref
		})

		// Return a placeholder document reference
		// The actual ID will be known after commit
		return ref instanceof DocumentReference ? ref : ref.doc('$placeholder')
	}

	set<T>(ref: DocumentReference<T>, data: T): void {
		const path = ref.getPath()

		this.operations.push({
			type: 'replace',
			path: normalizePath(path),
			data
		})
	}

	update<T>(ref: DocumentReference<T>, data: UpdateData<T>): void {
		const path = ref.getPath()

		this.operations.push({
			type: 'update',
			path: normalizePath(path),
			data
		})
	}

	delete<T>(ref: DocumentReference<T>): void {
		const path = ref.getPath()

		this.operations.push({
			type: 'delete',
			path: normalizePath(path)
		})
	}

	async commit(): Promise<BatchResult[]> {
		const message: TransactionMessage = {
			type: 'transaction',
			operations: this.operations
		}

		const response = await this.ws.send<{ results: BatchResult[] }>(message)

		return (response as { results: BatchResult[] }).results || []
	}
}

export class RtdbClient implements SyncSource {
	private ws: WebSocketManager
	private connected = false
	private presenceFeed: RtdbPresence | null = null
	private syncState: SyncState = { connected: false, pending: false, safeOnDevice: false }
	private syncListeners = new Set<() => void>()
	/** See `setUnsent()` */
	private unsentSince?: number
	private stopGuard?: () => void

	constructor(private options: RtdbClientOptions) {
		const defaultOptions = {
			enableCache: false,
			reconnect: true,
			reconnectDelay: 1000,
			maxReconnectDelay: 30000,
			debug: false,
			presence: false
		}

		const mergedOptions = {
			...defaultOptions,
			...options.options
		}

		this.ws = new WebSocketManager(
			options.dbId,
			options.auth.getToken,
			options.serverUrl,
			mergedOptions,
			options.auth.refreshToken
		)
		// Never unsubscribed: the manager lives and dies with this client
		this.ws.onConnectionChange(() => this.refreshSync())
		this.ws.onWritesChange = () => this.refreshSync()
	}

	async connect(): Promise<void> {
		if (this.connected) return

		// Here, so that no opener can forget it. Outside a browser there is no tab to guard.
		if (typeof window !== 'undefined') this.stopGuard ??= guardUnsaved(getAppBus(), this)

		await this.ws.connect()
		this.connected = true
	}

	async disconnect(): Promise<void> {
		// Also while `connected` is false: during the first connect, and after it has failed, the
		// socket still opens or retries
		this.stopGuard?.()
		this.stopGuard = undefined
		this.presenceFeed?.close()
		this.presenceFeed = null
		await this.ws.disconnect()
		this.connected = false
	}

	/**
	 * The presence roster for this connection.
	 *
	 * Memoised: one socket is one room member, so a second call returns the same
	 * feed and ignores its options. Requires `options.presence` on the client —
	 * the opt-in is a query parameter fixed for the socket's lifetime, so it
	 * cannot be turned on from here.
	 */
	presence(options?: RtdbPresenceOptions): RtdbPresence {
		if (!this.presenceFeed) this.presenceFeed = new RtdbPresence(this.ws, options)
		return this.presenceFeed
	}

	collection<T = unknown>(path: string): CollectionReference<T> {
		// Auto-connect on first operation
		if (!this.connected) {
			this.connect().catch((error) => {
				console.error('Failed to connect to RTDB:', error)
			})
		}

		return new CollectionReference<T>(this.ws, path)
	}

	ref<T = unknown>(path: string): DocumentReference<T> {
		// Auto-connect on first operation
		if (!this.connected) {
			this.connect().catch((error) => {
				console.error('Failed to connect to RTDB:', error)
			})
		}

		return new DocumentReference<T>(this.ws, path)
	}

	batch(): WriteBatch {
		return new WriteBatch(this.ws)
	}

	async createIndex(collectionPath: string, field: string): Promise<void> {
		const message = {
			type: 'createIndex',
			path: normalizePath(collectionPath),
			field
		}

		await this.ws.send(message)
	}

	// Utility methods for diagnostics
	isConnected(): boolean {
		return this.connected && this.ws.isConnected()
	}

	getPendingRequests(): number {
		return this.ws.getPendingRequestCount()
	}

	/**
	 * Socket transitions: `true` once a (re)connect has flushed the queued writes, `false`
	 * on a drop or `disconnect()`. Transitions only. Returns the unsubscribe.
	 */
	onConnectionChange(cb: (connected: boolean) => void): () => void {
		return this.ws.onConnectionChange(cb)
	}

	/** Writes (`transaction` requests) queued or in flight without an answer yet. */
	pendingWrites(): number {
		return this.ws.getPendingWriteCount()
	}

	/**
	 * Whether the writes are saved on the server; the same object until something changes.
	 * `safeOnDevice` is always false: queued writes live in memory only.
	 */
	getSyncState(): SyncState {
		return this.syncState
	}

	/** Listen to changes of `getSyncState()`. Returns the unsubscribe. */
	onSyncChange(cb: () => void): () => void {
		this.syncListeners.add(cb)
		return () => {
			this.syncListeners.delete(cb)
		}
	}

	/**
	 * Report a write the server refused as lost, for a caller that keeps showing the edit: the
	 * sync state must not say it is saved. Stays set, like `SyncState.lost`.
	 */
	markWriteLost(): void {
		this.ws.markWriteLost()
	}

	/**
	 * Report that the caller holds back writes, such as debounced typing: the sync state is pending
	 * until `false`, to be reported only after they are sent, or it looks saved in between.
	 */
	setUnsent(unsent: boolean): void {
		this.unsentSince = unsent ? (this.unsentSince ?? Date.now()) : undefined
		this.refreshSync()
	}

	private refreshSync(): void {
		const { unsentSince } = this
		const sentSince = this.ws.getPendingWriteSince()
		const next = nextSyncState(this.syncState, {
			// Not `this.isConnected()`: its flag is set only after `connect()` resolves, which is
			// after the connection event, and never when a retry succeeds after a failed connect
			connected: this.ws.isConnected(),
			pending: this.pendingWrites() > 0 || unsentSince !== undefined,
			pendingSince:
				unsentSince !== undefined && sentSince !== undefined
					? Math.min(unsentSince, sentSince)
					: (unsentSince ?? sentSince),
			safeOnDevice: false,
			lost: this.ws.hasLostWrites() || undefined,
			closeCode: this.ws.getCloseCode()
		})
		if (next === this.syncState) return
		this.syncState = next
		for (const cb of [...this.syncListeners]) cb()
	}

	getActiveSubscriptions(): number {
		return this.ws.getSubscriptionCount()
	}
}

export function createRtdbClient(options: RtdbClientOptions): RtdbClient {
	return new RtdbClient(options)
}

// vim: ts=4
