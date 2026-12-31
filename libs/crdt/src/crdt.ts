// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Cloudillo CRDT Module
 *
 * This module provides Yjs document management with WebSocket synchronization
 * for collaborative editing in Cloudillo apps.
 *
 * @example
 * ```typescript
 * import { openYDoc } from '@cloudillo/crdt'
 * import { getAppBus } from '@cloudillo/core'
 * import * as Y from 'yjs'
 *
 * const bus = getAppBus()
 * const state = await bus.init('my-app')
 *
 * // Open CRDT document
 * const { yDoc, provider } = await openYDoc(new Y.Doc(), 'idTag:docId')
 * ```
 */

import {
	CLOSE_CONVERTING,
	CLOSE_REPLACED,
	CLOSE_TOO_LARGE,
	CLOSE_UNAUTHORIZED,
	CLOSE_UPDATE_REFUSED,
	getApiUrl,
	getAppBus,
	getCrdtUrl,
	guardUnsaved,
	type SyncSource
} from '@cloudillo/core'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

import {
	classifyClose,
	PENDING_OVERFLOW_REASON,
	WS_MESSAGE_TOO_BIG,
	WS_UNSUPPORTED_DATA
} from './close-policy.js'
import { CrdtPersistence, docEpoch } from './crdt-persistence.js'
import { largeUpdateSocket } from './large-update-socket.js'
import { skipKnownUpdates } from './skip-known-updates.js'
import { SyncTracker } from './sync-tracker.js'

// ============================================
// CRDT DOCUMENT FUNCTIONS
// ============================================

/**
 * What `openYDoc` emits on the provider besides y-websocket's own events; cast the provider to use
 * it. `converting`: the server is converting the document and closed the connection; the provider
 * keeps reconnecting, and edits made before the next `sync` may be lost. `replaced`: another
 * document took this one's place; the shell is told once the cached copy is dropped.
 */
export interface DocEvents {
	on(name: 'converting' | 'replaced', cb: () => void): unknown
	off(name: 'converting' | 'replaced', cb: () => void): unknown
	emit(name: 'converting' | 'replaced', args: []): unknown
	/**
	 * Run the teardown of a replaced document, as a 4410 does: drop the cached copy, then tell the
	 * shell. Silent in a headless migration, whose caller answers itself.
	 */
	markReplaced(reason?: string): Promise<void>
}

/** The `DocEvents` side of a provider from `openYDoc` */
export function docEvents(provider: WebsocketProvider): DocEvents {
	return provider as unknown as DocEvents
}

/** Whether the edits of the document are saved, for a provider from `openYDoc` */
export function docSync(provider: WebsocketProvider): SyncSource {
	return (provider as unknown as { syncSource: SyncSource }).syncSource
}

/**
 * Open a Yjs document with WebSocket synchronization
 *
 * This function connects to the Cloudillo CRDT server and sets up
 * real-time synchronization for the document.
 *
 * @param yDoc - The Yjs document to synchronize
 * @param docId - Document ID in format "targetTag:resourceId"
 * @returns The document and WebSocket provider
 *
 * @example
 * ```typescript
 * const yDoc = new Y.Doc()
 * const { provider } = await openYDoc(yDoc, 'alice:my-document')
 *
 * // Access shared types
 * const yText = yDoc.getText('content')
 * ```
 */
export async function openYDoc(
	yDoc: Y.Doc,
	docId: string
): Promise<{
	yDoc: Y.Doc
	provider: WebsocketProvider
	persistence: CrdtPersistence
	offlineCached: boolean
}> {
	const bus = getAppBus()
	const token = bus.accessToken
	const accessLevel = bus.access

	const [targetTag, resId] = docId.split(':')
	if (!targetTag || !resId) {
		throw new Error('Invalid docId format. Expected "targetTag:resourceId"')
	}

	// Normalized CRDT document ID (without embed suffixes)
	const crdtDocId = `${targetTag}:${resId}`

	// Request a reusable clientId from the shell to prevent unbounded
	// state vector growth. Falls back to the random clientId if unavailable.
	const clientId = await bus.requestClientId(crdtDocId)

	// Comment users get 'read' CRDT access — they can view content but not edit it.
	// Commenting is handled separately via RTDB, not via the CRDT document.
	const mode = accessLevel === 'comment' ? 'read' : accessLevel || (token ? 'write' : 'read')

	// Load cached state BEFORE setting clientId. This pre-populates the
	// Y.Doc store with previous operations so that Yjs sees the correct
	// clock for the reused clientId and won't trigger conflict detection.
	const persistence = new CrdtPersistence(bus, crdtDocId, yDoc, mode === 'write')
	const hadCache = await persistence.loadCached()

	// Set the reused clientId. With a fresh clientId pool (no legacy history)
	// and cached state pre-populating the store, Yjs won't detect a conflict.
	if (clientId != null) {
		yDoc.clientID = clientId
		console.log(
			'[CRDT] Set reused clientId:',
			clientId,
			'for doc:',
			docId,
			hadCache ? '(from cache)' : '(new)'
		)
	} else {
		console.log('[CRDT] openYDoc clientId:', yDoc.clientID, 'for doc:', docId, '(random)')
	}

	// Build WebSocket params: token is optional (guest/read-only access)
	// access= kept for pre-rename servers; drop once all nodes run the new backend
	const params: Record<string, string> = {
		mode,
		access: mode,
		// Which document our copy comes from: the server refuses one from before a replacement.
		// A getter, as y-websocket serialises `params` on every connect. Updates that wait for
		// missing ones are content too: a sync would send them.
		get epoch() {
			const { clients, pendingStructs, pendingDs } = yDoc.store
			return clients.size === 0 && !pendingStructs && !pendingDs ? 'new' : docEpoch(yDoc)
		}
	}
	if (token) params.token = token

	// Detect offline-with-cache: no token but we have locally cached data. Not for a headless
	// migration, which must start from what the server has.
	const offlineCached = !token && hadCache && bus.embedMode !== 'migrate'

	// Stop reconnecting on an auth/resource error and tell the shell and React hooks.
	// Only called after `wsProvider` is assigned (close events, async POST failures).
	// `stopped` dedupes a WS 4401 and a POST 401 sharing one failed refresh.
	let stopped = false
	function stopWith(code: number, reason: string, event?: CloseEvent) {
		if (stopped) return
		stopped = true
		console.log('[CRDT] Auth/resource error, stopping reconnection:', code, reason)
		wsProvider.shouldConnect = false
		wsProvider.disconnect()
		// Notify shell about the error (send raw code + reason, shell handles i18n)
		bus.notifyError(code, reason)
		// Emit connection-close event for React hooks to observe
		const closeEvent = event ?? new CloseEvent('close', { code, reason, wasClean: false })
		wsProvider.emit('connection-close', [closeEvent, wsProvider])
	}

	// The document was replaced: our copy must reach neither the server nor the cache again. The
	// shell remounts the frame, so it is told only once the cached copy is gone.
	let gone = false
	async function replaced(reason?: string, { quiet = false } = {}) {
		stopped = true
		wsProvider.shouldConnect = false
		wsProvider.disconnect()
		if (gone) return
		gone = true
		// These edits can no longer be saved, and the shell tells of the loss
		stopGuard()
		console.log('[CRDT] Document replaced, dropping the local copy')
		docEvents(wsProvider).emit('replaced', [])
		await persistence.discard()
		if (quiet) return
		reason ||= 'document replaced'
		bus.notifyError(CLOSE_REPLACED, reason)
		// Last: a hook answers a headless migration on this event, without the `replaced` flag
		const event = new CloseEvent('close', { code: CLOSE_REPLACED, reason, wasClean: true })
		wsProvider.emit('connection-close', [event, wsProvider])
	}

	let refreshing: Promise<boolean> | null = null
	/** Fetch a fresh token from the shell into `params`; resolves false if none came. Concurrent
	 * callers share one refresh, each continuing on its own. */
	function refreshToken(): Promise<boolean> {
		refreshing ??= (async () => {
			try {
				const newToken = await bus.refreshToken()
				if (newToken) params.token = newToken
				return !!newToken
			} catch (err) {
				console.error('[CRDT] Token refresh threw unexpectedly:', err)
				return false
			} finally {
				refreshing = null
			}
		})()
		return refreshing
	}

	const wsProvider = new WebsocketProvider(getCrdtUrl(targetTag), resId, yDoc, {
		params,
		WebSocketPolyfill: largeUpdateSocket({
			postUrl: `${getApiUrl(targetTag)}/files/${resId}/crdt-update`,
			params,
			onReject: (c, r) => stopWith(c, r),
			onRefresh: refreshToken,
			// Lives here, not in the socket: y-websocket makes a new socket per reconnect
			failures: { n: 0 },
			onPost: (inFlight) => tracker.onPost(inFlight)
		}),
		// Tabs would sync through a BroadcastChannel, which knows no epochs: one still holding a
		// replaced document would merge it into the new one. For every app, not only converted
		// ones: a restore gives any document a new epoch too
		disableBc: true
	})
	// Persistent 'sync' listener: any (re-)sync transitions us back to online. Before the
	// tracker's own listener, which has the marks removed once all edits are confirmed.
	wsProvider.on('sync', (isSynced: boolean) => {
		if (isSynced) persistence.markSynced()
	})
	const tracker = new SyncTracker(wsProvider, {
		canWrite: mode === 'write',
		// The server opens a connection without a token read-only, whatever `mode` asks for. With
		// one it refuses a writer who may not write (4403).
		storesEdits: () => !!params.token,
		persistence
	})
	persistence.tracker = tracker
	skipKnownUpdates(wsProvider, tracker)
	// Here and not in a view, so that no view can be without it
	const stopGuard = guardUnsaved(bus, tracker)
	// The provider emits nothing when it is destroyed
	const destroyProvider = wsProvider.destroy.bind(wsProvider)
	wsProvider.destroy = () => {
		destroyProvider()
		stopGuard()
	}
	Object.assign(wsProvider, {
		syncSource: tracker,
		markReplaced: (reason?: string) => replaced(reason, { quiet: bus.embedMode === 'migrate' })
	})

	// Intercept WebSocket close to handle auth errors and prevent infinite reconnection
	let quick1009 = false
	const setupCloseHandler = () => {
		const ws = wsProvider.ws
		if (ws) {
			const originalOnclose = ws.onclose
			const connectedAt = Date.now()
			ws.onclose = (event: CloseEvent) => {
				// 4401 = Unauthorized: request a fresh token from the shell and retry
				if (event.code === CLOSE_UNAUTHORIZED) {
					quick1009 = false
					// Pause reconnection while we fetch a new token
					wsProvider.shouldConnect = false
					// Run y-websocket's own close so it clears `provider.ws`; otherwise connect()
					// below is a no-op until the watchdog. `null` makes it a local close: the
					// hook ignores the null `connection-close`, and its reconnect timer no-ops
					// while shouldConnect is false.
					originalOnclose?.call(ws, null as unknown as CloseEvent)
					console.log('[CRDT] Token rejected (4401), requesting fresh token from shell')
					refreshToken().then((ok) => {
						if (ok) {
							console.log('[CRDT] Got fresh token, reconnecting')
							wsProvider.shouldConnect = true
							wsProvider.connect()
						} else {
							stopWith(CLOSE_UNAUTHORIZED, event.reason || '', event)
						}
					})
					return
				}
				if (event.code === CLOSE_REPLACED) {
					void replaced(event.reason)
					return
				}
				// y-websocket reconnects below, until the conversion is over
				if (event.code === CLOSE_CONVERTING) docEvents(wsProvider).emit('converting', [])
				// 1009 + this reason: the server's pending queue overflowed, fatal for the update
				if (event.code === WS_MESSAGE_TOO_BIG && event.reason === PENDING_OVERFLOW_REASON) {
					quick1009 = false
					stopWith(CLOSE_UPDATE_REFUSED, event.reason)
					return
				}
				// 1009: an update over the server's frame cap. Updates over WS_UPDATE_MAX go to the
				// POST side channel; only writers without a token (anonymous share links) still
				// send them over the socket. Such an update is resent on reconnect and 1009s at
				// once, so two consecutive quick 1009s become 4413; any other close resets the
				// streak. Timing heuristic: a flaky proxy 1009ing twice within QUICK_1009_MS of
				// connect is misread as "too large".
				const c = classifyClose(event.code, Date.now() - connectedAt, quick1009)
				quick1009 = c.quick
				const code = c.tooLarge ? CLOSE_TOO_LARGE : event.code
				// 1003: the server refused the update (malformed or failed to apply). The
				// resync would resend it, so stop instead of reconnecting.
				if (code === WS_UNSUPPORTED_DATA) {
					stopWith(CLOSE_UPDATE_REFUSED, event.reason || 'update refused')
					return
				}
				// 4403/4404 from the server (4401 is handled above); 4413 from the 1009 streak above
				if (code >= 4400 && code < 4500) {
					stopWith(code, event.reason || '', code === event.code ? event : undefined)
					// Don't call original - prevent reconnection attempt
					return
				}
				// For other errors, let y-websocket handle normally
				if (originalOnclose) {
					originalOnclose.call(ws, event)
				}
			}
		}
	}

	// Setup handler when WebSocket connects (and on each reconnection).
	// Extracted as a named function so callers can de-register via
	// wsProvider.off('status', onStatusChange) without tearing down the
	// whole provider (e.g., when swapping persistence under a stable
	// provider).
	const onStatusChange = ({ status }: { status: string }) => {
		if (status === 'connected') {
			stopped = false
			setupCloseHandler()
		} else if (status === 'disconnected') {
			// Updates produced while reconnecting count as offline ones
			persistence.markDisconnected()
			if (!refreshing) {
				// Refresh token from bus before y-websocket schedules reconnection.
				// Token renewal via shell push updates bus.accessToken, but the
				// params object captured at openYDoc() time still holds the old value.
				// Safe because y-websocket re-serialises the params dictionary
				// into the WS URL on each connect() (see WebsocketProvider's
				// `setupWS` in y-websocket): mutating the captured object before
				// the next reconnect picks up the fresh token.
				const currentToken = bus.accessToken
				if (currentToken) {
					params.token = currentToken
				} else {
					delete params.token
				}
			}
		}
	}
	wsProvider.on('status', onStatusChange)

	if (offlineCached) {
		// Offline with cache: start persisting immediately so local edits are saved.
		persistence.startPersisting()
	} else {
		// Normal online flow: start persisting after initial sync. markSynced()
		// has already fired via the persistent listener by this point, so
		// startPersisting() sees wsSynced=true.
		wsProvider.once('sync', () => {
			persistence.startPersisting()
		})
	}

	return {
		yDoc,
		provider: wsProvider,
		persistence,
		offlineCached
	}
}

/**
 * Resolve once the server holds everything `yDoc` contains now; reject after `timeoutMs`. Reads
 * the document back over a second connection, so it also covers an update sent as an HTTP POST
 * (see `largeUpdateSocket`) and one the server dropped without a word (a read-only token).
 */
export async function waitStoredOnServer(
	provider: WebsocketProvider,
	yDoc: Y.Doc,
	timeoutMs = 30_000
): Promise<void> {
	const wanted = Y.encodeStateAsUpdate(yDoc)
	const stored = new Y.Doc()
	const reader = new WebsocketProvider(provider.serverUrl, provider.roomname, stored, {
		params: { ...provider.params, mode: 'read', access: 'read' },
		// Without this it would sync with `provider` in this browser, not with the server
		disableBc: true
	})
	// Not another person in the document
	reader.awareness.setLocalState(null)
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		await new Promise<void>((resolve, reject) => {
			const check = () => {
				if (Y.snapshotContainsUpdate(Y.snapshot(stored), wanted)) resolve()
			}
			timer = setTimeout(
				() => reject(new Error('The server did not store the document in time')),
				timeoutMs
			)
			reader.on('sync', check)
			stored.on('update', check)
		})
	} finally {
		clearTimeout(timer)
		reader.destroy()
		stored.destroy()
	}
}

// vim: ts=4
