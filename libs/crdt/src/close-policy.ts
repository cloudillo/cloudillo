// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** RFC 6455: message too big */
export const WS_MESSAGE_TOO_BIG = 1009
/** RFC 6455: unsupported data (server refused the update) */
export const WS_UNSUPPORTED_DATA = 1003

/** 1009 within this long of connecting = the resent oversized update, not a flaky proxy */
export const QUICK_1009_MS = 10_000

/**
 * Reason on the server's 1009 when the doc's pending-block queue overflowed: fatal for that
 * update, not a size problem. Source: cloudillo-rs
 * `crates/cloudillo-crdt/src/websocket.rs` `refusal_frame` (`PendingOverflow`).
 */
export const PENDING_OVERFLOW_REASON = 'too many pending blocks'

/** Whether this close continues a quick-1009 streak, and whether the streak means "too large". */
export function classifyClose(code: number, connectedForMs: number, prevQuick: boolean) {
	const quick = code === WS_MESSAGE_TOO_BIG && connectedForMs < QUICK_1009_MS
	return { tooLarge: quick && prevQuick, quick }
}

export type LargePostAction =
	| 'refresh'
	| 'tooLarge'
	| 'denied'
	| 'missing'
	| 'refused'
	| 'retry'
	| 'reconnect'

/** What to do when the large-update POST did not return 2xx (`status` 0 = network error). */
export function largePostFailure(status: number): LargePostAction {
	switch (status) {
		case 401:
			return 'refresh' // expired token: refresh once and retry
		case 413:
			return 'tooLarge'
		case 403:
			return 'denied'
		case 404:
			return 'missing'
		case 400:
		case 411:
		case 422:
			return 'refused' // permanent: resending the same bytes fails the same way
		case 429:
		case 503:
			// 429: one request per user in flight; 503: doc broadcast budget full.
			// Wait Retry-After and POST again.
			return 'retry'
		default:
			return 'reconnect' // 0 / 409 / 5xx: reconnect, resync resends the state
	}
}
