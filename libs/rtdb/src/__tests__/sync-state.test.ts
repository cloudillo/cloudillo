// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `RtdbClient` as a `SyncSource`: every way a write starts or stops being pending. */

import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals'

import { RtdbClient } from '../client'
import {
	installMockWebSocket,
	type MockWebSocket,
	nextSocket,
	restoreWebSocket
} from './mocks/websocket.mock'

let sockets: MockWebSocket[] = []
let client: RtdbClient
/** `connected/pending` at each notification, read from inside the listener */
let seen: string[]

beforeEach(() => {
	jest.useFakeTimers()
	sockets = installMockWebSocket()
	client = new RtdbClient({
		dbId: 'test-db',
		auth: { getToken: () => 'test-token' },
		serverUrl: 'wss://test.com',
		options: { reconnectDelay: 100, maxReconnectDelay: 1000 }
	})
	seen = []
	client.onSyncChange(() => {
		const { connected, pending } = client.getSyncState()
		seen.push(`${connected ? 'up' : 'down'}/${pending ? 'pending' : 'clean'}`)
	})
})

afterEach(() => {
	jest.clearAllTimers()
	jest.useRealTimers()
	restoreWebSocket()
})

async function connect(): Promise<MockWebSocket> {
	const connecting = client.connect()
	const socket = await nextSocket(sockets, 0)
	socket.simulateOpen()
	await connecting
	return socket
}

function write(): Promise<unknown> {
	return client
		.batch()
		.commit()
		.catch((error) => error)
}

function txIds(socket: MockWebSocket): string[] {
	return socket.sent.filter((m) => m.type === 'transaction').map((m) => m.id)
}

function answer(socket: MockWebSocket, id: string): void {
	socket.simulateMessage({ id, type: 'transactionResult', data: { results: [] } })
}

describe('RtdbClient sync state', () => {
	it('reports the first connect from inside the event', async () => {
		expect(client.getSyncState()).toEqual({
			connected: false,
			pending: false,
			safeOnDevice: false
		})
		await connect()
		expect(seen).toEqual(['up/clean'])
		expect(client.getSyncState().lastSyncedAt).toBe(Date.now())
	})

	it('fires on the first write and on the last answer, not in between', async () => {
		const socket = await connect()
		seen = []
		void write()
		const state = client.getSyncState()
		void write()
		const [a, b] = txIds(socket)
		answer(socket, a)
		expect(seen).toEqual(['up/pending'])
		expect(client.getSyncState()).toBe(state)
		expect(state.safeOnDevice).toBe(false)

		answer(socket, b)
		expect(seen).toEqual(['up/pending', 'up/clean'])
	})

	it('tells when the oldest pending write was made', async () => {
		const socket = await connect()
		const since = () => client.getSyncState().pendingSince
		client.createIndex('posts', 'title').catch(() => {})
		expect(since()).toBeUndefined()
		await jest.advanceTimersByTimeAsync(500)
		const start = Date.now()
		void write()
		await jest.advanceTimersByTimeAsync(1000)
		void write()
		expect(since()).toBe(start)
		const [a, b] = txIds(socket)
		answer(socket, a)
		expect(since()).toBe(start + 1000)
		answer(socket, b)
		expect(since()).toBeUndefined()
	})

	it('is pending while the caller holds back writes, without a clean state before they are sent', async () => {
		const socket = await connect()
		seen = []
		const start = Date.now()
		client.setUnsent(true)
		await jest.advanceTimersByTimeAsync(200)
		client.setUnsent(true)
		expect(seen).toEqual(['up/pending'])
		expect(client.getSyncState().pendingSince).toBe(start)

		void write()
		expect(client.getSyncState().pendingSince).toBe(start)
		client.setUnsent(false)
		expect(client.getSyncState().pendingSince).toBe(start + 200)
		expect(seen).not.toContain('up/clean')

		answer(socket, txIds(socket)[0])
		expect(client.getSyncState()).toMatchObject({ pending: false, pendingSince: undefined })
		// Held back again, then dropped without a write
		client.setUnsent(true)
		expect(client.getSyncState().pending).toBe(true)
		client.setUnsent(false)
		expect(client.getSyncState().pending).toBe(false)
	})

	it('keeps a write queued offline pending until the server answers it', async () => {
		const s1 = await connect()
		s1.simulateClose()
		const { lastSyncedAt } = client.getSyncState()
		seen = []
		void write()
		const s2 = await nextSocket(sockets, 1)
		s2.simulateOpen()
		expect(seen).toEqual(['down/pending', 'up/pending'])
		expect(client.getSyncState().lastSyncedAt).toBe(lastSyncedAt)

		answer(s2, txIds(s2)[0])
		expect(seen).toEqual(['down/pending', 'up/pending', 'up/clean'])
		expect(client.getSyncState().lost).toBeFalsy()
		expect(client.getSyncState().lastSyncedAt).toBe(Date.now())
	})

	it('a write the server refused is not lost', async () => {
		const socket = await connect()
		const result = write()
		socket.simulateMessage({
			id: txIds(socket)[0],
			type: 'error',
			data: { code: 'E-X', message: 'no' }
		})
		expect(await result).toBeInstanceOf(Error)
		expect(client.getSyncState()).toMatchObject({ connected: true, pending: false })
		expect(client.getSyncState().lost).toBeFalsy()
	})

	it('a refused write is lost when the caller says so', async () => {
		await connect()
		seen = []
		client.markWriteLost()
		expect(seen).toEqual(['up/clean'])
		expect(client.getSyncState().lost).toBe(true)
	})

	it('a write on a stopped client is lost, though nothing was ever pending', async () => {
		await connect()
		await client.disconnect()
		expect(client.getSyncState().lost).toBeFalsy()
		seen = []
		expect(await write()).toBeInstanceOf(Error)
		expect(seen).toEqual(['down/clean'])
		expect(client.getSyncState().lost).toBe(true)
	})

	it('drops a write lost on the wire in the same change as the link', async () => {
		const socket = await connect()
		const result = write()
		const { lastSyncedAt } = client.getSyncState()
		seen = []
		await jest.advanceTimersByTimeAsync(1000)
		socket.simulateClose()
		expect(seen).toEqual(['down/clean'])
		expect(client.getSyncState()).toMatchObject({ lastSyncedAt, lost: true })
		expect(await result).toBeInstanceOf(Error)

		// The next answered write says nothing about the lost one
		const s2 = await nextSocket(sockets, 1)
		s2.simulateOpen()
		void write()
		answer(s2, txIds(s2)[0])
		expect(client.getSyncState()).toMatchObject({ pending: false, lastSyncedAt, lost: true })
	})

	it('a write that timed out is no longer pending', async () => {
		await connect()
		seen = []
		const result = write()
		await jest.advanceTimersByTimeAsync(30_000)
		expect(seen).toEqual(['up/pending', 'up/clean'])
		expect(client.getSyncState().lost).toBe(true)
		expect(await result).toBeInstanceOf(Error)
	})

	it('clears queued writes on a close that will not reconnect', async () => {
		const socket = await connect()
		socket.simulateClosing()
		void write()
		seen = []
		socket.simulateClose(4403)
		expect(seen).toEqual(['down/pending', 'down/clean'])
		expect(client.getSyncState().lost).toBe(true)
	})

	it.each([4403, 4404])('tells the code of a close that is final (%d)', async (code) => {
		const socket = await connect()
		const codes: unknown[] = []
		client.onSyncChange(() => codes.push(client.getSyncState().closeCode))
		socket.simulateClose(code)
		expect(client.getSyncState()).toMatchObject({ connected: false, closeCode: code })
		expect(codes.at(-1)).toBe(code)
	})

	it.each([4500, 1006])('has no close code while it retries (%d)', async (code) => {
		const socket = await connect()
		socket.simulateClose(code)
		expect(client.getSyncState()).toMatchObject({ connected: false, closeCode: undefined })
	})
})

// vim: ts=4
