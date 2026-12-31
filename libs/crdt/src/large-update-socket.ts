// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	CLOSE_DENIED,
	CLOSE_NOT_FOUND,
	CLOSE_TOO_LARGE,
	CLOSE_UNAUTHORIZED,
	CLOSE_UPDATE_REFUSED,
	CLOSE_UPDATE_UNSENT
} from '@cloudillo/core'

import { largePostFailure } from './close-policy.js'

/**
 * The server's `/ws/crdt` frame cap (4 MiB), less headroom for the y-sync header.
 * Source: cloudillo-rs `crates/cloudillo/src/websocket.rs` `WS_MAX_FRAME_SIZE`.
 */
export const WS_UPDATE_MAX = 4 * 1024 * 1024 - 1024

/** Consecutive failed POSTs (retry or reconnect) before giving up. */
export const MAX_POST_FAILURES = 5
const DEFAULT_RETRY_AFTER_S = 5
/** A server's `Retry-After` is honoured up to this */
const MAX_RETRY_AFTER_S = 60

export interface LargeUpdateOptions {
	postUrl: string
	/** The provider's live params: read on every send, so a refreshed token is used */
	params: Record<string, string>
	/** Stop the provider with this close code */
	onReject: (code: number, reason: string) => void
	/** Fetch a fresh token into `params.token`; resolves false if none came */
	onRefresh: () => Promise<boolean>
	/** Consecutive failures, shared across the sockets of one provider (reset on any 2xx) */
	failures: { n: number }
	/** The number of this socket's POSTs without a 2xx so far. It goes down only on a 2xx, never on
	 *  a failure: that is retried, or closes the socket, and a closed one reports nothing more. */
	onPost?: (inFlight: number) => void
}

/**
 * A WebSocket that POSTs messages too large for a `/ws/crdt` frame to the HTTP side
 * channel instead.
 */
export function largeUpdateSocket({
	postUrl,
	params,
	onReject,
	onRefresh,
	failures,
	onPost
}: LargeUpdateOptions): typeof WebSocket {
	return class extends WebSocket {
		posts = 0

		override send(data: Parameters<WebSocket['send']>[0]): void {
			// A UTF-16 code unit is at most 3 UTF-8 bytes: skip encoding a string that cannot exceed
			const size =
				typeof data === 'string'
					? data.length * 3 <= WS_UPDATE_MAX
						? data.length
						: new TextEncoder().encode(data).byteLength
					: data instanceof Blob
						? data.size
						: data.byteLength
			// No token: the POST is for signed-in writers only. Read mode: the server refuses
			// a write on a read socket anyway.
			if (size <= WS_UPDATE_MAX || !params.token || params.mode !== 'write') {
				super.send(data)
				return
			}
			const post = (refreshed: boolean) => {
				// 409 = the document was replaced: the reconnect below then meets the 4410
				const query = new URLSearchParams({ mode: params.mode, epoch: params.epoch })
				fetch(`${postUrl}?${query}`, {
					method: 'POST',
					headers: {
						'Content-Type': 'application/octet-stream',
						Authorization: `Bearer ${params.token}`
					},
					body: data as BodyInit
				})
					.then((res) => {
						if (!res.ok) {
							fail(res.status, refreshed, res)
							return
						}
						failures.n = 0
						this.posts--
						if (this.readyState === WebSocket.OPEN) onPost?.(this.posts)
					})
					.catch((err) => fail(0, refreshed, undefined, err))
			}
			const fail = (status: number, refreshed: boolean, res?: Response, err?: unknown) => {
				console.error('[CRDT] Large update POST failed:', status, err ?? '')
				const action = largePostFailure(status)
				if (action === 'refresh') {
					if (refreshed) {
						onReject(CLOSE_UNAUTHORIZED, 'unauthorized')
						return
					}
					onRefresh().then((ok) => {
						if (ok) post(true)
						else onReject(CLOSE_UNAUTHORIZED, 'unauthorized')
					})
					return
				}
				// 429 is the normal "another tab has a POST in flight" answer: not a failure
				if (
					(action === 'retry' || action === 'reconnect') &&
					status !== 429 &&
					++failures.n >= MAX_POST_FAILURES
				) {
					onReject(CLOSE_UPDATE_UNSENT, 'update failed repeatedly')
					return
				}
				switch (action) {
					case 'tooLarge':
						onReject(CLOSE_TOO_LARGE, 'update too large')
						break
					case 'denied':
						onReject(CLOSE_DENIED, 'write denied')
						break
					case 'missing':
						onReject(CLOSE_NOT_FOUND, 'not found')
						break
					case 'refused':
						onReject(CLOSE_UPDATE_REFUSED, 'update refused')
						break
					case 'retry': {
						const after = Number(res?.headers.get('Retry-After'))
						const delayS = Math.min(
							after > 0 ? after : DEFAULT_RETRY_AFTER_S,
							MAX_RETRY_AFTER_S
						)
						setTimeout(() => {
							// A reconnect resends the state through sync instead
							if (this.readyState === WebSocket.OPEN) post(refreshed)
						}, delayS * 1000)
						break
					}
					case 'reconnect':
						// y-websocket reconnects and SyncStep2 re-sends the update
						this.close()
						break
				}
			}
			onPost?.(++this.posts)
			post(false)
		}
	}
}

// vim: ts=4
