// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { buildRtdbUrl } from '@cloudillo/core'
import * as T from '@symbion/runtype'

import { AuthError, ConnectionError, RtdbError, TimeoutError } from './errors.js'
import {
	type AggregateOptions,
	type ChangeEvent,
	type ClientMessage,
	type PresenceEvent,
	type QueryFilter,
	type RtdbClientOptions,
	type ServerMessage,
	type SubscriptionScope,
	tServerMessage,
	type WireFrame
} from './types.js'

// Token refreshes attempted for one unhealthy connection streak before the subscriptions are
// failed with an AuthError. Two covers the realistic cases (a token that expired mid-session,
// a racing renewal) without letting a permanently-rejected resource drive an unbounded loop.
const MAX_TOKEN_REFRESH_ATTEMPTS = 2

// Refreshes that threw or yielded nothing, for the same streak. A separate budget because
// such a refresh proves nothing about access: spending the definitive one on it would let two
// 5xx/offline blips at the token endpoint permanently fail every subscription on a resource
// the user can read fine. Also the backstop that keeps termination guaranteed — without it a
// token endpoint that never answers would reconnect forever.
const MAX_TOKEN_REFRESH_FAILURES = 5

// How long a connection must stay up to count as healthy and replenish the retry budgets.
// Longer than the accept-then-close-4401 sequence a rejected resource produces, shorter than
// the 30s ping interval so an idle-but-working connection still counts as healthy.
export const CONNECTION_HEALTHY_MS = 10_000

/**
 * The client options with the defaults already applied.
 *
 * `presence` stays optional rather than joining the `Required<>` half: it is a
 * pure opt-in whose absence means "off", and requiring it would force every
 * caller constructing a manager directly to name a flag it does not use.
 */
type ManagerOptions = Required<
	Omit<Exclude<RtdbClientOptions['options'], undefined>, 'presence' | 'maxQueuedWriteAgeMs'>
> & { presence?: boolean; maxQueuedWriteAgeMs?: number }

/** Frames `send` will hold while offline; past this it rejects instead of queueing. */
const MAX_QUEUED_FRAMES = 1000

/** Back-to-back resyncs (an `unknown` action on every replay) before a subscription gives up */
export const MAX_RESYNCS = 5
/** Resyncs further apart than this start the {@link MAX_RESYNCS} budget over */
const RESYNC_WINDOW_MS = 5 * 60_000

interface PendingRequest {
	resolve: (value: unknown) => void
	reject: (reason: Error) => void
	/** The frame's `type`; `getPendingWriteCount` counts the `transaction` ones. */
	type: string
	/** ms; when `send` was called */
	at: number
	/** The 30s timer. Unset while a `transaction` frame waits in `messageQueue`: writes
	 *  time from the wire, so a queued write survives an outage of any length. */
	timeout?: ReturnType<typeof setTimeout>
	/** When a `transaction` frame was queued; `flushMessageQueue` expires old ones. */
	queuedAt?: number
}

interface Subscription {
	callback: (event: ChangeEvent) => void
	onError: (error: Error) => void
}

interface SubscriptionDetails {
	path: string
	filter: QueryFilter | undefined
	aggregate?: AggregateOptions
	/** Field projection. Must be replayed on reconnect, or the subscription
	 *  silently upgrades itself back to whole documents. */
	select?: string[]
	/** How much of `path` this subscription covers. Must be replayed on reconnect
	 *  for the same reason `select` must: the server reads an absent scope as the
	 *  whole subtree, so a dropped connection silently widens the subscription —
	 *  and turns a document subscription back into a collection scan, whose replay
	 *  is empty, so the document reads as deleted for the life of the process. */
	scope?: SubscriptionScope
	/**
	 * Id the server currently knows this subscription by. Reassigned on every
	 * reconnect, so the unsubscribe path must read it from here: a captured value
	 * cancels an id the server has already forgotten and leaves the live one
	 * streaming.
	 */
	serverId?: string
	/**
	 * The initial subscribe has not resolved yet; its frame is on the wire or in
	 * `messageQueue`, which `onopen` flushes, so `reestablishSubscriptions` must not
	 * send a second one — two server-side subscriptions for one logical one.
	 */
	pending?: boolean
	/** Resyncs within {@link RESYNC_WINDOW_MS} of each other; bounded by {@link MAX_RESYNCS} */
	resyncs?: number
	lastResyncAt?: number
	/** Backoff before a resync's re-subscribe; cleared when the client is torn down */
	resyncTimer?: ReturnType<typeof setTimeout>
	callback: (event: ChangeEvent) => void
	onError: (error: Error) => void
}

export class WebSocketManager {
	private ws: WebSocket | null = null
	private connected = false
	private connecting = false
	private connectPromise: Promise<void> | null = null
	/** Rejects the connect whose socket is still opening; does nothing once it has settled */
	private abortConnect?: () => void
	private connectionId = 0
	private errorNotified = false
	private reconnectAttempts = 0
	private pendingRequests = new Map<string, PendingRequest>()
	private subscriptions = new Map<string, Subscription>()
	private subscriptionDetails = new Map<string, SubscriptionDetails>() // Store subscription info for reconnection
	private pendingSubscriptionEvents = new Map<string, ChangeEvent[]>() // Buffer events that arrive before subscription is registered
	/** Server ids being unsubscribed: their in-flight events must not be buffered forever */
	private retiredSubscriptionIds = new Set<string>()
	private messageQueue: WireFrame[] = []
	private requestId = 0
	private pingInterval: ReturnType<typeof setInterval> | null = null
	private reconnectTimeout: ReturnType<typeof setTimeout> | null = null
	private debug: boolean

	// Set by `disconnect()` and `stopReconnection()`: the caller is done with this client and
	// nothing already in flight may revive it. Also set by a terminal auth close (4400–4499
	// not retried), so a later `send()` rejects instead of queueing for a socket that never
	// comes; an explicit `connect()` clears it. Distinct from `options.reconnect === false`,
	// which only means "never auto-reconnect on a dropped socket" — such a client may still
	// legitimately be reconnected by the 4401 refresh path.
	private stopped = false
	/** The code of the terminal close that stopped this client; see `getCloseCode()` */
	private closeCode?: number
	// Set by the first `connect()`: before it, a send queues for the socket that is coming
	private started = false

	// Bounds the 4401 recovery path so a genuinely unauthorized resource can't spin through
	// refresh → reconnect → 4401 → refresh forever. Counting attempts is what makes the bound
	// real: tracking an in-flight refresh instead would not, since it settles from `onopen` —
	// and an upgrade the server accepts and *then* closes 4401 would clear the flag and loop
	// with no delay and no cap.
	//
	// Counted on the *success* path only: a refresh that produced a token and was answered
	// with another 4401 is the server saying no, and only that may spend this budget.
	// Inconclusive refreshes go to `tokenRefreshFailures`. Reset only from a connection that
	// proved healthy (see `healthyTimer`).
	private tokenRefreshAttempts = 0

	// Consecutive refreshes that threw or yielded nothing. See MAX_TOKEN_REFRESH_FAILURES;
	// reset alongside `tokenRefreshAttempts`.
	private tokenRefreshFailures = 0

	// Fires CONNECTION_HEALTHY_MS after `onopen` and is the only thing that replenishes the
	// *token-refresh* budgets. "A frame arrived" is not enough: a server that greets the socket
	// then closes it 4401 sends a frame on every attempt (a pong will do), handing the budget
	// straight back and making the cap unreachable — "the connection stayed up" cannot be faked
	// that way. Cleared on every teardown, so a socket dying inside the window replenishes
	// nothing. The plain reconnect backoff is not gated this way; see `onopen`.
	private healthyTimer: ReturnType<typeof setTimeout> | null = null

	// The last state handed to `publishPresence`, kept so `onopen` can re-publish it: the
	// server drops a connection's roster entry when its socket dies, and the `?presence=true`
	// flag only buys back the *room*, not what we had said in it.
	private localPresence: Record<string, unknown> | null = null

	// This connection's own id, learned from the `sync` event. Undefined until then and
	// cleared on disconnect, since the next socket gets a different one — a stale value
	// would mark a stranger's entry as "you".
	private connId: string | undefined

	// The server answered a presence frame with `error 400 Unknown command`, i.e. it
	// predates the presence channel. Later presence calls become no-ops: without this every
	// keystroke costs a rejected request. Deliberately narrow — any other rejection is
	// transient and must stay retryable, see `sendPresence`.
	private presenceUnsupported = false

	private presenceHandlers = new Set<(event: PresenceEvent) => void>()

	private connectionListeners = new Set<(connected: boolean) => void>()
	// The last value handed to `connectionListeners`, so they only ever see transitions.
	private lastEmittedConnected = false

	/**
	 * Called after every change to the pending requests, so possibly with no change to
	 * `getPendingWriteCount()` or `hasLostWrites()`.
	 */
	onWritesChange?: () => void

	// See `hasLostWrites`; never cleared
	private writesLost = false

	constructor(
		private dbId: string,
		private getToken: () => string | undefined | Promise<string | undefined>,
		private serverUrl: string,
		private options: ManagerOptions,
		private refreshToken?: () => Promise<string | undefined>
	) {
		this.debug = options.debug
	}

	/** Arm the healthy-connection timer, replacing any previous one. */
	private startHealthyTimer(): void {
		this.stopHealthyTimer()
		this.healthyTimer = setTimeout(() => {
			this.healthyTimer = null
			this.log('Connection healthy, token refresh budget replenished')
			this.tokenRefreshAttempts = 0
			this.tokenRefreshFailures = 0
		}, CONNECTION_HEALTHY_MS)
	}

	private stopHealthyTimer(): void {
		if (this.healthyTimer) {
			clearTimeout(this.healthyTimer)
			this.healthyTimer = null
		}
	}

	private cleanupWebSocket(): void {
		this.stopHealthyTimer()
		if (this.ws) {
			this.ws.onopen = null
			this.ws.onclose = null
			this.ws.onerror = null
			this.ws.onmessage = null
			if (
				this.ws.readyState === WebSocket.OPEN ||
				this.ws.readyState === WebSocket.CONNECTING
			) {
				this.ws.close()
			}
			this.ws = null
		}
	}

	async connect(): Promise<void> {
		if (this.connected) return
		if (this.connecting && this.connectPromise) return this.connectPromise

		this.stopped = false
		this.closeCode = undefined
		this.started = true

		// Cancel any pending reconnect
		if (this.reconnectTimeout) {
			clearTimeout(this.reconnectTimeout)
			this.reconnectTimeout = null
		}

		this.connecting = true
		const promise = this._doConnect()
		this.connectPromise = promise
		try {
			await promise
		} finally {
			// Not after a `disconnect()`: a newer connect may be running
			if (this.connectPromise === promise) {
				this.connecting = false
				this.connectPromise = null
			}
		}
	}

	private async _doConnect(): Promise<void> {
		const generation = this.connectionId
		try {
			const token = await this.getToken()
			// `disconnect()` came first: do not open a socket nobody owns
			if (generation !== this.connectionId) {
				return Promise.reject(new ConnectionError('Disconnected'))
			}

			return new Promise((resolve, reject) => {
				const wsUrl = buildRtdbUrl(this.serverUrl, this.dbId, token, {
					presence: this.options.presence
				})

				// Clean up any previous WebSocket before creating a new one
				this.cleanupWebSocket()

				// Capture connection ID to detect stale handlers
				const connId = ++this.connectionId

				try {
					this.ws = new WebSocket(wsUrl)
				} catch (error) {
					reject(new ConnectionError('Failed to create WebSocket', { cause: error }))
					return
				}

				// Set up connection timeout before registering event handlers
				const timeout = setTimeout(() => {
					if (!this.connected) {
						reject(new TimeoutError('Connection timeout'))
						this.ws?.close()
					}
				}, 10000)
				this.abortConnect = () => {
					clearTimeout(timeout)
					reject(new ConnectionError('Disconnected'))
				}

				this.ws.onopen = () => {
					if (connId !== this.connectionId) return // Stale handler
					clearTimeout(timeout)
					this.log('Connected to server')
					this.connected = true
					this.errorNotified = false
					// An accepted upgrade proves the *transport* works, so the backoff
					// resets here — otherwise a link that drops faster than the health
					// window (captive portal, idle-cutting proxy, mobile handoff)
					// ratchets to maxReconnectDelay and stays there even though every
					// reconnect succeeds.
					this.reconnectAttempts = 0
					// The token-refresh budget is NOT cleared here: an accepted upgrade
					// is not yet an accepted *authorization* (the server may close it
					// 4401 right after). Cleared only if this socket is still up
					// CONNECTION_HEALTHY_MS from now.
					this.startHealthyTimer()
					this.startPingInterval()
					this.flushMessageQueue()
					this.reestablishSubscriptions() // Re-establish subscriptions after reconnect
					// Deliberately NOT a re-subscribe: presence is enabled by the URL,
					// so the server has already put us back in the room and will push a
					// fresh `sync`. Only what we had published needs saying again.
					this.republishPresence()
					// After the flush: RTDB has no separate "synced" event, so a listener
					// reads reconnect-plus-flush as synced.
					this.emitConnection(true)
					resolve()
				}

				this.ws.onmessage = (event) => {
					if (connId !== this.connectionId) return // Stale handler
					this.handleMessage(event.data)
				}

				this.ws.onerror = (event) => {
					if (connId !== this.connectionId) return // Stale handler
					clearTimeout(timeout)
					const error = new ConnectionError('WebSocket error', { cause: event })
					this.handleError(error)
					reject(error)
				}

				this.ws.onclose = (event: CloseEvent) => {
					if (connId !== this.connectionId) return // Stale handler
					clearTimeout(timeout)
					this.handleDisconnect(event.code, event.reason)
				}
			})
		} catch (error) {
			this.handleError(error as Error)
			throw error
		}
	}

	async disconnect(): Promise<void> {
		this.stopped = true
		this.connecting = false
		this.connectPromise = null
		// Invalidate in-flight async work (the 4401 refresh IIFE, stale socket handlers) so a
		// late resolution cannot reopen a socket nobody owns.
		this.connectionId++
		if (this.reconnectTimeout) {
			clearTimeout(this.reconnectTimeout)
			this.reconnectTimeout = null
		}
		this.clearResyncTimers()
		this.cleanupWebSocket()
		// The socket's handlers are gone, so nothing else would settle it
		this.abortConnect?.()
		this.connected = false
		this.connId = undefined
		this.stopPingInterval()
		// Everything, queued frames included: nothing will reopen the socket to send them.
		this.clearPendingRequests()
		this.emitConnection(false)
	}

	async send<T>(message: ClientMessage): Promise<T> {
		const id = String(++this.requestId)
		const { type, ...data } = message
		const messageWithId: WireFrame = { id, type, data }

		return new Promise((resolve, reject) => {
			const ws = this.ws
			const open = this.connected && ws !== null && ws.readyState === WebSocket.OPEN

			// A queued frame waits for an `onopen`. On a stopped client — or one that is
			// not connecting and will not reconnect on its own — none is coming, and the
			// caller would wait forever. Before the first `connect()` it still queues.
			if (
				!open &&
				(this.stopped ||
					(this.started &&
						!this.connecting &&
						!this.options.reconnect &&
						!this.connected))
			) {
				this.noteLost(message.type)
				reject(new ConnectionError('Not connected'))
				this.emitPendingWrites()
				return
			}

			this.pendingRequests.set(id, {
				resolve: resolve as (value: unknown) => void,
				reject,
				type: message.type,
				at: Date.now()
			})
			// Writes time from the wire (`armTimeout` on send or flush), the rest from the call
			if (message.type !== 'transaction') this.armTimeout(id)

			if (open) {
				try {
					ws.send(JSON.stringify(messageWithId))
					this.armTimeout(id)
					this.log('Sent:', messageWithId)
				} catch (error) {
					clearTimeout(this.pendingRequests.get(id)?.timeout)
					this.pendingRequests.delete(id)
					this.noteLost(message.type)
					reject(new ConnectionError('Failed to send message', { cause: error }))
				}
			} else {
				// Every non-OPEN state queues, CLOSING included: `connected` is still true
				// until `onclose`, and rejecting there lost writes typed in that window.
				// `onopen` flushes the queue; a drop that will reconnect keeps it.
				if (this.messageQueue.length >= MAX_QUEUED_FRAMES) {
					clearTimeout(this.pendingRequests.get(id)?.timeout)
					this.pendingRequests.delete(id)
					this.noteLost(message.type)
					reject(new ConnectionError('Write queue full'))
					this.emitPendingWrites()
					return
				}
				const pending = this.pendingRequests.get(id)
				if (pending && message.type === 'transaction') pending.queuedAt = Date.now()
				this.messageQueue.push(messageWithId)
				this.log('Queued:', messageWithId)
			}
			this.emitPendingWrites()
		})
	}

	/** Start request `id`'s 30s timer, unless it has one or has already settled. */
	private armTimeout(id: string): void {
		const pending = this.pendingRequests.get(id)
		if (!pending || pending.timeout) return
		pending.timeout = setTimeout(() => {
			if (this.pendingRequests.get(id) === pending) {
				this.pendingRequests.delete(id)
				this.noteLost(pending.type)
				pending.reject(new TimeoutError(`Request ${id} timeout after 30s`))
				this.emitPendingWrites()
			}
		}, 30000)
	}

	subscribe(
		path: string,
		filter: QueryFilter | undefined,
		callback: (event: ChangeEvent) => void,
		onError: (error: Error) => void,
		aggregate?: AggregateOptions,
		select?: string[],
		scope?: SubscriptionScope
	): () => void {
		// Generate a local ID for tracking this subscription
		const localId = `local_sub_${++this.requestId}`
		let cancelled = false

		// Store subscription details for reconnection
		const details: SubscriptionDetails = {
			path,
			filter,
			aggregate,
			select,
			scope,
			callback,
			onError
		}
		this.subscriptionDetails.set(localId, details)

		// See `pending` above: keeps `reestablishSubscriptions` from duplicating this
		// subscribe while its frame is still queued or unanswered.
		details.pending = true

		// Send subscription message and wait for subscribeResult
		this.send({
			type: 'subscribe',
			path,
			filter,
			...(aggregate && { aggregate }),
			...(select?.length && { select }),
			...(scope && { scope })
		})
			.then((result: unknown) => {
				const subId = (result as { subscriptionId: string }).subscriptionId
				details.pending = false

				// If unsubscribe was called before the server responded,
				// immediately tell the server to unsubscribe
				if (cancelled) {
					this.retire(subId)
					return
				}

				details.serverId = subId
				this.subscriptions.set(subId, { callback, onError })
				this.replayBuffered(subId, { callback, onError })
			})
			.catch((error) => {
				details.pending = false
				if (cancelled) return
				// A transport failure is not a rejection of this subscription: the socket
				// died before the server answered. Keep the record so the next `onopen`
				// replays it — deleting it here leaves the consumer silently
				// unsubscribed until it remounts. If the socket never comes back,
				// `handleError` is what notifies the consumer.
				if (error instanceof ConnectionError || error instanceof TimeoutError) {
					this.log('Subscribe interrupted by disconnect; will re-establish:', path)
					return
				}
				console.error('[RTDB] Subscribe failed:', error)
				this.subscriptionDetails.delete(localId) // Clean up on error
				onError(error)
			})

		// Return unsubscribe function
		return () => {
			cancelled = true
			// Off the record, not a variable captured here: a reconnect re-subscribes
			// under a new id and only the record is updated.
			const record = this.subscriptionDetails.get(localId)
			const serverId = record?.serverId
			clearTimeout(record?.resyncTimer)
			this.subscriptionDetails.delete(localId) // Remove from re-subscription list
			if (serverId) this.retire(serverId)
			// Without a server id yet, the .then() handler will send unsubscribe
		}
	}

	/** This connection's own id, once the server's `sync` has named it. */
	getConnId(): string | undefined {
		return this.connId
	}

	/** Listen to raw presence events. `RtdbPresence` is the intended consumer. */
	onPresenceChange(handler: (event: PresenceEvent) => void): () => void {
		this.presenceHandlers.add(handler)
		return () => {
			this.presenceHandlers.delete(handler)
		}
	}

	/**
	 * Listen to connection transitions: `true` from `onopen` once the queue is flushed,
	 * `false` on the first drop or `disconnect()` after that. Never repeats a value.
	 */
	onConnectionChange(cb: (connected: boolean) => void): () => void {
		this.connectionListeners.add(cb)
		return () => {
			this.connectionListeners.delete(cb)
		}
	}

	private emitConnection(connected: boolean): void {
		if (connected === this.lastEmittedConnected) return
		this.lastEmittedConnected = connected
		for (const cb of this.connectionListeners) {
			try {
				cb(connected)
			} catch (error) {
				console.error('[RTDB] Error in connection listener:', error)
			}
		}
	}

	/** Call after every change to `pendingRequests`, once `messageQueue` is consistent too. */
	private emitPendingWrites(): void {
		try {
			this.onWritesChange?.()
		} catch (error) {
			console.error('[RTDB] Error in pending writes listener:', error)
		}
	}

	/** A request of this type got no answer from the server. Call before `emitPendingWrites`. */
	private noteLost(type: string): void {
		if (type === 'transaction') this.writesLost = true
	}

	/**
	 * Publish this connection's presence state, or clear it with `null`.
	 *
	 * Records the state either way, so a reconnect can say it again. While
	 * disconnected it is recorded and NOT queued: `flushMessageQueue` only drops
	 * frames whose promise has already settled, and a presence promise is still
	 * live, so a queued frame would reach the wire alongside the `onopen`
	 * re-publish and publish the same state twice.
	 *
	 * @returns the server's answer, or null when nothing was sent
	 */
	async publishPresence(
		state: Record<string, unknown> | null
	): Promise<{ throttled?: boolean } | null> {
		if (!this.options.presence || this.presenceUnsupported) return null
		this.localPresence = state
		if (!this.connected || !this.ws || this.ws.readyState !== WebSocket.OPEN) return null
		return this.sendPresence(state)
	}

	private async sendPresence(
		state: Record<string, unknown> | null
	): Promise<{ throttled?: boolean } | null> {
		try {
			const result = await this.send<{ throttled?: boolean }>({ type: 'presence', state })
			return { throttled: result?.throttled === true }
		} catch (error) {
			// The socket died before the server answered. Nothing to report and nothing
			// to retry: the next `onopen` re-publishes whatever is recorded.
			if (error instanceof ConnectionError || error instanceof TimeoutError) {
				this.log('Presence publish interrupted by disconnect; will re-publish')
				return null
			}
			// Only an old server that does not know the command is a permanent answer.
			// Any other rejection (a rate limit, an auth blip, an internal error) is
			// transient: latching on those froze the roster for the rest of the session.
			const unknownCommand =
				error instanceof RtdbError && error.code === 'E-RTDB-UNKNOWNCOMMAND'
			if (unknownCommand) {
				this.presenceUnsupported = true
				console.warn('[RTDB] Presence not supported by this server, disabling:', error)
				return null
			}
			console.warn('[RTDB] Presence publish rejected:', error)
			return null
		}
	}

	private republishPresence(): void {
		if (!this.options.presence || this.presenceUnsupported) return
		if (this.localPresence === null) return
		void this.sendPresence(this.localPresence).then((result) => {
			// A fresh connection gets a fresh token bucket, so this should be
			// unreachable; log rather than build a retry path nothing exercises.
			if (result?.throttled) this.log('Presence re-publish throttled after reconnect')
		})
	}

	private handleMessage(rawData: string): void {
		// Deliberately does NOT touch the retry budgets — a frame is trivially cheap for a
		// server about to close 4401. `startHealthyTimer` owns replenishment.
		try {
			const data = JSON.parse(rawData)
			this.log('Received:', data)

			// `drop`: a newer server's extra fields must not fail the whole frame.
			const result = T.decode(tServerMessage, data, { unknownFields: 'drop' })

			if (T.isErr(result)) {
				console.error('[RTDB] Invalid message format:', result.err)
				console.error('[RTDB] Failed message:', data)
				console.error('[RTDB] Raw data:', rawData)
				this.log('Invalid message format:', result.err)
				// A response we cannot read still settles its request, rather than leaving
				// the caller to a 30s timeout. Pushes match no pending id and are dropped.
				const id: unknown = data?.id
				const pending = typeof id === 'string' ? this.pendingRequests.get(id) : undefined
				if (pending) {
					clearTimeout(pending.timeout)
					this.pendingRequests.delete(id as string)
					// The server may still have created the subscription: cancel it if its
					// id is readable, or it streams into the buffer for the connection's life.
					const loose: unknown = data?.data?.subscriptionId
					if (pending.type === 'subscribe' && typeof loose === 'string')
						this.retire(loose)
					pending.reject(
						new RtdbError('Undecodable response frame', 'RTDB-PARSE-FRAME', result.err)
					)
					this.emitPendingWrites()
				}
				return
			}

			const message: ServerMessage = result.ok

			// Pushes carry a fresh random id that matches no pending request.
			const pending = this.pendingRequests.get(message.id)
			if (pending) {
				clearTimeout(pending.timeout)
				this.pendingRequests.delete(message.id)

				if (message.type === 'error') {
					const { code, message: text, details } = message.data
					pending.reject(new RtdbError(text, code, details))
				} else {
					pending.resolve(message.data)
				}
				this.emitPendingWrites()
			}

			// Handle subscription changes
			if (message.type === 'change') {
				const { subscriptionId, event } = message.data
				const sub = this.subscriptions.get(subscriptionId)
				if (sub) {
					this.deliver(subscriptionId, sub, event)
				} else if (!this.retiredSubscriptionIds.has(subscriptionId)) {
					// Buffer events that arrive before subscription is registered (race condition)
					const buf = this.pendingSubscriptionEvents.get(subscriptionId)
					if (buf) {
						buf.push(event)
					} else {
						this.pendingSubscriptionEvents.set(subscriptionId, [event])
					}
				}
			}

			if (message.type === 'presenceChange') {
				// `sync` is the only frame that names us, and it always precedes the
				// rest, so by the time a join/update needs a self check this is set.
				const { event } = message.data
				// A presence action this client predates: skip it, it cannot be applied.
				if (event === null) return
				if (event.action === 'sync') this.connId = event.connId
				for (const handler of this.presenceHandlers) {
					try {
						handler(event)
					} catch (error) {
						console.error('[RTDB] Error in presence handler:', error)
					}
				}
			}

			// Handle pong (keepalive)
			if (message.type === 'pong') {
				this.log('Pong received')
			}
		} catch (error) {
			console.error('[RTDB] Error handling message:', error)
			console.error('[RTDB] Raw message:', rawData)
			this.log('Error handling message:', error)
		}
	}

	private handleError(error: Error): void {
		this.log('Error:', error)

		// Rejects the requests already on the wire. Queued frames survive when a reconnect
		// will follow — browsers fire `onerror` then `onclose`, and a failed reconnect
		// attempt lands here too, so rejecting them here would undo `handleDisconnect`'s
		// keep. With no reconnect coming they are rejected and dropped.
		this.clearPendingRequests(error, this.options.reconnect && !this.stopped)

		// Notify all subscriptions
		this.errorNotified = true
		for (const [, sub] of this.subscriptions.entries()) {
			sub.onError(error)
		}
	}

	private reestablishSubscriptions(): void {
		// Clear old subscription map (server-side IDs are no longer valid)
		this.subscriptions.clear()

		// Re-subscribe to all stored subscriptions
		if (this.subscriptionDetails.size > 0) {
			console.log(
				`[RTDB] Re-establishing ${this.subscriptionDetails.size} subscriptions after reconnect`
			)

			for (const [localId, details] of this.subscriptionDetails.entries()) {
				// Its subscribe frame was queued while the socket was down and
				// `flushMessageQueue` (from `onopen`, right before us) has just put it on
				// the wire. Subscribing again would give one logical subscription two
				// server-side ids: duplicate events, and an unsubscribe that can cancel
				// only one of them.
				if (details.pending) continue

				this.resubscribe(localId, details)
			}
		}
	}

	/** Hand one change to its subscriber. Returns false when it resynced instead. */
	private deliver(subId: string, sub: Subscription, event: ChangeEvent): boolean {
		// A change action this client predates cannot be applied, and skipping it would
		// leave the subscriber's view silently stale: start the subscription over.
		if (event.action === 'unknown') {
			console.warn('[RTDB] Unknown change action, resyncing subscription:', subId)
			this.resync(subId)
			return false
		}
		try {
			sub.callback(event)
		} catch (error) {
			console.error('[RTDB] Error in subscription callback:', error)
			console.error('[RTDB] Event:', event)
			sub.onError(error as Error)
		}
		return true
	}

	/** Replay the events that arrived before `subId` was registered. */
	private replayBuffered(subId: string, sub: Subscription): void {
		const buffered = this.pendingSubscriptionEvents.get(subId)
		if (!buffered) return
		this.pendingSubscriptionEvents.delete(subId)
		for (const event of buffered) {
			if (!this.deliver(subId, sub, event)) return
		}
	}

	/**
	 * Drop server subscription `serverId` and subscribe again from scratch. The new
	 * subscription's `ready` replay is a full reset for every consumer.
	 */
	private resync(serverId: string): void {
		this.retire(serverId)
		for (const [localId, details] of this.subscriptionDetails.entries()) {
			if (details.serverId !== serverId) continue
			details.serverId = undefined
			// Not reset on `ready`: a replay that reaches `ready` before its `unknown`
			// event would reset the budget every round and resync forever.
			const now = Date.now()
			if (now - (details.lastResyncAt ?? 0) > RESYNC_WINDOW_MS) details.resyncs = 0
			details.lastResyncAt = now
			const resyncs = (details.resyncs ?? 0) + 1
			details.resyncs = resyncs
			if (resyncs > MAX_RESYNCS) {
				this.subscriptionDetails.delete(localId)
				details.onError(
					new RtdbError(
						'Subscription kept receiving unknown change actions',
						'RTDB-RESYNC-LIMIT'
					)
				)
				continue
			}
			// Keeps `reestablishSubscriptions` from subscribing it a second time meanwhile
			details.pending = true
			const delay = Math.min(this.options.reconnectDelay * 2 ** (resyncs - 1), 30_000)
			details.resyncTimer = setTimeout(() => {
				details.resyncTimer = undefined
				// Unsubscribed during the delay: that wins
				if (this.subscriptionDetails.get(localId) !== details) return
				this.resubscribe(localId, details)
			}, delay)
		}
	}

	/**
	 * Cancel server subscription `serverId`. Its in-flight events are dropped rather
	 * than buffered until the server acknowledges.
	 */
	private retire(serverId: string): void {
		this.subscriptions.delete(serverId)
		this.pendingSubscriptionEvents.delete(serverId)
		this.retiredSubscriptionIds.add(serverId)
		this.send({ type: 'unsubscribe', subscriptionId: serverId })
			.catch((error) => this.log('Error unsubscribing:', error))
			.finally(() => this.retiredSubscriptionIds.delete(serverId))
	}

	private clearResyncTimers(): void {
		for (const details of this.subscriptionDetails.values()) {
			if (details.resyncTimer === undefined) continue
			clearTimeout(details.resyncTimer)
			details.resyncTimer = undefined
			// No subscribe is in flight for it: an explicit `connect()` must replay it
			details.pending = false
		}
	}

	/** Send `details`' subscribe again and rebind it to the id the server answers with. */
	private resubscribe(localId: string, details: SubscriptionDetails): void {
		this.log(`Re-subscribing to ${details.path}`)
		// Same guard as `subscribe()`: a reconnect while this is in flight must not send
		// a second subscribe for it.
		details.pending = true

		this.send({
			type: 'subscribe',
			path: details.path,
			filter: details.filter,
			...(details.aggregate && { aggregate: details.aggregate }),
			...(details.select?.length && { select: details.select }),
			...(details.scope && { scope: details.scope })
		})
			.then((result: unknown) => {
				details.pending = false
				const serverSubscriptionId = (result as { subscriptionId: string }).subscriptionId
				// Unsubscribed while this re-subscribe was in flight: the closure could
				// only see the previous id, so the id the server just assigned is ours to
				// cancel — and the callback must not be re-registered onto it.
				if (this.subscriptionDetails.get(localId) !== details) {
					this.retire(serverSubscriptionId)
					return
				}
				// The unsubscribe closure reads this back, so it must be the new id.
				details.serverId = serverSubscriptionId
				const sub = { callback: details.callback, onError: details.onError }
				this.subscriptions.set(serverSubscriptionId, sub)
				this.log(
					'Subscription re-established:',
					serverSubscriptionId,
					'for path:',
					details.path
				)
				this.replayBuffered(serverSubscriptionId, sub)
			})
			.catch((error) => {
				details.pending = false
				// Same reasoning as `subscribe()`'s catch: a transport failure is not a
				// rejection of this subscription. The record survives and the next
				// `onopen` replays it, so notifying the consumer would report a failure
				// that did not happen.
				if (error instanceof ConnectionError || error instanceof TimeoutError) {
					this.log(
						'Re-subscribe interrupted by disconnect; will re-establish:',
						details.path
					)
					return
				}
				console.error('[RTDB] Failed to re-establish subscription:', error)
				details.onError(error)
			})
	}

	private handleDisconnect(code?: number, reason?: string): void {
		this.log('Disconnected from server', { code, reason })
		this.connected = false
		this.connecting = false
		// Before anything else: a socket that died inside the health window must not go on
		// to replenish the very budgets this close is spending.
		this.stopHealthyTimer()
		this.stopPingInterval()
		// The next socket is a different room member; keeping this would mark whoever
		// inherits the id as "you". `localPresence` survives — that is the point of it.
		this.connId = undefined

		// Requests already on the wire died with the socket: reject them, never replay — a
		// `create` is not idempotent. Frames still in `messageQueue` never left the client
		// and wait for the next `onopen`; every branch below that will not reopen the
		// socket rejects those too.
		this.clearPendingRequests(undefined, true)
		this.emitConnection(false)

		// Clear stale buffered subscription events
		this.pendingSubscriptionEvents.clear()
		this.retiredSubscriptionIds.clear()

		// 4401 = Unauthorized, usually just an expired token: renew and reconnect (the CRDT
		// provider in libs/crdt/src/crdt.ts does the same). Definitive and inconclusive
		// refreshes spend separate budgets (MAX_TOKEN_REFRESH_ATTEMPTS /
		// MAX_TOKEN_REFRESH_FAILURES); exceeding either falls through to the 4400-range
		// branch below, which fails the subscriptions with an AuthError.
		if (
			code === 4401 &&
			this.refreshToken &&
			this.tokenRefreshAttempts < MAX_TOKEN_REFRESH_ATTEMPTS &&
			this.tokenRefreshFailures < MAX_TOKEN_REFRESH_FAILURES
		) {
			this.log('Token rejected, refreshing and reconnecting')
			// Snapshot the generation: a `disconnect()`/`stopReconnection()` while the
			// refresh is in flight must not be undone by its late resolution.
			const connId = this.connectionId
			void (async () => {
				let token: string | undefined
				try {
					token = await this.refreshToken?.()
				} catch (err) {
					this.log('Token refresh failed', err)
				}
				// The caller tore the client down while we were awaiting: nothing here may
				// reconnect, and nothing may notify subscriptions it has already dropped.
				if (this.stopped || connId !== this.connectionId) return
				if (!token) {
					this.tokenRefreshFailures++
					// Inconclusive — retry on the reconnect backoff rather than killing
					// the client for what may be a transient failure.
					if (this.options.reconnect) {
						this.attemptReconnect()
						return
					}
					// Reconnect disabled: the backoff path is a no-op, so nothing would
					// retry and nothing would call `onError` — the caller's promise and
					// UI would wait forever. Failing the subscriptions, and the queued
					// requests, is better. Not inside `notifyAuthError`: that is skipped
					// once `handleError` has notified, and the queue must go regardless.
					this.stopped = true
					this.closeCode = code
					this.clearPendingRequests(this.closedError(code, reason))
					this.notifyAuthError(code, reason)
					return
				}
				// A token was obtained, so the next 4401 for it is the server's answer,
				// not ours — spend the definitive budget here.
				this.tokenRefreshAttempts++
				// `getToken` is a live thunk, so the reconnect picks up the renewed token
				// on its own. Through the normal backoff rather than `connect()` straight
				// away: a successful refresh says nothing about the server accepting the
				// new token, and an immediate reconnect turns even a capped loop into a
				// burst.
				if (this.options.reconnect) {
					this.attemptReconnect()
					return
				}
				// Reconnect disabled in the options (not stopped — that returned above),
				// so the backoff path is a no-op and this is the only way back. Bounded
				// by the attempt counter regardless.
				try {
					await this.connect()
				} catch (err) {
					this.log('Reconnect after token refresh failed', err)
				}
			})()
			return
		}

		// Don't reconnect on the remaining auth/resource errors: 4403 = Access denied,
		// 4404 = Not found (and 4401 once refresh is unavailable or already spent).
		if (code !== undefined && code >= 4400 && code < 4500) {
			this.log('Auth/resource error, not reconnecting', { code, reason })
			// Queued requests too: no socket is coming to send them. Here rather than in
			// `notifyAuthError`, which is skipped once `handleError` has notified.
			this.stopped = true
			this.closeCode = code
			this.clearPendingRequests(this.closedError(code, reason))
			this.notifyAuthError(code, reason)
			return
		}

		if (this.options.reconnect && !this.stopped) {
			this.attemptReconnect()
		} else {
			// Nothing will reopen the socket, so a queued frame would wait forever.
			this.clearPendingRequests()
		}
	}

	/** The error of a terminal close, not always about auth: `details.closeCode` tells why */
	private closedError(code: number, reason?: string): AuthError {
		return new AuthError(`Connection closed: ${reason || 'auth error'}`, { closeCode: code })
	}

	/**
	 * Fail every live subscription with an auth error. Skipped when `handleError` already
	 * notified them for this connection.
	 */
	private notifyAuthError(code: number, reason?: string): void {
		if (this.errorNotified) return
		const authError = this.closedError(code, reason)
		for (const [, sub] of this.subscriptions.entries()) {
			sub.onError(authError)
		}
	}

	private attemptReconnect(): void {
		if (this.stopped || !this.options.reconnect) return
		// A failed reconnect reaches here twice (connect().catch and onclose): keep one timer
		if (this.reconnectTimeout) return

		const delay = Math.min(
			this.options.reconnectDelay * 2 ** this.reconnectAttempts,
			this.options.maxReconnectDelay
		)

		this.reconnectAttempts++

		this.log(`Reconnecting in ${delay}ms (attempt ${this.reconnectAttempts})`)

		this.reconnectTimeout = setTimeout(() => {
			this.reconnectTimeout = null
			this.connect().catch((error) => {
				this.log('Reconnection failed:', error)
				this.attemptReconnect()
			})
		}, delay)
	}

	private flushMessageQueue(): void {
		if (this.messageQueue.length === 0) return

		if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
			this.log('Cannot flush message queue: WebSocket not open')
			return
		}

		this.log(`Flushing ${this.messageQueue.length} queued messages`)

		// A frame whose promise has already settled (30s timeout, or an explicit
		// `clearPendingRequests`) must never reach the wire: the server would create
		// state — a subscription — that no client record points at, and its change
		// events would pile up in `pendingSubscriptionEvents` forever. `send` registers
		// the pending request before queueing, so a missing entry means exactly that.
		// Writes queued longer than `maxQueuedWriteAgeMs` are rejected rather than
		// replayed onto data that has likely moved on.
		const maxAge = this.options.maxQueuedWriteAgeMs ?? 600_000
		const now = Date.now()
		const queue = this.messageQueue.filter((msg) => {
			const pending = this.pendingRequests.get(msg.id)
			if (!pending) return false
			if (pending.queuedAt !== undefined && now - pending.queuedAt > maxAge) {
				this.pendingRequests.delete(msg.id)
				this.noteLost(pending.type)
				pending.reject(new ConnectionError('Queued write expired'))
				return false
			}
			return true
		})
		this.messageQueue = []

		for (const message of queue) {
			if (this.ws && this.ws.readyState === WebSocket.OPEN) {
				try {
					this.ws.send(JSON.stringify(message))
					// On the wire now, so a queued write's 30s starts here.
					this.armTimeout(message.id)
				} catch (error) {
					this.log('Error sending queued message:', error)
					this.messageQueue.push(message)
				}
			} else {
				// Socket closed mid-flush, re-queue remaining
				this.messageQueue.push(message)
			}
		}
		// Expired writes were dropped above
		this.emitPendingWrites()
	}

	private startPingInterval(): void {
		this.stopPingInterval()

		this.pingInterval = setInterval(() => {
			if (this.connected && this.ws && this.ws.readyState === WebSocket.OPEN) {
				this.send({ type: 'ping' }).catch((error) => {
					this.log('Ping failed:', error)
				})
			}
		}, 30000)
	}

	private stopPingInterval(): void {
		if (this.pingInterval) {
			clearInterval(this.pingInterval)
			this.pingInterval = null
		}
	}

	/**
	 * Reject pending requests. By default all of them, dropping every queued frame. With
	 * `keepQueued`, only those already sent: a request counts as sent when its id is not
	 * in `messageQueue`, and the queued ones stay for the next `onopen` to flush.
	 */
	private clearPendingRequests(reason?: Error, keepQueued = false): void {
		const error = reason ?? new ConnectionError('Connection closed')
		const queued = new Set(keepQueued ? this.messageQueue.map((msg) => msg.id) : [])
		for (const [id, pending] of this.pendingRequests) {
			if (queued.has(id)) continue
			clearTimeout(pending.timeout)
			this.pendingRequests.delete(id)
			this.noteLost(pending.type)
			pending.reject(error)
		}
		// Frames whose promises were just rejected must not reach the wire. This is the
		// cheap path; `flushMessageQueue` enforces it, since a request can also settle
		// on its own 30s timeout with no clear in sight.
		if (!keepQueued) this.messageQueue = []
		this.emitPendingWrites()
	}

	private log(...args: unknown[]): void {
		if (this.debug) {
			console.log('[RTDB-WS]', ...args)
		}
	}

	isConnected(): boolean {
		return this.connected
	}

	/** The code of the close after which nothing reopens the socket. Absent after a drop that is
	 *  retried, and when the caller stopped the client. */
	getCloseCode(): number | undefined {
		return this.closeCode
	}

	getPendingRequestCount(): number {
		return this.pendingRequests.size
	}

	/** Pending `transaction` requests, queued or in flight. */
	getPendingWriteCount(): number {
		let count = 0
		for (const pending of this.pendingRequests.values()) {
			if (pending.type === 'transaction') count++
		}
		return count
	}

	/** ms; when the oldest pending write was made */
	getPendingWriteSince(): number | undefined {
		// In the order they were made
		for (const pending of this.pendingRequests.values()) {
			if (pending.type === 'transaction') return pending.at
		}
		return undefined
	}

	/**
	 * A write failed without an answer (dropped link, timeout, expired or full queue), so it may
	 * be missing on the server. An error answer does not count: the caller handles that, with
	 * `markWriteLost()` if it keeps showing the edit.
	 */
	hasLostWrites(): boolean {
		return this.writesLost
	}

	/** See `RtdbClient.markWriteLost` */
	markWriteLost(): void {
		this.writesLost = true
		this.emitPendingWrites()
	}

	getSubscriptionCount(): number {
		return this.subscriptions.size
	}

	/**
	 * Stop any pending reconnection attempts and disable auto-reconnect.
	 * Call this when you want to permanently stop the connection.
	 */
	stopReconnection(): void {
		this.stopped = true
		if (this.reconnectTimeout) {
			clearTimeout(this.reconnectTimeout)
			this.reconnectTimeout = null
		}
		this.clearResyncTimers()
		this.options = { ...this.options, reconnect: false }
		// With no socket up and none coming, queued frames would wait forever. An open
		// socket keeps its queue: its own close rejects whatever is left.
		if (!this.connected && !this.connecting) this.clearPendingRequests()
	}
}

// vim: ts=4
