// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** After a rollback the cache database may be newer than this shell: documents still open, uncached */

import { jest } from '@jest/globals'

import { getAppTracker, resetAppTracker } from '../message-bus/app-tracker.js'
import type { ShellMessageBus } from '../message-bus/shell-bus.js'

const DOC = 'host.example:f1'
const win = { postMessage: () => {} } as unknown as Window
const failure = (name: string) => Object.assign(new Error(`${name} message`), { name })

/** What the next opens fail with; `pending`: the connection another request is still opening */
let error: Error
let pending = false

const idb = await import('../../shared/idb.js')
jest.unstable_mockModule('../../shared/idb.js', () => ({
	...idb,
	openedDb: () => (pending ? Promise.reject(error) : undefined),
	openDb: () => Promise.reject(error)
}))
jest.unstable_mockModule('../pwa/cookie.js', () => ({ readSwKeyCookie: () => 'key' }))
const { getDirtyDocIds, initCrdtHandlers } = await import('../message-bus/handlers/crdt.js')

type Handler = (msg: unknown, source: unknown) => Promise<void>
const handlers = new Map<string, Handler>()
let response: { ok: boolean; data?: unknown; error?: string } | undefined
const realIdb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')

beforeAll(() => {
	Object.defineProperty(globalThis, 'indexedDB', {
		configurable: true,
		// It exists, so there is no copy of the legacy one to make
		value: { deleteDatabase: () => ({}), databases: async () => [{ name: idb.CRDT_DB }] }
	})
	resetAppTracker()
	const tracker = getAppTracker()
	tracker.registerApp({ window: win, appName: 'quillo', resId: DOC })
	tracker.markInitialized(win)
	initCrdtHandlers({
		on: (type: string, fn: Handler) => handlers.set(type, fn),
		getAppTracker,
		getApi: () => ({ idTag: 'home.example' }),
		sendResponse: (
			_w: unknown,
			_t: string,
			_id: number,
			ok: boolean,
			data?: unknown,
			error?: string
		) => {
			response = { ok, data, error }
		}
	} as unknown as ShellMessageBus)
})
afterAll(() => {
	if (realIdb) Object.defineProperty(globalThis, 'indexedDB', realIdb)
	else Reflect.deleteProperty(globalThis, 'indexedDB')
})

const bytes = new Uint8Array([1])
const requests: [string, object][] = [
	['read', {}],
	['append', { update: bytes, clientId: 1, clock: 1, offline: true }],
	['compact', { state: bytes }]
]
async function send(op: string, payload: object) {
	response = undefined
	await handlers.get(`crdt:cache.${op}.req`)?.(
		{ id: 1, payload: { docId: DOC, ...payload } },
		win
	)
	return response as { ok: boolean; data?: unknown; error?: string } | undefined
}

describe.each([false, true])('open already pending: %s', (isPending) => {
	beforeEach(() => {
		pending = isPending
	})

	it('a newer database is no local persistence', async () => {
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
		error = failure('VersionError')
		for (const [op, payload] of requests) {
			expect(await send(op, payload)).toMatchObject({ ok: true })
		}
		expect((await send('read', {}))?.data).toEqual(Object.assign([], { marks: [] }))
		expect(await getDirtyDocIds()).toEqual(new Set())
		expect(warn.mock.calls.length).toBeLessThanOrEqual(1)
		warn.mockRestore()
	})

	it('another error is still reported', async () => {
		error = failure('UnknownError')
		for (const [op, payload] of requests) {
			expect(await send(op, payload)).toMatchObject({
				ok: false,
				error: 'UnknownError message'
			})
		}
	})
})

// vim: ts=4
