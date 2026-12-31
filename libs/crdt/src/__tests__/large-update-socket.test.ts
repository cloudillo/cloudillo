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

import { largeUpdateSocket, MAX_POST_FAILURES, WS_UPDATE_MAX } from '../large-update-socket.js'

class StubSocket {
	static OPEN = 1
	readyState = 1
	sent: unknown[] = []
	closed = 0
	send(data: unknown) {
		this.sent.push(data)
	}
	close() {
		this.closed++
	}
}

const realWebSocket = globalThis.WebSocket
const realFetch = globalThis.fetch
const big = new Uint8Array(WS_UPDATE_MAX + 1)

function res(status: number, headers: Record<string, string> = {}) {
	return new Response(null, { status, headers })
}

type Reply = Response | Error

/** Queued fetch replies; the last one repeats */
let replies: Reply[]
let fetchCalls: [string, RequestInit | undefined][]
let rejects: [number, string][]
let refreshes: number
/** Every count `onPost` got */
let posts: number[]
let refreshImpl: () => Promise<boolean>
let timers: [() => void, number][]
let params: Record<string, string>
let failures: { n: number }

const realSetTimeout = globalThis.setTimeout

function socket() {
	const Sock = largeUpdateSocket({
		postUrl: 'https://cl-o.a/api/files/r/crdt-update',
		params,
		onReject: (code, reason) => {
			rejects.push([code, reason])
		},
		onRefresh: () => {
			refreshes++
			return refreshImpl()
		},
		failures,
		onPost: (inFlight) => {
			posts.push(inFlight)
		}
	})
	return new Sock('wss://x') as unknown as StubSocket
}

const auth = (i: number) =>
	(fetchCalls[i][1]?.headers as Record<string, string> | undefined)?.Authorization

/** Let the fetch promise chain settle */
async function flush() {
	for (let i = 0; i < 20; i++) await Promise.resolve()
}

beforeEach(() => {
	replies = []
	fetchCalls = []
	rejects = []
	refreshes = 0
	posts = []
	refreshImpl = async () => true
	timers = []
	params = { mode: 'write', token: 'T1', epoch: 'none' }
	failures = { n: 0 }
	globalThis.WebSocket = StubSocket as unknown as typeof WebSocket
	globalThis.fetch = (async (url: string, init?: RequestInit) => {
		fetchCalls.push([url, init])
		const r = replies.length > 1 ? (replies.shift() as Reply) : replies[0]
		if (r instanceof Error) throw r
		return r
	}) as typeof fetch
	globalThis.setTimeout = ((fn: () => void, ms: number) => {
		timers.push([fn, ms])
		return 0
	}) as unknown as typeof setTimeout
})

afterEach(() => {
	globalThis.WebSocket = realWebSocket
	globalThis.fetch = realFetch
	globalThis.setTimeout = realSetTimeout
})

describe('largeUpdateSocket socket path', () => {
	it('sends small data over the socket', () => {
		const s = socket()
		s.send(new Uint8Array(10))
		expect(s.sent).toHaveLength(1)
		expect(fetchCalls).toHaveLength(0)
	})

	it('sends large data over the socket without a token', () => {
		delete params.token
		const s = socket()
		s.send(big)
		expect(s.sent).toHaveLength(1)
		expect(fetchCalls).toHaveLength(0)
	})

	it('sends large data over the socket in read mode', () => {
		params.mode = 'read'
		const s = socket()
		s.send(big)
		expect(s.sent).toHaveLength(1)
		expect(fetchCalls).toHaveLength(0)
	})
})

describe('largeUpdateSocket POST path', () => {
	it('POSTs large data with the Bearer token', async () => {
		replies = [res(204)]
		failures.n = 3
		const s = socket()
		s.send(big)
		await flush()
		expect(s.sent).toHaveLength(0)
		expect(fetchCalls[0][0]).toBe(
			'https://cl-o.a/api/files/r/crdt-update?mode=write&epoch=none'
		)
		expect(fetchCalls[0][1]?.method).toBe('POST')
		expect(auth(0)).toBe('Bearer T1')
		expect(failures.n).toBe(0)
	})

	it('refreshes on 401 and retries once with the new token', async () => {
		replies = [res(401), res(200)]
		refreshImpl = async () => {
			params.token = 'T2'
			return true
		}
		socket().send(big)
		await flush()
		expect(refreshes).toBe(1)
		expect(fetchCalls).toHaveLength(2)
		expect(auth(1)).toBe('Bearer T2')
		expect(rejects).toEqual([])
	})

	it('stops with 4401 when the retry after refresh is 401 again', async () => {
		replies = [res(401)]
		socket().send(big)
		await flush()
		expect(fetchCalls).toHaveLength(2)
		expect(rejects).toEqual([[CLOSE_UNAUTHORIZED, 'unauthorized']])
	})

	it('stops with 4401 when the refresh fails', async () => {
		replies = [res(401)]
		refreshImpl = async () => false
		socket().send(big)
		await flush()
		expect(fetchCalls).toHaveLength(1)
		expect(rejects).toEqual([[CLOSE_UNAUTHORIZED, 'unauthorized']])
	})

	it.each([
		[413, CLOSE_TOO_LARGE],
		[403, CLOSE_DENIED],
		[404, CLOSE_NOT_FOUND],
		[400, CLOSE_UPDATE_REFUSED]
	])('stops on %i with %i', async (status, code) => {
		replies = [res(status)]
		const s = socket()
		s.send(big)
		await flush()
		expect(rejects.map((r) => r[0])).toEqual([code])
		expect(s.closed).toBe(0)
		expect(fetchCalls).toHaveLength(1)
	})

	it.each([
		[429, { 'Retry-After': '2' }, 2000],
		[503, {}, 5000]
	])('retries %i after Retry-After', async (status, headers, ms) => {
		replies = [res(status, headers), res(200)]
		socket().send(big)
		await flush()
		expect(timers.map((t) => t[1])).toEqual([ms])
		// 429 = another tab's POST in flight, not a failure
		expect(failures.n).toBe(status === 429 ? 0 : 1)
		timers[0][0]()
		await flush()
		expect(fetchCalls).toHaveLength(2)
		expect(failures.n).toBe(0)
	})

	it('closes the socket on a network error', async () => {
		replies = [new TypeError('network')]
		const s = socket()
		s.send(big)
		await flush()
		expect(s.closed).toBe(1)
		expect(failures.n).toBe(1)
	})

	it('gives up after MAX_POST_FAILURES consecutive failures', async () => {
		replies = [res(500)]
		// One socket per reconnect, as y-websocket does
		for (let i = 0; i < MAX_POST_FAILURES - 1; i++) {
			socket().send(big)
			await flush()
		}
		expect(rejects).toEqual([])
		const last = socket()
		last.send(big)
		await flush()
		expect(last.closed).toBe(0)
		expect(rejects).toEqual([[CLOSE_UPDATE_UNSENT, 'update failed repeatedly']])
	})

	it('does not give up on consecutive 429s', async () => {
		replies = [res(429)]
		socket().send(big)
		for (let i = 0; i < MAX_POST_FAILURES; i++) {
			await flush()
			timers[i][0]()
		}
		await flush()
		expect(fetchCalls).toHaveLength(MAX_POST_FAILURES + 1)
		expect(rejects).toEqual([])
	})
})

describe('largeUpdateSocket POST count', () => {
	it('goes up with each POST and down with each 2xx', async () => {
		replies = [res(200)]
		const s = socket()
		s.send(big)
		expect(posts).toEqual([1])
		await flush()
		expect(posts).toEqual([1, 0])

		posts = []
		s.send(big)
		s.send(big)
		await flush()
		expect(posts).toEqual([1, 2, 1, 0])
	})

	it.each([400, 401, 500])('never goes down on a %i', async (status) => {
		replies = [res(status)]
		socket().send(big)
		await flush()
		expect(posts).toEqual([1])
	})

	it('goes down after a 503 only once the retry succeeds', async () => {
		replies = [res(503), res(200)]
		socket().send(big)
		await flush()
		expect(posts).toEqual([1])
		timers[0][0]()
		await flush()
		expect(posts).toEqual([1, 0])
	})

	it('is not reported by a socket that is no longer open', async () => {
		replies = [res(200)]
		const s = socket()
		s.send(big)
		s.readyState = 3
		await flush()
		expect(fetchCalls).toHaveLength(1)
		expect(posts).toEqual([1])
	})
})

// vim: ts=4
