// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The server closes an already-open socket mid-session (token expiry, downgrade,
 * revocation — the 60s re-check in cloudillo-rs): 4401 must renew the token and
 * reconnect with the subscription restored, 4403 must stop for good, 4500 must
 * just reconnect.
 */

import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import { AuthError } from '../errors'
import { CONNECTION_HEALTHY_MS, WebSocketManager } from '../websocket'

const RECONNECT_DELAY = 100

function setGlobal(key: string, value: unknown): void {
	Object.defineProperty(globalThis, key, { value, writable: true, configurable: true })
}

class TestCloseEvent extends Event {
	code: number
	reason: string
	constructor(type: string, init?: { code?: number; reason?: string }) {
		super(type)
		this.code = init?.code ?? 0
		this.reason = init?.reason ?? ''
	}
}
setGlobal('CloseEvent', TestCloseEvent)

let sockets: FakeWebSocket[] = []

class FakeWebSocket {
	static readonly CONNECTING = 0
	static readonly OPEN = 1
	static readonly CLOSED = 3

	readyState = 0
	sent: { type: string; id: string }[] = []
	onopen: ((event: Event) => void) | null = null
	onclose: ((event: TestCloseEvent) => void) | null = null
	onerror: ((event: Event) => void) | null = null
	onmessage: ((event: { data: string }) => void) | null = null

	constructor(readonly url: string) {
		sockets.push(this)
		setTimeout(() => {
			this.readyState = FakeWebSocket.OPEN
			this.onopen?.(new Event('open'))
		}, 0)
	}

	send(data?: string): void {
		if (!data) return
		const msg = JSON.parse(data) as { type: string; id: string }
		this.sent.push(msg)
		if (msg.type === 'subscribe') {
			this.onmessage?.({
				data: JSON.stringify({
					type: 'subscribeResult',
					id: msg.id,
					data: { subscriptionId: `sub-${msg.id}` }
				})
			})
		}
	}

	close(): void {
		this.readyState = FakeWebSocket.CLOSED
	}

	closeWith(code: number): void {
		this.readyState = FakeWebSocket.CLOSED
		this.onclose?.(new TestCloseEvent('close', { code }))
	}
}
setGlobal('WebSocket', FakeWebSocket)

/** Connected, subscribed, and past the health window — a long-lived socket. */
async function setup(refreshToken: () => Promise<string | undefined>) {
	let generation = 0
	const manager = new WebSocketManager(
		'test-db',
		() => `token-${generation++}`,
		'wss://test.example',
		{
			enableCache: false,
			reconnect: true,
			reconnectDelay: RECONNECT_DELAY,
			maxReconnectDelay: 1000,
			debug: false
		},
		refreshToken
	)
	const errors: Error[] = []
	const connected = manager.connect()
	await jest.advanceTimersByTimeAsync(0)
	await connected
	manager.subscribe(
		'items',
		undefined,
		() => {},
		(err) => errors.push(err)
	)
	await jest.advanceTimersByTimeAsync(CONNECTION_HEALTHY_MS)
	return { manager, errors }
}

beforeEach(() => {
	jest.useFakeTimers()
	jest.spyOn(console, 'log').mockImplementation(() => {})
	sockets = []
})

describe('server close on an open socket', () => {
	it('4401: renews the token, reconnects with it and re-subscribes', async () => {
		const refreshToken = jest.fn(async () => 'fresh-token')
		const { manager, errors } = await setup(refreshToken)

		sockets[0].closeWith(4401)
		// +1: the new socket's open fires on a 0ms timer queued after the reconnect one
		await jest.advanceTimersByTimeAsync(RECONNECT_DELAY + 1)

		expect(refreshToken).toHaveBeenCalledTimes(1)
		expect(sockets).toHaveLength(2)
		expect(sockets[1].url).toContain('token-1')
		expect(sockets[1].sent.some((m) => m.type === 'subscribe')).toBe(true)
		expect(errors).toHaveLength(0)

		await manager.disconnect()
	})

	it.each([4403, 4414])(
		'%d: terminal — no refresh, no reconnect, subscription gets an AuthError with the code',
		async (code) => {
			const refreshToken = jest.fn(async () => 'fresh-token')
			const { manager, errors } = await setup(refreshToken)

			sockets[0].closeWith(code)
			await jest.advanceTimersByTimeAsync(60_000)

			expect(refreshToken).not.toHaveBeenCalled()
			expect(sockets).toHaveLength(1)
			expect(errors).toHaveLength(1)
			expect(errors[0]).toBeInstanceOf(AuthError)
			expect(errors[0]).toMatchObject({ details: { closeCode: code } })

			await manager.disconnect()
		}
	)

	it('4500: reconnects without a refresh', async () => {
		const refreshToken = jest.fn(async () => 'fresh-token')
		const { manager, errors } = await setup(refreshToken)

		sockets[0].closeWith(4500)
		await jest.advanceTimersByTimeAsync(RECONNECT_DELAY)

		expect(refreshToken).not.toHaveBeenCalled()
		expect(sockets).toHaveLength(2)
		expect(errors).toHaveLength(0)

		await manager.disconnect()
	})
})

// vim: ts=4
