// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `RtdbClient` guards its own unsent writes, from `connect()` to `disconnect()`. */

import { getAppBus } from '@cloudillo/core'
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

import { RtdbClient } from '../client'
import {
	installMockWebSocket,
	type MockWebSocket,
	nextSocket,
	restoreWebSocket,
	setGlobal
} from './mocks/websocket.mock'

let sockets: MockWebSocket[] = []
let client: RtdbClient
/** The flag of every guard, as the bus was told */
let unsaved: Map<object, boolean>
let listeners: Set<unknown>

beforeEach(() => {
	jest.useFakeTimers()
	sockets = installMockWebSocket()
	unsaved = new Map()
	listeners = new Set()
	setGlobal('window', {
		parent: {},
		addEventListener: (_type: string, cb: unknown) => listeners.add(cb),
		removeEventListener: (_type: string, cb: unknown) => listeners.delete(cb)
	})
	jest.spyOn(getAppBus(), 'setUnsaved').mockImplementation((key, value) => {
		unsaved.set(key, value)
	})
	client = new RtdbClient({
		dbId: 'test-db',
		auth: { getToken: () => 'test-token' },
		serverUrl: 'wss://test.com',
		options: { reconnectDelay: 100, maxReconnectDelay: 1000 }
	})
})

afterEach(async () => {
	await client.disconnect()
	jest.restoreAllMocks()
	jest.clearAllTimers()
	jest.useRealTimers()
	restoreWebSocket()
	Reflect.deleteProperty(globalThis, 'window')
})

const flags = () => [...unsaved.values()]

async function connect(): Promise<MockWebSocket> {
	const connecting = client.connect()
	const socket = await nextSocket(sockets, 0)
	socket.simulateOpen()
	await connecting
	return socket
}

function write(): void {
	client
		.batch()
		.commit()
		.catch(() => {})
}

describe('the leave guard of RtdbClient', () => {
	it('flags a write queued offline until the server answers it', async () => {
		const s1 = await connect()
		expect(flags()).toEqual([false])
		s1.simulateClose()
		write()
		expect(flags()).toEqual([true])

		const s2 = await nextSocket(sockets, 1)
		s2.simulateOpen()
		const { id } = s2.sent.filter((m) => m.type === 'transaction')[0]
		s2.simulateMessage({ id, type: 'transactionResult', data: { results: [] } })
		expect(flags()).toEqual([false])
	})

	it('ends with disconnect()', async () => {
		const socket = await connect()
		socket.simulateClose()
		write()
		expect(flags()).toEqual([true])
		expect(listeners.size).toBeGreaterThan(0)

		await client.disconnect()
		expect(flags()).toEqual([false])
		expect(listeners.size).toBe(0)
	})

	it('ends with disconnect() after a failed first connect too', async () => {
		const connecting = client.connect().catch((error) => error)
		const socket = await nextSocket(sockets, 0)
		write()
		expect(flags()).toEqual([true])
		socket.simulateError()
		socket.simulateClose()
		expect(await connecting).toBeInstanceOf(Error)
		expect(flags()).toEqual([true])

		await client.disconnect()
		expect(flags()).toEqual([false])
		expect(listeners.size).toBe(0)
	})
})

// vim: ts=4
