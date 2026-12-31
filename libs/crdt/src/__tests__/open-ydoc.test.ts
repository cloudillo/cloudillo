// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** A copy from before a document was replaced must not reach the new one: what `openYDoc` sends as
 *  its epoch, and what it does when the server says the document was replaced (4410). */

import type { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

// No `@jest/globals` here: this package does not depend on it, and ESM has no `jest` global
const { jest } = import.meta as unknown as {
	jest: typeof globalThis.jest & {
		unstable_mockModule: (name: string, factory: () => unknown) => void
	}
}

type Listener = (...args: unknown[]) => void

class FakeProvider {
	shouldConnect = true
	/** y-websocket's own `onclose`, which reconnects */
	reconnect = jest.fn()
	ws: { onclose: Listener } = { onclose: this.reconnect }
	private listeners: [string, Listener][] = []
	constructor(
		public serverUrl: string,
		public roomname: string,
		public doc: Y.Doc,
		public opts: { params: Record<string, string>; disableBc?: boolean }
	) {}
	on(type: string, cb: Listener) {
		this.listeners.push([type, cb])
	}
	once = this.on
	emit(type: string, args: unknown[]) {
		log.push(type)
		for (const [t, cb] of this.listeners) if (t === type) cb(...args)
	}
	disconnect = jest.fn()
	destroy = jest.fn()
	messageHandlers = [jest.fn()]
	/** The server closes a fresh connection */
	close(code: number) {
		this.ws = { onclose: this.reconnect }
		this.emit('status', [{ status: 'connected' }])
		this.ws.onclose({ code, reason: 'why' })
	}
}

/** Provider events, cache drops and errors, in order */
let log: string[]
let cached: Uint8Array[]
let endDrop: (err?: Error) => void
/** The messages of `notifyError` */
let reasons: string[]
const bus = {
	embedMode: undefined as string | undefined,
	accessToken: 't',
	access: 'write',
	notifyError: (code: number, message: string) => {
		log.push(`error ${code}`)
		reasons.push(message)
	},
	/** The keys that hold unsaved edits */
	unsaved: new Set<object>(),
	setUnsaved: (key: object, unsaved: boolean) => {
		if (unsaved) bus.unsaved.add(key)
		else bus.unsaved.delete(key)
	},
	requestClientId: async () => undefined,
	crdtCacheRead: async () => cached,
	crdtCacheCompact: async () => {},
	crdtCacheAppend: async () => true,
	crdtCacheDrop: (_id: string, epoch: string) => {
		log.push(`drop ${epoch}`)
		return new Promise<void>((resolve, reject) => {
			endDrop = (err) => (err ? reject(err) : resolve())
		})
	}
}
jest.unstable_mockModule('y-websocket', () => ({ WebsocketProvider: FakeProvider }))
const core = await import('@cloudillo/core')
jest.unstable_mockModule('@cloudillo/core', () => ({ ...core, getAppBus: () => bus }))

const { docEvents, docSync, openYDoc } = await import('../crdt.js')

async function open(content?: (m: Y.Map<unknown>) => void) {
	if (content) {
		const doc = new Y.Doc()
		content(doc.getMap('m'))
		cached = [Y.encodeStateAsUpdate(doc)]
	}
	const { yDoc, provider } = await openYDoc(new Y.Doc(), 'host.example:f1')
	return { yDoc, provider: provider as unknown as FakeProvider }
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
	bus.unsaved.clear()
	log = []
	reasons = []
	cached = []
	bus.embedMode = undefined
	jest.spyOn(console, 'log').mockImplementation(() => {})
	jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => jest.restoreAllMocks())

it('`docSync` tells the sync state of the document', async () => {
	const { yDoc, provider } = await open()
	const source = docSync(provider as unknown as WebsocketProvider)
	expect(source.getSyncState()).toMatchObject({ connected: false, pending: false })
	provider.emit('sync', [true])
	expect(source.getSyncState()).toMatchObject({ connected: true, pending: false })
	yDoc.getMap('m').set('a', 1)
	expect(source.getSyncState().pending).toBe(true)
})

describe('the leave guard', () => {
	/** A document with an edit that exists nowhere else */
	async function atRisk() {
		const { yDoc, provider } = await open()
		yDoc.getMap('m').set('a', 1)
		expect(bus.unsaved.size).toBe(1)
		return provider
	}

	it('follows the document, without any view, until the provider is destroyed', async () => {
		const provider = await atRisk()
		provider.destroy()
		expect(bus.unsaved.size).toBe(0)
	})

	it('ends when the document is replaced', async () => {
		const provider = await atRisk()
		provider.close(4410)
		expect(bus.unsaved.size).toBe(0)
		endDrop()
		await settle()
	})
})

describe('epoch', () => {
	it('is new without local content, and follows the document', async () => {
		const { yDoc, provider } = await open()
		const { params } = provider.opts
		// The way y-websocket reads it for the URL
		expect(Object.entries(params)).toContainEqual(['epoch', 'new'])
		yDoc.getMap('m').set('a', 1)
		expect(params.epoch).toBe('none')
		yDoc.getMap('m').set('epoch', 'epoch-aaaa')
		expect(params.epoch).toBe('epoch-aaaa')
	})

	it('comes from the cached copy', async () => {
		const { provider } = await open((m) => m.set('epoch', 'epoch-aaaa'))
		expect(provider.opts.params.epoch).toBe('epoch-aaaa')
	})

	it('is not new for a copy that only holds updates waiting for others', async () => {
		const doc = new Y.Doc()
		doc.getMap('m').set('a', 1)
		const sv = Y.encodeStateVector(doc)
		doc.getMap('m').set('b', 1)
		cached = [Y.encodeStateAsUpdate(doc, sv)]
		const { provider } = await open()
		expect(provider.opts.params.epoch).toBe('none')
	})
})

it('does not sync with other tabs directly', async () => {
	const { provider } = await open()
	expect(provider.opts.disableBc).toBe(true)
})

describe('a replaced document (4410)', () => {
	it('is reported once, after the cache drop', async () => {
		const { provider } = await open((m) => m.set('a', 1))
		provider.close(4410)
		expect(provider.shouldConnect).toBe(false)
		expect(provider.disconnect).toHaveBeenCalled()
		provider.close(4410)
		await settle()
		// In migrate mode `notifyError` is also the answer
		expect(log).toEqual(['status', 'replaced', 'drop none', 'status'])
		endDrop()
		await settle()
		expect(log.slice(4)).toEqual(['error 4410', 'connection-close'])
		expect(reasons).toEqual(['why'])
		expect(provider.reconnect).not.toHaveBeenCalled()
	})

	it('after a conversion here, is not reported again', async () => {
		const { provider } = await open()
		const done = docEvents(provider as unknown as WebsocketProvider).markReplaced('converted')
		endDrop()
		await done
		provider.close(4410)
		await settle()
		expect(log.filter((l) => l === 'error 4410')).toHaveLength(1)
		expect(reasons).toEqual(['converted'])
	})

	it('after a conversion in a headless migration, is left to the caller', async () => {
		bus.embedMode = 'migrate'
		const { provider } = await open()
		const done = docEvents(provider as unknown as WebsocketProvider).markReplaced()
		endDrop()
		await done
		expect(log).toContain('drop none')
		expect(log).not.toContain('error 4410')
		expect(log).not.toContain('connection-close')
	})

	it('is reported though the cache drop fails', async () => {
		const { provider } = await open()
		provider.close(4410)
		endDrop(new Error('refused'))
		await settle()
		expect(log).toContain('error 4410')
	})
})

it('keeps reconnecting while the document is converted (4503)', async () => {
	const { provider } = await open()
	provider.close(4503)
	expect(log).toEqual(['status', 'converting'])
	expect(provider.shouldConnect).toBe(true)
	expect(provider.reconnect).toHaveBeenCalledTimes(1)
})

// vim: ts=4
