// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The document cache is bound to the app's own document: it is decrypted by the shell, so an app
 * that could name another `docId` would read any document cached on this device.
 */

import { jest } from '@jest/globals'

import { getAppTracker, resetAppTracker } from '../message-bus/app-tracker.js'
import { initCrdtHandlers } from '../message-bus/handlers/crdt.js'
import type { ShellMessageBus } from '../message-bus/shell-bus.js'

const HOST = 'host.example'
const OWN = `${HOST}:f1`
const win = { postMessage: () => {} } as unknown as Window

type Handler = (msg: unknown, source: unknown) => Promise<void>
let handlers: Map<string, Handler>
let response: { ok: boolean; data?: unknown; error?: string } | undefined
let refusals: ReturnType<typeof jest.spyOn>

const realIdb = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
const realDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')

beforeEach(() => {
	resetAppTracker()
	handlers = new Map()
	response = undefined
	// No database and no key cookie: an allowed request gets the answers of a device without cache
	Object.defineProperty(globalThis, 'indexedDB', {
		configurable: true,
		value: { deleteDatabase: () => ({}), databases: async () => [] }
	})
	Object.defineProperty(globalThis, 'document', { configurable: true, value: { cookie: '' } })
	refusals = jest.spyOn(console, 'warn').mockImplementation(() => {})
	jest.spyOn(console, 'log').mockImplementation(() => {})
	initCrdtHandlers({
		on: (type: string, fn: Handler) => handlers.set(type, fn),
		getAppTracker,
		getApi: () => ({ idTag: 'home.example' }),
		sendResponse: (
			_win: unknown,
			_type: string,
			_id: number,
			ok: boolean,
			data?: unknown,
			error?: string
		) => {
			response = { ok, data, error }
		}
	} as unknown as ShellMessageBus)

	const tracker = getAppTracker()
	tracker.registerApp({ window: win, appName: 'quillo', resId: OWN })
	tracker.markInitialized(win)
	tracker.storeEmbedToken(win, '_embed:n1', {
		fileId: 'f2',
		token: 't',
		access: 'read',
		ancestors: ['f1']
	})
	tracker.storeEmbedToken(win, '_embed:n2', {
		fileId: 'f2',
		token: 't',
		access: 'write',
		ancestors: ['f1']
	})
})
afterEach(() => {
	jest.restoreAllMocks()
	for (const [name, desc] of [
		['indexedDB', realIdb],
		['document', realDocument]
	] as const) {
		if (desc) Object.defineProperty(globalThis, name, desc)
		else Reflect.deleteProperty(globalThis, name)
	}
})

async function send(type: string, docId: string, extra = {}, source: Window = win) {
	const bytes = new Uint8Array([1])
	const payload = { docId, update: bytes, state: bytes, clientId: 1, clock: 1, marks: [] }
	await handlers.get(type)?.({ id: 1, payload, ...extra }, source)
	return response
}

const TYPES = [
	'crdt:clientid.req',
	'crdt:cache.read.req',
	'crdt:cache.append.req',
	'crdt:cache.compact.req',
	'crdt:cache.drop.req',
	'crdt:cache.confirm.req'
]
const child = { relayed: true, relayedFrom: '_embed:n1' }
const writingChild = { relayed: true, relayedFrom: '_embed:n2' }

describe.each(TYPES)('%s', (type) => {
	it.each([
		['the own document', OWN, {}],
		['the document of the embed that asks', `${HOST}:f2`, writingChild]
	])('is allowed for %s', async (_, docId, extra) => {
		expect((await send(type, docId, extra))?.ok).toBe(true)
		expect(refusals).not.toHaveBeenCalled()
	})

	it.each([
		['another document', `${HOST}:f9`, {}],
		['the same file id on another node', 'other.example:f1', {}],
		["an embed's document, asked for by its host", `${HOST}:f2`, {}],
		["the host's document, asked for by an embed", OWN, child],
		['an unknown embed', `${HOST}:f2`, { relayed: true, relayedFrom: '_embed:x' }],
		['a relayed request without a key', `${HOST}:f2`, { relayed: true }],
		['a relayed request without a key for the own document', OWN, { relayed: true }],
		["an embed's document on another node", 'other.example:f2', child]
	])('is refused for %s', async (_, docId, extra) => {
		await send(type, docId, extra)
		expect(refusals).toHaveBeenCalledTimes(1)
	})
})

describe('a read-only caller', () => {
	const reader = { postMessage: () => {} } as unknown as Window
	beforeEach(() => {
		const tracker = getAppTracker()
		tracker.registerApp({ window: reader, appName: 'quillo', resId: OWN, access: 'read' })
		tracker.markInitialized(reader)
	})

	// Its writes go to the readers' own cache: see `crdt-cache-epoch.test.ts`
	it.each(TYPES)('may use %s, directly and for a read-only embed', async (type) => {
		expect((await send(type, OWN, {}, reader))?.ok).toBe(true)
		// `_embed:n1` of the writing host has read access only
		expect((await send(type, `${HOST}:f2`, child))?.ok).toBe(true)
		expect(refusals).not.toHaveBeenCalled()
	})
})

it('is refused for a window that is no app', async () => {
	const stranger = { postMessage: () => {} } as unknown as Window
	expect((await send('crdt:cache.append.req', OWN, {}, stranger))?.ok).toBe(false)
})

describe('the answer to a refused request', () => {
	it('lets the app open the document without a cache', async () => {
		const read = await send('crdt:cache.read.req', 'x.example:f1')
		expect(read).toMatchObject({ ok: true, data: expect.any(Array) })
		expect(read?.data).toHaveLength(0)
		// Tells it from an older shell, whose answer has no `marks` either
		expect(read?.data).toHaveProperty('refused', true)
		const allowed = await send('crdt:cache.read.req', OWN)
		expect(allowed?.data).toBeDefined()
		expect(allowed?.data).not.toHaveProperty('refused')
		expect(await send('crdt:clientid.req', 'x.example:f1')).toMatchObject({
			ok: true,
			data: { clientId: expect.any(Number) }
		})
	})

	it.each([
		'crdt:cache.append.req',
		'crdt:cache.compact.req',
		'crdt:cache.drop.req',
		'crdt:cache.confirm.req'
	])('is an error for %s', async (type) => {
		expect(await send(type, 'x.example:f1')).toMatchObject({
			ok: false,
			error: 'Not allowed'
		})
	})
})

// vim: ts=4
