// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The tabs of a document share its cache, and the document may be replaced by its converted copy, which
 * has another epoch. Each epoch has rows of its own: a tab that still has the old content must neither
 * add it to the new cache nor wipe that, and its lost edits must be reported.
 */

import { jest } from '@jest/globals'

import { getAppTracker, resetAppTracker } from '../message-bus/app-tracker.js'
import type { ShellMessageBus } from '../message-bus/shell-bus.js'

const DOC = 'host.example:f1'
const OLD = 'old-epoch-1'
const NEW = 'new-epoch-1'
/** An update of this byte takes long to encrypt, as a large one does */
const SLOW = 99
/** An update of this byte cannot be decrypted, as after the loss of its key */
const UNREADABLE = 98
const win = { postMessage: () => {} } as unknown as Window
/** A second tab that may write */
const other = { postMessage: () => {} } as unknown as Window
const reader = { postMessage: () => {} } as unknown as Window

type Range = { lower: string; upper: string }
type Request = { result?: unknown; onsuccess?: () => void }

let stores: Record<string, Map<string, unknown>>
/** Whether this browser has a cache database */
let hasDb = true
/** Fails every `put`, and so aborts its transaction */
let failPut = false
/** Transactions run one after the other, as IndexedDB runs overlapping ones */
let queue: Promise<void> = Promise.resolve()

/** The few IndexedDB calls the cache uses. A request made after its transaction ended never runs. */
const database = {
	transaction() {
		const requests: (() => void)[] = []
		const tx = {
			error: null as unknown,
			oncomplete: undefined as (() => void) | undefined,
			onabort: undefined as (() => void) | undefined,
			objectStore(name: string) {
				const keys = (k?: string | Range) =>
					typeof k === 'string'
						? [k].filter((key) => stores[name].has(key))
						: !k
							? [...stores[name].keys()]
							: [...stores[name].keys()].filter(
									(key) => key >= k.lower && key <= k.upper
								)
				const run = (op: () => unknown) => {
					const req: Request = {}
					requests.push(() => {
						req.result = op()
						req.onsuccess?.()
					})
					return req
				}
				const put = (value: unknown, key: string) =>
					run(() => {
						if (failPut) throw new Error('disk failure')
						stores[name].set(key, value)
					})
				return {
					put,
					add: put,
					get: (key: string) => run(() => stores[name].get(key)),
					getAll: (range: Range) =>
						run(() => keys(range).map((k) => stores[name].get(k))),
					getAllKeys: (range?: Range) => run(() => keys(range)),
					delete: (k: string | Range) =>
						run(() => {
							for (const key of keys(k)) stores[name].delete(key)
						})
				}
			}
		}
		queue = queue.then(() => {
			const before = Object.entries(stores).map(([name, rows]) => [name, new Map(rows)])
			try {
				// Also runs what a request's `onsuccess` adds
				for (const request of requests) request()
			} catch (err) {
				stores = Object.fromEntries(before)
				tx.error = err
				tx.onabort?.()
				return
			}
			tx.oncomplete?.()
		})
		return tx
	}
}

const idb = await import('../../shared/idb.js')
jest.unstable_mockModule('../../shared/idb.js', () => ({
	...idb,
	openedDb: () => (hasDb ? Promise.resolve(database) : undefined)
}))
// No key, so a missing database is not created
jest.unstable_mockModule('../pwa/cookie.js', () => ({ readSwKeyCookie: () => null }))
jest.unstable_mockModule('../cache/crypto.js', () => ({
	encryptBinary: async (data: Uint8Array) => {
		if (data[0] === SLOW) await new Promise((resolve) => setTimeout(resolve, 20))
		return data
	},
	decryptBinary: async (data: Uint8Array) => (data[0] === UNREADABLE ? null : data)
}))
const {
	discardUnsynced,
	getDirtyDocIds,
	getDirtyDocs,
	initCrdtHandlers,
	onDirtyDocsChange,
	releaseClientIdsForWindow,
	takeLostDrop
} = await import('../message-bus/handlers/crdt.js')

type Handler = (msg: unknown, source: unknown) => Promise<void>
let handlers: Map<string, Handler>
let response: { ok: boolean; data?: unknown } | undefined

const globals = ['indexedDB', 'IDBKeyRange'] as const
const real = globals.map((name) => Object.getOwnPropertyDescriptor(globalThis, name))

beforeEach(() => {
	stores = { cache: new Map(), clientids: new Map() }
	hasDb = true
	failPut = false
	handlers = new Map()
	Object.defineProperty(globalThis, 'indexedDB', {
		configurable: true,
		value: { deleteDatabase: () => ({}), databases: async () => [] }
	})
	Object.defineProperty(globalThis, 'IDBKeyRange', {
		configurable: true,
		value: { bound: (lower: string, upper: string) => ({ lower, upper }) }
	})
	resetAppTracker()
	const tracker = getAppTracker()
	tracker.registerApp({ window: win, appName: 'quillo', resId: DOC })
	tracker.markInitialized(win)
	tracker.registerApp({ window: other, appName: 'quillo', resId: DOC })
	tracker.markInitialized(other)
	tracker.registerApp({ window: reader, appName: 'quillo', resId: DOC, access: 'read' })
	tracker.markInitialized(reader)
	// What an earlier test left behind
	for (const w of [win, other, reader]) {
		releaseClientIdsForWindow(w)
		takeLostDrop(w)
	}
	initCrdtHandlers({
		on: (type: string, fn: Handler) => handlers.set(type, fn),
		getAppTracker,
		getApi: () => ({ idTag: 'home.example' }),
		sendResponse: (_w: unknown, _t: string, _id: number, ok: boolean, data?: unknown) => {
			response = { ok, data }
		}
	} as unknown as ShellMessageBus)
})
afterEach(() => {
	globals.forEach((name, i) => {
		const desc = real[i]
		if (desc) Object.defineProperty(globalThis, name, desc)
		else Reflect.deleteProperty(globalThis, name)
	})
})

async function send(op: string, payload: object, source = win, ok = true) {
	response = undefined
	await handlers.get(`crdt:cache.${op}.req`)?.(
		{ id: 1, payload: { docId: DOC, ...payload } },
		source
	)
	expect(response).toMatchObject({ ok })
	return response as { ok: boolean; data?: unknown } | undefined
}

const append = (byte: number, extra = {}, source = win) =>
	send('append', { update: new Uint8Array([byte]), clientId: 7, clock: byte, ...extra }, source)
const compact = (byte: number, extra = {}, source = win) =>
	send('compact', { state: new Uint8Array([byte]), ...extra }, source)
const confirm = (marks: string[], source = win) => send('confirm', { marks }, source)
const drop = (epoch?: string, source = win) => send('drop', { epoch }, source)

/** The first byte of every cached update. The window knows these from then on, as after any read. */
async function cached(epoch?: string, source = win) {
	const { data } = (await send('read', { epoch }, source)) as { data: Uint8Array[] }
	return data.map((u) => u[0]).sort()
}
const isDirty = (epoch = 'none') => stores.cache.has(`${DOC}|${epoch}:dirty`)

describe('writes of the same epoch', () => {
	it('work for a document without an epoch, with or without the field', async () => {
		await compact(1)
		await append(2, { offline: true })
		await append(3, { epoch: 'none' })
		expect(await cached()).toEqual([1, 2, 3])
		expect(await cached('none')).toEqual([1, 2, 3])
		expect(isDirty()).toBe(true)
		expect(stores.clientids.get(`${DOC}:7`)).toBe(3)
	})

	it('replace the log on a compact, and clear the dirty flag only when told to', async () => {
		await compact(1, { epoch: NEW, synced: true })
		await append(2, { epoch: NEW, offline: true })
		await compact(3, { epoch: NEW, synced: true })
		expect(await cached(NEW)).toEqual([3])
		expect(isDirty(NEW)).toBe(true)
		await compact(4, { epoch: NEW, synced: true, clearDirty: true })
		expect(isDirty(NEW)).toBe(false)
	})

	it('run in the order they were sent, however long one takes to encrypt', async () => {
		await append(1, { offline: true })
		const compacted = compact(SLOW, { clearDirty: true })
		await Promise.all([compacted, append(2, { offline: true })])
		expect(await cached()).toEqual([2, SLOW])
		expect(isDirty()).toBe(true)
	})

	it('leave the cache of another document alone', async () => {
		stores.cache.set(`${DOC}2|none:state`, new Uint8Array([9]))
		stores.cache.set(`${DOC}2|none:log:a`, new Uint8Array([9]))
		await append(1)
		await drop()
		expect(stores.cache.has(`${DOC}2|none:state`)).toBe(true)
		expect(stores.cache.has(`${DOC}2|none:log:a`)).toBe(true)
	})
})

describe('a compact deletes only the log rows its tab knows', () => {
	it('and keeps an edit that another tab logged since its read', async () => {
		await append(1)
		expect(await cached(undefined, other)).toEqual([1])
		await append(2, { offline: true })
		await compact(3, { synced: true, clearDirty: true }, other)
		// The edit of the first tab may still be unsynced, so the flag stays too
		expect(isDirty()).toBe(true)
		expect(await cached(undefined, other)).toEqual([2, 3])

		await compact(4, { synced: true, clearDirty: true }, other)
		expect(await cached()).toEqual([4])
		expect(isDirty()).toBe(false)
	})

	it('and keeps what another tab has compacted since its read', async () => {
		expect(await cached(undefined, other)).toEqual([])
		await append(1, { mark: 'none:sent:a' })
		await compact(2)
		// The other tab has never seen the edit
		await compact(3, {}, other)
		expect(await cached()).toEqual([2, 3])
		await compact(4)
		expect(await cached()).toEqual([4])
	})

	it('and replaces the state of an older shell once it knows that', async () => {
		stores.cache.set(`${DOC}|none:state`, new Uint8Array([1]))
		stores.cache.set(`${DOC}:epoch`, 'none')
		await compact(2)
		expect(await cached()).toEqual([1, 2])
		await compact(3)
		expect(await cached()).toEqual([3])
		expect(stores.cache.has(`${DOC}|none:state`)).toBe(false)
	})

	it('and none once the tab is closed', async () => {
		await append(1)
		releaseClientIdsForWindow(win)
		await compact(2)
		expect(await cached()).toEqual([1, 2])
	})
})

it('a failed first compact loses no edit, and the next one covers them all', async () => {
	await append(1, { epoch: NEW, offline: true })
	failPut = true
	await send(
		'compact',
		{ state: new Uint8Array([9]), epoch: NEW, synced: true, clearDirty: true },
		win,
		false
	)
	failPut = false
	await append(2, { epoch: NEW, offline: true })
	// Read by the other tab: the compact below must know the rows without it
	expect(await cached(undefined, other)).toEqual([1, 2])
	expect(isDirty(NEW)).toBe(true)

	await compact(3, { epoch: NEW, synced: true, clearDirty: true })
	expect(await cached()).toEqual([3])
	expect(isDirty(NEW)).toBe(false)
})

describe('writes of another epoch', () => {
	beforeEach(async () => {
		await compact(1)
		await append(2, { offline: true })
	})

	it('land in their own rows, and without a sync a cold open does not read them', async () => {
		await append(5, { epoch: NEW, offline: true })
		await compact(6, { epoch: NEW })
		expect(await cached()).toEqual([1, 2])
		expect(await cached(NEW)).toEqual([6])
		expect(isDirty()).toBe(true)
		expect(isDirty(NEW)).toBe(true)
		expect(stores.clientids.get(`${DOC}:7`)).toBe(5)
	})

	it('are what a cold open reads after a sync, and leave the other rows alone', async () => {
		await compact(5, { epoch: NEW, synced: true, clearDirty: true })
		expect(await cached()).toEqual([5])
		expect(await cached(NEW)).toEqual([5])
		expect(isDirty(NEW)).toBe(false)
		expect(await cached('none')).toEqual([1, 2])
		expect(isDirty()).toBe(true)
	})
})

it('a later compact of a replaced copy leaves the new epoch alone', async () => {
	await compact(5, { epoch: NEW, synced: true })
	// A tab still holding the old document crosses the threshold, or closes
	await compact(1, { epoch: OLD, synced: false })
	expect(await cached(NEW)).toEqual([5])
	expect(await cached()).toEqual([5])
	expect(await cached(OLD)).toEqual([1])
})

describe('a late synced compact of a replaced copy', () => {
	const late = () => compact(2, { epoch: OLD, synced: true, clearDirty: true })
	beforeEach(async () => {
		await compact(1, { epoch: OLD, synced: true })
		await compact(5, { epoch: NEW, synced: true }, other)
		await append(6, { epoch: NEW, offline: true }, other)
	})
	afterEach(async () => {
		expect(await cached(NEW)).toEqual([5, 6])
		expect(isDirty(NEW)).toBe(true)
	})

	it('before the drop misleads a cold open only until that is refused', async () => {
		await late()
		expect(await cached()).toEqual([2])
		expect(await cached(NEW)).toEqual([5, 6])

		// The server refuses that open, which drops the epoch
		expect((await drop(OLD))?.data).toBe(false)
		expect(await cached()).toEqual([])
	})

	it('after the drop writes nothing', async () => {
		await drop(OLD)
		await late()
		expect(await cached(OLD)).toEqual([])
		expect(await cached()).toEqual([5, 6])
	})
})

it('a read of another epoch returns nothing', async () => {
	await compact(1, { epoch: OLD, synced: true })
	expect(await cached(NEW)).toEqual([])
	expect(await cached('none')).toEqual([])
	expect(await cached()).toEqual([1])
})

describe('a drop', () => {
	it.each([
		['with an epoch', OLD],
		['without one', undefined]
	])('deletes everything and stops late writes of the old tab (%s)', async (_, epoch) => {
		await compact(1, { epoch, synced: true })
		await append(2, { epoch, offline: true })
		// It held unsynced edits
		expect((await drop(epoch))?.data).toBe(true)
		expect(await cached()).toEqual([])
		expect(isDirty(epoch)).toBe(false)

		await append(3, { epoch, offline: true })
		await compact(4, { epoch })
		// A compact that was in flight during the drop holds the old content too
		await compact(4, { epoch, synced: true })
		expect(await cached()).toEqual([])
		expect(await cached(epoch)).toEqual([])
		expect(isDirty(epoch)).toBe(false)

		await compact(5, { epoch: NEW, synced: true })
		await append(6, { epoch: NEW })
		expect(await cached(NEW)).toEqual([5, 6])
	})

	it('of the old tab keeps what the new tab has already stored', async () => {
		await compact(1, { epoch: OLD, synced: true })
		await append(2, { epoch: OLD })
		// The new tab synced first
		await compact(5, { epoch: NEW, synced: true })
		await append(6, { epoch: NEW, offline: true })

		await append(3, { epoch: OLD })
		// Nothing unsynced, nothing lost
		expect((await drop(OLD))?.data).toBe(false)
		await drop()
		expect(await cached(NEW)).toEqual([5, 6])
		expect(await cached()).toEqual([5, 6])
		expect(isDirty(NEW)).toBe(true)
	})

	it('reports an offline edit made after another tab synced the new epoch', async () => {
		await compact(1, { epoch: OLD, synced: true })
		await compact(5, { epoch: NEW, synced: true })
		await append(2, { epoch: OLD, offline: true })
		expect((await drop(OLD))?.data).toBe(true)
		expect(await cached(NEW)).toEqual([5])
	})

	it('reports an offline edit made before another tab synced the new epoch', async () => {
		await compact(1, { epoch: OLD, synced: true })
		await append(2, { epoch: OLD, offline: true })
		await compact(5, { epoch: NEW, synced: true })
		expect((await drop(OLD))?.data).toBe(true)
		expect(await cached(NEW)).toEqual([5])
	})

	it('reports an offline edit made after a drop that lost nothing', async () => {
		await compact(1, { epoch: OLD, synced: true })
		expect((await drop(OLD, other))?.data).toBe(false)
		await append(2, { epoch: OLD, offline: true })
		expect((await drop(OLD))?.data).toBe(true)
	})

	it('reports at the next open the edits of a tab that was closed', async () => {
		await compact(1, { epoch: OLD, synced: true })
		await append(2, { epoch: OLD, offline: true })
		releaseClientIdsForWindow(win)

		expect(await cached(undefined, other)).toEqual([1, 2])
		// The server refuses the replaced document
		expect((await drop(OLD, other))?.data).toBe(true)
		expect(takeLostDrop(other)).toBe(true)
		expect(takeLostDrop(win)).toBe(false)
	})

	it('tells every stale tab that edits were lost, also after the next epoch synced', async () => {
		await compact(1, { epoch: OLD, synced: true })
		// One tab appends offline, another (the converting one) drops first
		await append(2, { epoch: OLD, offline: true })
		expect((await drop(OLD))?.data).toBe(true)
		// The tab that held the edits drops later and learns it too
		expect((await drop(OLD))?.data).toBe(true)
		await compact(5, { epoch: NEW, synced: true })
		expect((await drop(OLD))?.data).toBe(true)
	})

	it('and a new state sent at the same time leave the new state', async () => {
		for (const order of [
			[() => drop(OLD), () => compact(5, { epoch: NEW, synced: true })],
			[() => compact(5, { epoch: NEW, synced: true }), () => drop(OLD)]
		]) {
			stores.cache.clear()
			await compact(1, { epoch: OLD, synced: true })
			await Promise.all(order.map((write) => write()))
			expect(await cached(NEW)).toEqual([5])
			expect(await cached()).toEqual([5])
		}
	})
})

describe('an append answers whether the update was written', () => {
	it('true when it was, but not for a dropped epoch', async () => {
		expect((await append(1, { epoch: OLD }))?.data).toBe(true)
		await drop(OLD)
		expect((await append(2, { epoch: OLD }))?.data).toBe(false)
		expect((await append(3, { epoch: OLD, offline: true }))?.data).toBe(false)
	})

	it('false without a database', async () => {
		hasDb = false
		expect((await append(1))?.data).toBe(false)
		expect(stores.cache.size).toBe(0)
	})
})

it('a read tells whether the cache has unsynced edits', async () => {
	const dirty = async () => ((await send('read', {})) as { data: { dirty?: boolean } }).data.dirty
	expect(await dirty()).toBe(false)
	await append(1)
	expect(await dirty()).toBe(false)
	await append(2, { offline: true })
	expect(await dirty()).toBe(true)
})

describe('the mark of an edit', () => {
	const [A, B] = ['none:sent:a', 'none:sent:b-_1']
	const rows = () => [...stores.cache.keys()].filter((k) => k.includes(':sent:')).sort()
	const read = async (source = win) =>
		((await send('read', {}, source)) as { data: { dirty?: boolean; marks?: string[] } }).data

	it('counts as unsynced until that very edit is confirmed, by any tab', async () => {
		await append(1, { mark: A })
		await append(2, { mark: B })
		expect(isDirty()).toBe(false)
		expect(await read()).toMatchObject({ dirty: true, marks: [A, B] })
		expect(await getDirtyDocs()).toEqual(new Map([[DOC, 'quillo']]))

		await confirm([A])
		expect(rows()).toEqual([`${DOC}|${B}`])
		expect(await getDirtyDocIds()).toEqual(new Set([DOC]))
		await confirm([B], other)
		expect(await read()).toMatchObject({ dirty: false, marks: [] })
		expect(await getDirtyDocs()).toEqual(new Map())
		// No compact was needed
		expect(await cached()).toEqual([1, 2])
	})

	it('stays through every compact', async () => {
		await append(1, { mark: A })
		await append(2, { offline: true })
		await compact(3, { clearDirty: true })
		expect(rows()).toHaveLength(1)
		// The flag of an older app is another matter
		expect(isDirty()).toBe(false)
	})

	it('names its epoch', async () => {
		const [old, now] = [`${OLD}:sent:a`, `${NEW}:sent:a`]
		await append(1, { epoch: OLD, mark: old })
		await append(2, { epoch: NEW, mark: now })
		await confirm([now])
		expect(rows()).toEqual([`${DOC}|${old}`])
	})

	it('is written and removed in the order sent, however long it takes to encrypt', async () => {
		await Promise.all([append(SLOW, { mark: A }), confirm([A])])
		expect(rows()).toEqual([])
	})

	it('replaces the flag of older apps, which a read hands out as a mark too', async () => {
		await append(1, { offline: true, mark: A })
		expect(isDirty()).toBe(false)
		await append(2, { offline: true })
		expect(isDirty()).toBe(true)
		const { marks } = await read()
		expect(marks?.sort()).toEqual(['none:dirty', A])
		await confirm(marks ?? [])
		expect(await getDirtyDocs()).toEqual(new Map())
	})

	it('is lost with a drop, which reports it, also when it comes later', async () => {
		await append(1, { epoch: OLD, mark: `${OLD}:sent:a` })
		expect((await drop(OLD))?.data).toBe(true)
		expect(rows()).toEqual([])
		expect((await drop(NEW))?.data).toBe(false)
		await append(2, { epoch: NEW, mark: `${NEW}:sent:b` })
		expect((await drop(NEW))?.data).toBe(true)
	})

	it('is never one of a reader', async () => {
		await append(1, { mark: A }, reader)
		expect(rows()).toEqual([])
		expect(await read(reader)).toMatchObject({ dirty: false, marks: [] })
	})

	it.each([
		'',
		'none:dirty',
		'none:state',
		'none:log:a',
		'none:sent:',
		'none:sent:a:b',
		`${OLD}:sent:a`,
		'none:sent:a|b',
		'none:sent:a\n'
	])('is refused with an append when it is %j', async (mark) => {
		await send(
			'append',
			{ update: new Uint8Array([1]), clientId: 7, clock: 1, mark },
			win,
			mark === ''
		)
		expect(rows()).toEqual([])
		expect(await cached()).toEqual(mark === '' ? [1] : [])
	})

	it('that is none removes nothing', async () => {
		await compact(1, { synced: true })
		await append(2, { mark: A })
		await drop(OLD)
		const before = [...stores.cache.keys()]
		await confirm([
			...before.map((key) => key.slice(DOC.length + 1)).filter((m) => m !== A),
			`${DOC}|${A}`,
			'none:sent:',
			'none',
			''
		])
		expect([...stores.cache.keys()]).toEqual(before)
	})

	it('is not handed out while an update cannot be read, but the cache counts as dirty', async () => {
		await append(1, { mark: A })
		await append(UNREADABLE, { mark: B }, other)
		expect(await read()).toMatchObject({ dirty: true, marks: [] })
		expect(await cached()).toEqual([1])
		// Nor may a compact delete the one the app never got
		await compact(2)
		expect([...stores.cache.values()]).toContainEqual(new Uint8Array([UNREADABLE]))
		expect(rows()).toHaveLength(2)
	})
})

describe('the dirty documents', () => {
	it('come with the app that made the edits', async () => {
		await append(1)
		expect(await getDirtyDocs()).toEqual(new Map())
		await append(2, { offline: true })
		expect(await getDirtyDocs()).toEqual(new Map([[DOC, 'quillo']]))
		expect(await getDirtyDocIds()).toEqual(new Set([DOC]))
	})
})

describe('a dirty listener', () => {
	const changed = jest.fn()
	let off: () => void
	beforeEach(() => {
		changed.mockClear()
		off = onDirtyDocsChange(changed)
	})
	afterEach(() => off())

	it('hears of the first offline append only', async () => {
		await append(1)
		expect(changed).not.toHaveBeenCalled()
		await append(2, { offline: true })
		expect(changed).toHaveBeenCalledTimes(1)
		await append(3, { offline: true })
		await append(4)
		expect(changed).toHaveBeenCalledTimes(1)
	})

	it('hears of each mark, and of its removal', async () => {
		await append(1, { mark: 'none:sent:a' })
		await append(2, { mark: 'none:sent:b' })
		expect(changed).toHaveBeenCalledTimes(2)
		await confirm(['none:sent:a', 'none:sent:b'])
		await confirm(['none:sent:a'])
		expect(changed).toHaveBeenCalledTimes(3)
	})

	it('hears of a compact that clears the flag, not of one that leaves it', async () => {
		await append(1, { offline: true })
		changed.mockClear()
		await compact(2)
		expect(changed).not.toHaveBeenCalled()
		await compact(3, { synced: true, clearDirty: true })
		expect(changed).toHaveBeenCalledTimes(1)
		// Clean already
		await compact(4, { synced: true, clearDirty: true })
		expect(changed).toHaveBeenCalledTimes(1)
	})

	it('hears of the drop of a dirty cache only', async () => {
		await append(1, { epoch: OLD })
		await drop(OLD)
		expect(changed).not.toHaveBeenCalled()
		await append(2, { epoch: NEW, offline: true })
		changed.mockClear()
		await drop(NEW)
		expect(changed).toHaveBeenCalledTimes(1)
	})
})

describe('discardUnsynced', () => {
	const realLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
	let held: string[]
	const changed = jest.fn()
	let off: () => void
	beforeEach(async () => {
		held = []
		Object.defineProperty(navigator, 'locks', {
			configurable: true,
			value: { query: async () => ({ held: held.map((name) => ({ name })), pending: [] }) }
		})
		await compact(1, { epoch: NEW, synced: true })
		await append(2, { epoch: NEW, offline: true })
		changed.mockClear()
		off = onDirtyDocsChange(changed)
	})
	afterEach(() => {
		off()
		if (realLocks) Object.defineProperty(navigator, 'locks', realLocks)
		else Reflect.deleteProperty(navigator, 'locks')
	})

	it("deletes the writers' cache in every epoch, and nothing else", async () => {
		await append(3, { epoch: OLD, offline: true })
		await drop('gone-epoch-1')
		await compact(5, { epoch: NEW, synced: true }, reader)
		await append(6, { epoch: NEW, clientId: 8 }, reader)
		stores.cache.set(`${DOC}2|none:dirty`, true)
		stores.clientids.set(`${DOC}2:7`, 1)
		changed.mockClear()

		expect(await discardUnsynced(DOC)).toBe('done')
		expect(changed).toHaveBeenCalledTimes(1)
		expect([...stores.cache.keys()].filter((k) => !k.startsWith(`${DOC}#ro`)).sort()).toEqual([
			`${DOC}2|none:dirty`,
			`${DOC}|gone-epoch-1:gone`
		])
		expect([...stores.clientids.keys()].sort()).toEqual([`${DOC}#ro:8`, `${DOC}2:7`])
		expect(await cached(undefined, reader)).toEqual([5, 6])
	})

	it('refuses while a tab has the document open', async () => {
		held = [`yjs:${DOC}:7`]
		expect(await discardUnsynced(DOC)).toBe('open')
		expect(changed).not.toHaveBeenCalled()
		expect(await cached()).toEqual([1, 2])
		expect(isDirty(NEW)).toBe(true)

		held = [`yjs:${DOC}2:7`]
		expect(await discardUnsynced(DOC)).toBe('done')
	})

	it('fails without a database', async () => {
		hasDb = false
		await expect(discardUnsynced(DOC)).rejects.toThrow()
	})
})

describe('a reader', () => {
	const readerAppend = (byte: number, extra = {}) =>
		append(byte, { clientId: 8, ...extra }, reader)
	const readerCompact = (byte: number, extra = {}) => compact(byte, extra, reader)
	const readerDrop = (epoch: string) => drop(epoch, reader)
	const readerCached = () => cached(undefined, reader)

	it("has a cache of its own, apart from the writers'", async () => {
		await compact(1, { epoch: OLD, synced: true })
		await append(2, { epoch: OLD, offline: true })
		expect(await readerCached()).toEqual([])

		await readerCompact(5, { epoch: OLD, synced: true, clearDirty: true })
		await readerAppend(6, { epoch: OLD })
		expect(await readerCached()).toEqual([5, 6])
		expect(await cached(OLD)).toEqual([1, 2])

		// The writer's lost edits are not the reader's to report
		expect((await readerDrop(OLD))?.data).toBe(false)
		expect(await cached(OLD)).toEqual([1, 2])
		expect(isDirty(OLD)).toBe(true)
	})

	it('drops a replaced copy and stores the new one', async () => {
		await readerCompact(1, { epoch: OLD, synced: true })
		await readerDrop(OLD)
		expect(await readerCached()).toEqual([])
		await readerCompact(5, { epoch: NEW, synced: true })
		expect(await readerCached()).toEqual([5])
	})

	it('never marks a document dirty', async () => {
		await readerAppend(1, { offline: true })
		expect(await readerCached()).toEqual([1])
		expect([...stores.cache.keys()].filter((k) => k.endsWith(':dirty'))).toEqual([])
	})
})

// vim: ts=4
