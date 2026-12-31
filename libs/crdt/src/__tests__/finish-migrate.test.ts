// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** A headless migration starts from the server's document, and counts as done only when the server
 *  gives the migrated one back. */

import type { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

// No `@jest/globals` here: this package does not depend on it, and ESM has no `jest` global
const { jest } = import.meta as unknown as {
	jest: typeof globalThis.jest & {
		unstable_mockModule: (name: string, factory: () => unknown) => void
	}
}

/** The reader connections opened, as the code under test sees `y-websocket` */
let readers: FakeProvider[]

class FakeProvider {
	awareness = { setLocalState: jest.fn() }
	destroy = jest.fn()
	once = jest.fn()
	messageHandlers = [jest.fn()]
	private listeners: (() => void)[] = []
	constructor(
		public serverUrl: string,
		public roomname: string,
		public doc: Y.Doc,
		public opts: { params: Record<string, string>; disableBc?: boolean }
	) {
		readers.push(this)
	}
	on(_type: string, cb: () => void) {
		this.listeners.push(cb)
	}
	/** The server sends what it has */
	sync(update?: Uint8Array) {
		if (update) Y.applyUpdate(this.doc, update)
		for (const cb of this.listeners) cb()
	}
}

const answerMigrate = jest.fn()
/** The bus of an app opened without a token, whose document is cached on this device */
const bus = {
	answerMigrate,
	access: 'write',
	embedMode: undefined as string | undefined,
	requestClientId: async () => undefined,
	setUnsaved: () => {},
	crdtCacheRead: async () => [Y.encodeStateAsUpdate(new Y.Doc())],
	crdtCacheCompact: async () => {}
}
jest.unstable_mockModule('y-websocket', () => ({ WebsocketProvider: FakeProvider }))
const core = await import('@cloudillo/core')
jest.unstable_mockModule('@cloudillo/core', () => ({
	...core,
	getAppBus: () => bus
}))

const { openYDoc, waitStoredOnServer } = await import('../crdt.js')
const { finishMigrate } = await import('../doc-schema.js')

let doc: Y.Doc
/** The document before its migration, as the server has it */
let before: Uint8Array
/** The provider reports that the document was replaced */
let replace: () => void
const provider = () =>
	({
		serverUrl: 'wss://x/ws/crdt',
		roomname: 'f1',
		params: { mode: 'write', access: 'write', token: 't' },
		doc,
		on: (type: string, cb: () => void) => {
			if (type === 'replaced') replace = cb
		},
		off: () => {}
	}) as unknown as WebsocketProvider

beforeEach(() => {
	jest.useFakeTimers()
	readers = []
	answerMigrate.mockClear()
	doc = new Y.Doc()
	doc.getMap('m').set('old', 1)
	before = Y.encodeStateAsUpdate(doc)
	doc.transact(() => {
		doc.getMap('m').delete('old')
		doc.getMap('m').set('schema', 2)
	})
})
afterEach(() => jest.useRealTimers())

/** 'pending' | 'done' | 'failed' of `promise` right now */
async function stateOf(promise: Promise<unknown>) {
	let state = 'pending'
	promise.then(
		() => (state = 'done'),
		() => (state = 'failed')
	)
	await jest.advanceTimersByTimeAsync(0)
	return state
}

it('reads back from the server, not from this browser, with read access', async () => {
	const done = waitStoredOnServer(provider(), doc)
	expect(readers[0]).toMatchObject({ serverUrl: 'wss://x/ws/crdt', roomname: 'f1' })
	expect(readers[0].opts).toEqual({
		params: { mode: 'read', access: 'read', token: 't' },
		disableBc: true
	})
	expect(readers[0].awareness.setLocalState).toHaveBeenCalledWith(null)
	readers[0].sync(Y.encodeStateAsUpdate(doc))
	expect(await stateOf(done)).toBe('done')
	expect(readers[0].destroy).toHaveBeenCalled()
})

it('waits for an update that reaches the server late', async () => {
	const done = waitStoredOnServer(provider(), doc)
	readers[0].sync(before)
	expect(await stateOf(done)).toBe('pending')
	Y.applyUpdate(readers[0].doc, Y.encodeStateAsUpdate(doc))
	expect(await stateOf(done)).toBe('done')
})

it('does not take a missing deletion for a stored document', async () => {
	const d = new Y.Doc()
	d.getMap('m').set('a', 1)
	const full = Y.encodeStateAsUpdate(d)
	d.getMap('m').delete('a')
	const done = waitStoredOnServer(provider(), d)
	readers[0].sync(full)
	expect(await stateOf(done)).toBe('pending')
	readers[0].sync(Y.encodeStateAsUpdate(d))
	expect(await stateOf(done)).toBe('done')
})

it('fails when the server never stores the update, and cleans up', async () => {
	const done = waitStoredOnServer(provider(), doc)
	const state = stateOf(done)
	readers[0].sync(before)
	expect(await state).toBe('pending')
	await jest.advanceTimersByTimeAsync(30_000)
	await expect(done).rejects.toThrow('did not store')
	expect(readers[0].destroy).toHaveBeenCalled()
})

it.each([
	[undefined, true],
	['migrate', false]
])(
	'opens from the cache alone without a token, but never to migrate (%s)',
	async (mode, cached) => {
		bus.embedMode = mode
		const log = jest.spyOn(console, 'log').mockImplementation(() => {})
		const opening = openYDoc(new Y.Doc(), 'host.example:f1')
		await jest.advanceTimersByTimeAsync(0)
		expect((await opening).offlineCached).toBe(cached)
		log.mockRestore()
	}
)

describe('finishMigrate', () => {
	it('reports the stamped schema only after the server has it', async () => {
		const done = finishMigrate(provider(), doc.getMap('m'))
		readers[0].sync(before)
		await jest.advanceTimersByTimeAsync(1000)
		expect(answerMigrate).not.toHaveBeenCalled()
		readers[0].sync(Y.encodeStateAsUpdate(doc))
		await done
		expect(answerMigrate).toHaveBeenCalledWith({ ok: true, schema: 2 })
	})

	it('leaves the answer for a replaced document to openYDoc', async () => {
		const done = finishMigrate(provider(), doc.getMap('m'))
		replace()
		await jest.advanceTimersByTimeAsync(30_000)
		await done
		expect(answerMigrate).not.toHaveBeenCalled()
	})

	it('reports a failure', async () => {
		const done = finishMigrate(provider(), doc.getMap('m'))
		await jest.advanceTimersByTimeAsync(30_000)
		await done
		expect(answerMigrate).toHaveBeenCalledWith({
			ok: false,
			error: expect.stringContaining('did not store')
		})
	})
})

// vim: ts=4
