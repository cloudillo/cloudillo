// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The cache is shared by all tabs of a document. It must keep every unsynced edit, count as
 *  holding them (losing that flag loses the edits at logout), and never mix two epochs. */

import type { AppMessageBus } from '@cloudillo/core'
import * as Y from 'yjs'

import { CrdtPersistence, docEpoch } from '../crdt-persistence.js'

const EPOCH_A = 'epoch-aaaa'
const EPOCH_B = 'epoch-bbbb'

/** The shell's cache of one document, and what its calls carried */
function shell() {
	const cache = {
		updates: [] as Uint8Array[],
		epoch: undefined as string | undefined,
		appends: [] as { offline: boolean; epoch?: string }[],
		compacts: [] as { clearDirty: boolean; epoch?: string; synced?: boolean }[],
		drops: [] as string[]
	}
	const bus = {
		crdtCacheRead: async (_id: string, epoch?: string) =>
			epoch === undefined || epoch === (cache.epoch ?? 'none') ? [...cache.updates] : [],
		crdtCacheCompact: async (
			_id: string,
			state: Uint8Array,
			clearDirty?: boolean,
			epoch?: string,
			synced?: boolean
		) => {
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
			epoch?: string
		) => {
			cache.appends.push({ offline, epoch })
			cache.updates.push(update)
		},
		crdtCacheDrop: async (_id: string, epoch: string) => {
			cache.drops.push(epoch)
			cache.updates = []
		}
	} as unknown as AppMessageBus
	return { cache, bus }
}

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

it.each([true, false])('a sync clears the flag only for a writer (%s)', async (canWrite) => {
	const { persistence, cache } = open(canWrite)
	persistence.markSynced()
	await settle()
	expect(cache.compacts).toEqual([{ clearDirty: canWrite, epoch: 'none', synced: true }])
})

it.each([true, false])(
	'an update while disconnected is unsynced only for a writer (%s)',
	(canWrite) => {
		const { persistence, set, cache } = open(canWrite)
		persistence.markSynced()
		persistence.startPersisting()
		set('a')
		persistence.markDisconnected()
		set('b')
		expect(cache.appends.map((a) => a.offline)).toEqual([false, canWrite])
	}
)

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

it('never compacts while offline, and clears the flag at the sync', async () => {
	const { persistence, set, cache } = open()
	persistence.startPersisting()
	for (let i = 0; i < 301; i++) set(`k${i}`)
	await settle()
	expect(cache.compacts).toEqual([])
	persistence.markSynced()
	await settle()
	expect(cache.compacts.map((c) => c.clearDirty)).toEqual([true])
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
		expect(cache.compacts).toEqual([{ clearDirty: true, epoch: 'none', synced: true }])
		expect(cachedKeys(cache.updates)).toEqual(['a', 'b'])
	}
)

it('keeps the flag for an edit made after the connection dropped during a compact', async () => {
	const { persistence, set, cache } = open()
	persistence.startPersisting()
	persistence.markSynced()
	persistence.markDisconnected()
	set('late')
	await settle()
	expect(cache.compacts.map((c) => c.clearDirty)).toEqual([false])
	expect(cachedKeys(cache.updates)).toEqual(['late'])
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
	expect(cache.compacts).toEqual([{ clearDirty: true, epoch: EPOCH_B, synced: true }])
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
