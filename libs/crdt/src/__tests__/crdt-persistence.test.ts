// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The cache is shared by all tabs of a document. It must keep every unsynced edit under a mark
 *  (without one the edit is lost at logout), and never mix two epochs. `no-lost-edits.test.ts`
 *  checks the first over random runs. */

import type { AppMessageBus, CrdtCacheData } from '@cloudillo/core'
import * as Y from 'yjs'

import { CrdtPersistence, docEpoch } from '../crdt-persistence.js'

const EPOCH_A = 'epoch-aaaa'
const EPOCH_B = 'epoch-bbbb'

/** The shell's cache of one document, and what its calls carried */
function shell() {
	const cache = {
		updates: [] as Uint8Array[],
		epoch: undefined as string | undefined,
		appends: [] as { offline: boolean; epoch?: string; mark?: string }[],
		compacts: [] as { clearDirty: boolean; epoch?: string; synced?: boolean }[],
		drops: [] as string[],
		marks: new Set<string>(),
		/** The marks of each confirm */
		confirms: [] as string[][],
		/** Knows no marks, and only one dirty flag */
		old: false,
		/** The app may not use the cache */
		refused: false,
		/** The writes that were refused */
		denied: [] as string[]
	}
	const deny = (what: string) => {
		if (!cache.refused) return
		cache.denied.push(what)
		throw new Error('Not allowed')
	}
	const bus = {
		crdtCacheRead: async (_id: string, epoch?: string): Promise<CrdtCacheData> => {
			if (cache.refused) return Object.assign([], { refused: true })
			const own = epoch === undefined || epoch === (cache.epoch ?? 'none')
			const data: CrdtCacheData = own ? [...cache.updates] : []
			if (cache.old) return data
			const marks = own ? [...cache.marks] : []
			return Object.assign(data, { dirty: marks.length > 0, marks })
		},
		crdtCacheCompact: async (
			_id: string,
			state: Uint8Array,
			clearDirty?: boolean,
			epoch?: string,
			synced?: boolean
		) => {
			deny('compact')
			cache.compacts.push({ clearDirty: !!clearDirty, epoch, synced })
			cache.updates = [state]
			cache.epoch = epoch
		},
		crdtCacheAppend: async (
			_id: string,
			update: Uint8Array,
			_clientId: number,
			_clock: number,
			offline: boolean,
			epoch?: string,
			mark?: string
		) => {
			deny('append')
			cache.appends.push({ offline, epoch, mark })
			if (mark && !cache.old) cache.marks.add(mark)
			cache.updates.push(update)
			return true
		},
		crdtCacheConfirm: async (_id: string, marks: string[]) => {
			deny('confirm')
			cache.confirms.push(marks)
			for (const mark of marks) cache.marks.delete(mark)
		},
		crdtCacheDrop: async (_id: string, epoch: string) => {
			cache.drops.push(epoch)
			cache.updates = []
		}
	} as unknown as AppMessageBus
	return { cache, bus }
}

/** Updates of this origin come from the server */
const SERVER = {}

const tracker = (confirmed: boolean, markSafe: (update: Uint8Array) => void = () => {}) => ({
	markSafe,
	markUnsent: () => {},
	confirmed,
	isOwn: (origin: unknown) => origin !== SERVER
})

function open(canWrite = true, { cache, bus } = shell()) {
	const yDoc = new Y.Doc()
	const persistence = new CrdtPersistence(bus, 'host.example:f1', yDoc, canWrite)
	const set = (key = 'a') => yDoc.getMap('m').set(key, 1)
	return { persistence, yDoc, set, cache, bus }
}

/** Let the read and the write of a compact finish */
const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

/** The keys of the document that the cache holds */
function cachedKeys(updates: Uint8Array[]) {
	const doc = new Y.Doc()
	for (const u of updates) Y.applyUpdate(doc, u)
	return [...doc.getMap('m').keys()].sort()
}

/** A synced document with an empty cache */
async function openSynced(canWrite = true, shared = shell()) {
	const doc = open(canWrite, shared)
	doc.persistence.tracker = tracker(true)
	doc.persistence.startPersisting()
	doc.persistence.markSynced()
	await settle()
	doc.cache.compacts.length = 0
	return doc
}

it.each([
	['a writer', true, true],
	['a writer that is offline', true, false],
	['a reader', false, true]
])('%s: each own edit gets a mark of its own, one of the server gets none', async (...args) => {
	const [, canWrite, connected] = args
	const { persistence, yDoc, set, cache } = await openSynced(canWrite)
	if (!connected) persistence.markDisconnected()
	set('a')
	set('b')
	const remote = new Y.Doc()
	remote.getMap('m').set('c', 1)
	Y.applyUpdate(yDoc, Y.encodeStateAsUpdate(remote), SERVER)
	const marks = cache.appends.map((a) => a.mark)
	expect(marks).toEqual(
		canWrite
			? [
					expect.stringMatching(/^none:sent:[\w-]+$/),
					expect.stringMatching(/^none:sent:[\w-]+$/),
					undefined
				]
			: [undefined, undefined, undefined]
	)
	if (canWrite) expect(marks[0]).not.toBe(marks[1])
	expect(cache.appends.map((a) => a.offline)).toEqual([!connected, !connected, false])
})

it('confirms exactly the marks it knows, in one request and without a compact', async () => {
	const { persistence, yDoc, set, cache } = await openSynced()
	set('a')
	yDoc.getMap('m').set('epoch', EPOCH_A)
	const own = [...cache.marks]
	expect(own.map((m) => m.split(':')[0])).toEqual(['none', EPOCH_A])
	cache.marks.add('none:sent:other')
	await persistence.markConfirmed()
	await persistence.markConfirmed()
	expect(cache.confirms).toEqual([own])
	expect([...cache.marks]).toEqual(['none:sent:other'])
	expect(cache.compacts).toEqual([])
})

describe('the marks that come with a read', () => {
	/** A cache with the edit and the mark of a tab that is gone, or with a flag of an older app */
	function left(mark = 'none:sent:gone') {
		const shared = shell()
		const other = new Y.Doc()
		other.getMap('m').set('left', 1)
		shared.cache.updates = [Y.encodeStateAsUpdate(other)]
		shared.cache.marks.add(mark)
		return shared
	}

	it.each(['none:sent:gone', 'none:dirty'])(
		'are confirmed after a cold open (%s)',
		async (mark) => {
			const { cache, persistence } = open(true, left(mark))
			await persistence.loadCached()
			expect(persistence.loadedDirty).toBe(true)
			expect(cache.confirms).toEqual([])
			await persistence.markConfirmed()
			expect(cache.confirms).toEqual([[mark]])
		}
	)

	it('are confirmed at once when the merge brings nothing new to a confirmed document', async () => {
		const { cache } = await openSynced(true, left())
		expect(cache.confirms).toEqual([['none:sent:gone']])
	})

	it('wait for the confirmation of the merged edits', async () => {
		const { persistence, cache } = open(true, left())
		persistence.tracker = tracker(false)
		persistence.markSynced()
		await settle()
		expect(cache.compacts).toHaveLength(1)
		expect(cache.confirms).toEqual([])
		await persistence.markConfirmed()
		expect(cache.confirms).toEqual([['none:sent:gone']])
	})

	it('are left alone by a reader', async () => {
		const { persistence, cache } = open(false, left())
		await persistence.loadCached()
		await persistence.markConfirmed()
		expect(cache.confirms).toEqual([])
	})
})

it('confirms no update that waits for a missing one, until the server brings that', async () => {
	const other = new Y.Doc()
	other.getMap('m').set('a', 1)
	const missing = Y.encodeStateAsUpdate(other)
	other.getMap('m').set('b', 1)
	const shared = shell()
	shared.cache.updates = [Y.encodeStateAsUpdate(other, Y.encodeStateVectorFromUpdate(missing))]
	shared.cache.marks.add('none:sent:b')
	const { persistence, yDoc, cache } = open(true, shared)
	let unsent = 0
	persistence.tracker = { ...tracker(true), markUnsent: () => void unsent++ }
	persistence.startPersisting()
	persistence.markSynced()
	await settle()
	// Yjs has not emitted it, so the provider has not sent it
	expect(unsent).toBe(1)
	await persistence.markConfirmed()
	expect(cache.confirms).toEqual([])

	Y.applyUpdate(yDoc, missing, SERVER)
	await settle()
	expect(yDoc.getMap('m').has('b')).toBe(true)
	expect(cache.confirms).toEqual([['none:sent:b']])
})

it('writes nothing when the shell refuses the cache', async () => {
	const shared = shell()
	shared.cache.refused = true
	const { persistence, yDoc, set, cache } = open(true, shared)
	const safe: Uint8Array[] = []
	persistence.tracker = tracker(true, (update) => safe.push(update))
	expect(await persistence.loadCached()).toBe(false)
	persistence.startPersisting()
	set('offline')
	persistence.markSynced()
	await settle()
	set('a')
	const remote = new Y.Doc()
	remote.getMap('m').set('b', 1)
	Y.applyUpdate(yDoc, Y.encodeStateAsUpdate(remote), SERVER)
	for (let i = 0; i < 3; i++) {
		await persistence.markConfirmed()
		await settle()
	}
	await persistence.destroy()
	expect(await persistence.saveUnconfirmed([Y.encodeStateAsUpdate(yDoc)])).toBe(false)
	expect(cache.denied).toEqual([])
	// So its edits count as at risk until the server has them
	expect(safe).toEqual([])
})

describe('with an older shell', () => {
	async function openOld(confirmed: boolean) {
		const shared = shell()
		shared.cache.old = true
		const doc = open(true, shared)
		doc.persistence.tracker = tracker(confirmed)
		await doc.persistence.loadCached()
		doc.persistence.startPersisting()
		return doc
	}

	it('sends no marks and no confirms, only whether it is offline', async () => {
		const { persistence, set, cache } = await openOld(true)
		set('a')
		persistence.markSynced()
		set('b')
		await persistence.markConfirmed()
		expect(cache.appends).toEqual([
			{ offline: true, epoch: 'none', mark: undefined },
			{ offline: false, epoch: 'none', mark: undefined }
		])
		expect(cache.confirms).toEqual([])
	})

	it.each([true, false])('clears the flag only if all is confirmed (%s)', async (confirmed) => {
		const { persistence, cache } = await openOld(confirmed)
		persistence.markSynced()
		await settle()
		expect(cache.compacts.map((c) => c.clearDirty)).toEqual([confirmed])
	})

	/** Synced with a cache that may hold unsynced edits, which the server has not confirmed yet */
	async function openUnconfirmed() {
		const shared = shell()
		shared.cache.old = true
		shared.cache.updates = [Y.encodeStateAsUpdate(new Y.Doc())]
		const doc = open(true, shared)
		const state = tracker(false)
		doc.persistence.tracker = state
		await doc.persistence.loadCached()
		doc.persistence.startPersisting()
		doc.persistence.markSynced()
		await settle()
		const confirm = async () => {
			state.confirmed = true
			await doc.persistence.markConfirmed()
			await settle()
		}
		const cleared = () => doc.cache.compacts.map((c) => c.clearDirty)
		return { confirm, cleared }
	}

	it('clears the flag once the server confirms, with one compact', async () => {
		const { confirm, cleared } = await openUnconfirmed()
		expect(cleared()).toEqual([false])
		await confirm()
		expect(cleared()).toEqual([false, true])
		await confirm()
		expect(cleared()).toEqual([false, true])
	})
})

it('tells the tracker only of edits that the shell wrote', async () => {
	const { persistence, set, bus } = open()
	const safe: Uint8Array[] = []
	persistence.tracker = tracker(false, (update) => safe.push(update))
	persistence.startPersisting()
	set('a')
	await settle()
	expect(cachedKeys(safe)).toEqual(['a'])
	bus.crdtCacheAppend = async () => false
	set('b')
	await settle()
	expect(safe).toHaveLength(1)
})

it('logs edits again under a new mark, but never into a new cache', async () => {
	const { persistence, set, yDoc, cache } = open()
	const updates: Uint8Array[] = []
	yDoc.on('update', (update: Uint8Array) => updates.push(update))
	set('a')
	set('b')
	expect(await persistence.saveUnconfirmed(updates)).toBe(false)
	expect(cache.appends).toEqual([])
	persistence.startPersisting()
	expect(await persistence.saveUnconfirmed(updates)).toBe(true)
	expect(cache.appends).toMatchObject([{ offline: true, epoch: 'none' }])
	expect(cache.marks.size).toBe(1)
	expect(cachedKeys(cache.updates)).toEqual(['a', 'b'])
	await persistence.discard()
	expect(await persistence.saveUnconfirmed(updates)).toBe(false)
	expect(cache.appends).toHaveLength(1)
})

it('a reader does not merge the shared cache on a compact', async () => {
	const { cache, bus } = shell()
	let reads = 0
	bus.crdtCacheRead = async () => {
		reads++
		return []
	}
	const { persistence } = open(false, { cache, bus })
	persistence.markSynced()
	await settle()
	expect(cache.compacts).toHaveLength(1)
	expect(reads).toBe(0)
})

it('never compacts while offline', async () => {
	const { persistence, set, cache } = open()
	persistence.startPersisting()
	for (let i = 0; i < 301; i++) set(`k${i}`)
	await settle()
	expect(cache.compacts).toEqual([])
	persistence.markSynced()
	await settle()
	expect(cache.compacts).toHaveLength(1)
	persistence.markDisconnected()
	await persistence.destroy()
	expect(cache.compacts).toHaveLength(1)
})

it('compacts once per threshold while synced', async () => {
	const { persistence, set, cache } = open()
	persistence.markSynced()
	persistence.startPersisting()
	await settle()
	for (let i = 0; i < 599; i++) set(`k${i}`)
	await settle()
	expect(cache.compacts).toHaveLength(2)
})

it('only the compact of the sync makes its epoch the one a cold open reads', async () => {
	const { persistence, set, cache } = open()
	persistence.markSynced()
	persistence.startPersisting()
	await settle()
	for (let i = 0; i < 300; i++) set(`k${i}`)
	await settle()
	await persistence.destroy()
	expect(cache.compacts.map((c) => !!c.synced)).toEqual([true, false, false])
})

it.each(['crdtCacheRead', 'crdtCacheCompact'] as const)(
	'after a sync whose %s failed, updates are still logged and the next sync makes up for it',
	async (method) => {
		const { cache, bus } = shell()
		const works = bus[method]
		bus[method] = async () => {
			throw new Error('refused')
		}
		const logged = console.error
		console.error = () => {}
		const { persistence, set } = open(true, { cache, bus })
		persistence.markSynced()
		persistence.startPersisting()
		await settle()
		console.error = logged
		Object.assign(bus, { [method]: works })
		for (const key of ['a', 'b']) set(key)
		await settle()
		expect(cache.compacts).toEqual([])
		expect(cachedKeys(cache.updates)).toEqual(['a', 'b'])

		persistence.markDisconnected()
		persistence.markSynced()
		await settle()
		expect(cache.compacts).toEqual([{ clearDirty: false, epoch: 'none', synced: true }])
		expect(cachedKeys(cache.updates)).toEqual(['a', 'b'])
	}
)

it('runs one compact at a time', async () => {
	const { persistence, set, cache, bus } = open()
	const calls: string[] = []
	const { crdtCacheRead, crdtCacheCompact } = bus
	bus.crdtCacheRead = (...args) => {
		calls.push('read')
		return crdtCacheRead(...args)
	}
	bus.crdtCacheCompact = async (...args) => {
		await settle()
		calls.push('written')
		return crdtCacheCompact(...args)
	}
	persistence.startPersisting()
	persistence.markSynced()
	set('a')
	await persistence.destroy()
	expect(calls).toEqual(['read', 'written', 'read', 'written'])
	expect(cachedKeys(cache.updates)).toEqual(['a'])
})

it('writes the closing compact though the provider goes away at once', async () => {
	const { persistence, set, cache } = open()
	persistence.markSynced()
	persistence.startPersisting()
	await settle()
	set('a')
	const closed = persistence.destroy()
	persistence.markDisconnected()
	await closed
	expect(cache.compacts).toHaveLength(2)
	expect(cachedKeys(cache.updates)).toEqual(['a'])
})

it('keeps and sends the edits of a tab that closed offline', async () => {
	const shared = shell()
	const a = open(true, shared)
	const b = open(true, shared)
	/** What the provider of tab B sends: every update that did not come from it */
	const server = new Y.Doc()
	b.yDoc.on('update', (update: Uint8Array) => Y.applyUpdate(server, update))
	a.persistence.startPersisting()
	b.persistence.startPersisting()
	a.set('fromA')
	b.set('fromB')
	await a.persistence.destroy()
	b.persistence.markSynced()
	await settle()
	expect(cachedKeys(shared.cache.updates)).toEqual(['fromA', 'fromB'])
	expect([...server.getMap('m').keys()].sort()).toEqual(['fromA', 'fromB'])
})

it('does not merge the cache of another epoch', async () => {
	const { persistence, yDoc, cache } = open()
	const old = new Y.Doc()
	old.getMap('m').set('epoch', EPOCH_A)
	old.getMap('m').set('old', 1)
	cache.updates = [Y.encodeStateAsUpdate(old)]
	cache.epoch = EPOCH_A
	yDoc.getMap('m').set('epoch', EPOCH_B)
	persistence.markSynced()
	await settle()
	expect(yDoc.getMap('m').has('old')).toBe(false)
	expect(cache.compacts).toEqual([{ clearDirty: false, epoch: EPOCH_B, synced: true }])
})

describe('discard', () => {
	it('drops the cache of its own epoch once and writes nothing more', async () => {
		const { persistence, yDoc, set, cache } = open()
		yDoc.getMap('m').set('epoch', EPOCH_A)
		persistence.startPersisting()
		// Its read is still pending when the document is discarded
		persistence.markSynced()
		await Promise.all([persistence.discard(), persistence.discard()])
		set('late')
		persistence.markDisconnected()
		persistence.markSynced()
		persistence.startPersisting()
		set('later')
		await persistence.destroy()
		await settle()
		expect(cache.drops).toEqual([EPOCH_A])
		expect(cache.compacts).toEqual([])
		expect(cache.appends).toEqual([])
	})

	it('does not fail when the shell refuses the drop', async () => {
		const { persistence, bus } = open()
		const error = new Error('refused')
		bus.crdtCacheDrop = async () => {
			throw error
		}
		const realError = console.error
		const logged: unknown[] = []
		console.error = (...args: unknown[]) => {
			logged.push(args[1])
		}
		try {
			await persistence.discard()
		} finally {
			console.error = realError
		}
		expect(logged).toEqual([error])
	})
})

it.each([
	[EPOCH_A, EPOCH_A],
	[undefined, 'none'],
	['short', 'none'],
	['has spaces in it', 'none'],
	[12345678, 'none']
])('reads the epoch %p as %s', (stored, epoch) => {
	const yDoc = new Y.Doc()
	if (stored !== undefined) yDoc.getMap('m').set('epoch', stored)
	expect(docEpoch(yDoc)).toBe(epoch)
})

// vim: ts=4
