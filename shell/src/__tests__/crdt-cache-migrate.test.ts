// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Shells up to 0.8.23 know no document epochs, so this one keeps its cache in a database of its own.
 * It copies theirs once, on create, so unsynced edits survive the update; and it wipes both.
 */

import { jest } from '@jest/globals'

import { closeDb, LEGACY_CRDT_DB as LEGACY, CRDT_DB as NEW } from '../../shared/idb.js'
import { PROTOCOL_VERSION } from '../../shared/sw-protocol.js'
import { setKeyLossReported } from '../auth/key-signal.js'
import { getAppTracker, resetAppTracker } from '../message-bus/app-tracker.js'
import type { ShellMessageBus } from '../message-bus/shell-bus.js'

const DOC = 'host.example:f1'
const win = { postMessage: () => {} } as unknown as Window

type Stores = Record<string, Map<string, unknown>>
type Range = { lower: string; upper: string }
type Request = { result?: unknown; onsuccess?: () => void }
type Disk = { version: number; stores: Stores }

/** What is stored, by database name; survives a "page load" (`reload`) */
const disks = new Map<string, Disk>()
let opened: string[] = []
let closed: string[] = []
let deleted: string[] = []
/** Runs before each request; a throw fails the request, and so aborts its transaction */
let onRequest: (op: string, db: string) => void
/** Opens and transactions run one after the other */
let queue: Promise<void> = Promise.resolve()

const copyOf = (stores: Stores): Stores =>
	Object.fromEntries(Object.entries(stores).map(([name, rows]) => [name, new Map(rows)]))

/** `run` executes the queued requests; `false` when the transaction was aborted and rolled back */
function transact(name: string, disk: Disk) {
	const requests: (() => void)[] = []
	let aborted = false
	const tx = {
		error: null as unknown,
		oncomplete: undefined as (() => void) | undefined,
		onabort: undefined as (() => void) | undefined,
		abort() {
			aborted = true
		},
		objectStore(store: string) {
			const request = (op: string, fn: (rows: Map<string, unknown>) => unknown) => {
				const req: Request = {}
				requests.push(() => {
					onRequest(op, name)
					req.result = fn(disk.stores[store])
					req.onsuccess?.()
				})
				return req
			}
			const keys = (rows: Map<string, unknown>, k?: string | Range) => {
				if (typeof k === 'string') return [k]
				const all = [...rows.keys()].sort()
				return k ? all.filter((key) => key >= k.lower && key <= k.upper) : all
			}
			const put = (value: unknown, key: string) =>
				request('put', (rows) => rows.set(key, value))
			return {
				put,
				add: put,
				get: (key: string) => request('get', (rows) => rows.get(key)),
				getAll: (k?: Range) =>
					request('getAll', (rows) => keys(rows, k).map((key) => rows.get(key))),
				getAllKeys: (k?: Range) => request('getAllKeys', (rows) => keys(rows, k)),
				delete: (k: string | Range) =>
					request('delete', (rows) => {
						for (const key of keys(rows, k)) rows.delete(key)
					}),
				clear: () => request('clear', (rows) => rows.clear())
			}
		}
	}
	const run = (): boolean => {
		const before = copyOf(disk.stores)
		try {
			// Also runs what a request's `onsuccess` adds
			for (const request of requests) {
				if (aborted) break
				request()
			}
		} catch (err) {
			tx.error = err
			aborted = true
		}
		if (aborted) {
			disk.stores = before
			tx.onabort?.()
		} else {
			tx.oncomplete?.()
		}
		return !aborted
	}
	return { tx, run }
}

const connect = (name: string, disk: Disk) => ({
	version: disk.version,
	objectStoreNames: { contains: (store: string) => Object.hasOwn(disk.stores, store) },
	createObjectStore(store: string) {
		disk.stores[store] = new Map()
	},
	transaction() {
		const { tx, run } = transact(name, disk)
		queue = queue.then(() => {
			run()
		})
		return tx
	},
	close() {
		closed.push(name)
	}
})

/** Without a version it opens the existing one; a lower version is not refused */
function open(name: string, version?: number) {
	opened.push(name)
	const request = {
		result: undefined as unknown,
		error: null as unknown,
		transaction: null as unknown,
		onupgradeneeded: undefined as ((evt: { oldVersion: number }) => void) | undefined,
		onsuccess: undefined as (() => void) | undefined,
		onerror: undefined as (() => void) | undefined
	}
	queue = queue.then(() => {
		const disk = disks.get(name) ?? { version: 0, stores: {} }
		const oldVersion = disk.version
		disk.version = Math.max(oldVersion, version ?? 1)
		request.result = connect(name, disk)
		if (disk.version > oldVersion) {
			disks.set(name, disk)
			const { tx, run } = transact(name, disk)
			request.transaction = tx
			request.onupgradeneeded?.({ oldVersion })
			if (!run()) {
				disk.version = oldVersion
				if (!oldVersion) disks.delete(name)
				request.error = tx.error ?? new Error('AbortError')
				request.onerror?.()
				return
			}
		}
		request.onsuccess?.()
	})
	return request
}

function deleteDatabase(name: string) {
	deleted.push(name)
	disks.delete(name)
	const request: Request = {}
	queueMicrotask(() => request.onsuccess?.())
	return request
}

const databases = async () => [...disks.keys()].map((name) => ({ name }))

const real = new Map<string, PropertyDescriptor | undefined>()
function stub(name: string, value: unknown) {
	if (!real.has(name)) real.set(name, Object.getOwnPropertyDescriptor(globalThis, name))
	Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
}

let swKey: string | null
jest.unstable_mockModule('../pwa/cookie.js', () => ({
	readSwKeyCookie: () => swKey,
	writeSwKeyCookie: (key: string) => {
		swKey = key
		return true
	}
}))
jest.unstable_mockModule('../cache/crypto.js', () => ({
	encryptBinary: async (data: Uint8Array) => data,
	decryptBinary: async (data: Uint8Array) => data
}))
// What the logout wipe clears besides the databases
jest.unstable_mockModule('../pwa.js', () => ({
	resetEncryptionState: async () => true,
	cleanupEncryptionCookie: () => {}
}))
jest.unstable_mockModule('../cache/index.js', () => ({
	clearCache: async () => {},
	getCachedFileByFileId: async () => undefined,
	resetKeyErrorState: () => {}
}))
jest.unstable_mockModule('../apps/messages/composer/drafts.js', () => ({ DRAFT_PREFIX: 'draft.' }))
jest.unstable_mockModule('../context/guest-document.js', () => ({ clearRefTokens: () => {} }))
jest.unstable_mockModule('../doc-schema/host-schemas-store.js', () => ({
	forgetHostSchemas: () => {}
}))
jest.unstable_mockModule('../message-bus/handlers/storage.js', () => ({
	closeAppStorage: () => {}
}))

const { getDirtyDocIds, initCrdtHandlers, migrateCacheRows } = await import(
	'../message-bus/handlers/crdt.js'
)
const { wipeLocalData } = await import('../auth/wipe-local-data.js')
const { assessKeyLoss, recoverFromKeyLoss } = await import('../auth/key-loss.js')

// The worker only registers its listeners on import
const swListeners = new Map<string, (evt: unknown) => void>()
stub('self', {
	addEventListener: (type: string, fn: (evt: unknown) => void) => swListeners.set(type, fn)
})
await import('../../sw/index.js')

async function resetWorkerKey() {
	const pending: Promise<unknown>[] = []
	swListeners.get('message')?.({
		data: { cloudillo: true, v: PROTOCOL_VERSION, type: 'sw:key.reset', id: 1 },
		waitUntil: (promise: Promise<unknown>) => pending.push(promise)
	})
	expect(pending).toHaveLength(1)
	await Promise.all(pending)
}

type Handler = (msg: unknown, source: unknown) => Promise<void>
let handlers: Map<string, Handler>
let response: { ok: boolean; data?: unknown } | undefined
let errors: ReturnType<typeof jest.spyOn>
let warnings: ReturnType<typeof jest.spyOn>

const bus = {
	on: (type: string, fn: Handler) => handlers.set(type, fn),
	getAppTracker,
	getApi: () => ({ idTag: 'home.example' }),
	sendResponse: (_w: unknown, _t: string, _id: number, ok: boolean, data?: unknown) => {
		response = { ok, data }
	}
} as unknown as ShellMessageBus

/** A page load with module state of its own, which a failed copy changes for good */
async function loadPage() {
	jest.resetModules()
	const page = await import('../message-bus/handlers/crdt.js')
	page.initCrdtHandlers(bus)
	return page
}

beforeEach(() => {
	closeDb(NEW)
	disks.clear()
	onRequest = () => {}
	swKey = 'key'
	// An assessment of a missing key runs only where a test asks for it
	setKeyLossReported(true)
	stub('indexedDB', { open, deleteDatabase, databases })
	stub('IDBKeyRange', { bound: (lower: string, upper: string) => ({ lower, upper }) })
	stub('localStorage', { getItem: () => null, removeItem: () => {} })
	stub('caches', { delete: async () => true })
	errors = jest.spyOn(console, 'error').mockImplementation(() => {})
	warnings = jest.spyOn(console, 'warn').mockImplementation(() => {})
	jest.spyOn(console, 'log').mockImplementation(() => {})

	handlers = new Map()
	resetAppTracker()
	const tracker = getAppTracker()
	tracker.registerApp({ window: win, appName: 'quillo', resId: DOC })
	tracker.markInitialized(win)
	initCrdtHandlers(bus)
	// `initCrdtHandlers` deletes even older databases
	opened = []
	closed = []
	deleted = []
})
afterEach(() => {
	jest.restoreAllMocks()
})
afterAll(() => {
	for (const [name, desc] of real) {
		if (desc) Object.defineProperty(globalThis, name, desc)
		else Reflect.deleteProperty(globalThis, name)
	}
})

async function send(op: string, payload: object = {}) {
	response = undefined
	await handlers.get(`crdt:cache.${op}.req`)?.(
		{ id: 1, payload: { docId: DOC, ...payload } },
		win
	)
	expect(response).toMatchObject({ ok: true })
	return response as { ok: boolean; data?: unknown } | undefined
}
const append = (byte: number) =>
	send('append', { update: new Uint8Array([byte]), clientId: 9, clock: byte })

/** The first byte of every cached update */
async function cached(epoch?: string) {
	const { data } = (await send('read', { epoch })) as { data: Uint8Array[] }
	return data.map((u) => u[0]).sort()
}

/** The legacy database as an old shell leaves it: a state, two updates, one of them offline */
function seedLegacy(version = 2, extra: [string, unknown][] = []): Disk {
	const disk: Disk = {
		version,
		stores: {
			cache: new Map<string, unknown>([
				[`${DOC}:state`, new Uint8Array([1])],
				[`${DOC}:log:aaaaaa`, new Uint8Array([2])],
				[`${DOC}:log:bbbbbb`, new Uint8Array([3])],
				[`${DOC}:dirty`, true],
				...extra
			]),
			clientids: new Map<string, unknown>([[`${DOC}:7`, 3]])
		}
	}
	disks.set(LEGACY, disk)
	return disk
}

/** The rows of `seedLegacy()` in the layout of the new database */
const migrated = new Map<string, unknown>([
	[`${DOC}|none:state`, new Uint8Array([1])],
	[`${DOC}|none:log:aaaaaa`, new Uint8Array([2])],
	[`${DOC}|none:log:bbbbbb`, new Uint8Array([3])],
	[`${DOC}|none:dirty`, true],
	[`${DOC}:epoch`, 'none']
])

/** The new database as another tab or an earlier page load leaves it */
function seedNew(): void {
	const cache = new Map<string, unknown>([
		[`${DOC}|none:state`, new Uint8Array([5])],
		[`${DOC}:epoch`, 'none']
	])
	disks.set(NEW, { version: 2, stores: { cache, clientids: new Map() } })
}
const times = (list: string[], name: string) => list.filter((n) => n === name).length
const reload = () => closeDb(NEW)

it('rows of the legacy database belong to epoch `none`', () => {
	const { cache } = seedLegacy(2, [
		// Readers have a cache, and so an epoch, of their own
		[`${DOC}#ro:state`, new Uint8Array([4])]
	]).stores
	expect(new Map(migrateCacheRows([...cache]))).toEqual(
		new Map([
			...migrated,
			[`${DOC}#ro|none:state`, new Uint8Array([4])],
			[`${DOC}#ro:epoch`, 'none']
		])
	)
})

describe('copy of the legacy database', () => {
	it('takes every cache row but no client ids, and leaves the legacy one as it was', async () => {
		const legacy = seedLegacy()
		const before = copyOf(legacy.stores)

		expect(await cached()).toEqual([1, 2, 3])
		expect(await getDirtyDocIds()).toEqual(new Set([DOC]))
		expect(disks.get(NEW)?.version).toBe(2)
		expect(disks.get(NEW)?.stores.cache).toEqual(migrated)
		expect(disks.get(NEW)?.stores.clientids.size).toBe(0)

		await append(4)
		expect(await cached()).toEqual([1, 2, 3, 4])
		expect(disks.get(LEGACY)).toBe(legacy)
		expect(legacy).toEqual({ version: 2, stores: before })
		// A connection left open would block the wipes
		expect(closed).toEqual([LEGACY])
		expect(errors).not.toHaveBeenCalled()
	})

	it('happens once: later writes of an old tab never show up', async () => {
		const legacy = seedLegacy()
		expect(await cached()).toEqual([1, 2, 3])

		legacy.stores.cache.set(`${DOC}:log:cccccc`, new Uint8Array([8]))
		expect(await cached()).toEqual([1, 2, 3])
		reload()
		expect(await cached()).toEqual([1, 2, 3])
		expect(times(opened, LEGACY)).toBe(1)
	})

	it('reads the legacy database once for parallel first calls', async () => {
		seedLegacy()
		const dirty = await Promise.all([getDirtyDocIds(), getDirtyDocIds(), getDirtyDocIds()])
		expect(dirty).toEqual([new Set([DOC]), new Set([DOC]), new Set([DOC])])
		expect(times(opened, LEGACY)).toBe(1)
		expect(times(opened, NEW)).toBe(1)
	})

	it('without indexedDB.databases() writes the rows only on create', async () => {
		stub('indexedDB', { open, deleteDatabase })
		const legacy = seedLegacy()
		expect(await cached()).toEqual([1, 2, 3])

		legacy.stores.cache.set(`${DOC}:log:cccccc`, new Uint8Array([8]))
		reload()
		expect(await cached()).toEqual([1, 2, 3])
		// Read again, as the shell cannot tell that the new one exists
		expect(times(opened, LEGACY)).toBe(2)
	})

	it('leaves a database alone that another tab created meanwhile', async () => {
		seedLegacy()
		onRequest = (op, db) => {
			if (op === 'getAll' && db === LEGACY) seedNew()
		}
		expect(await cached()).toEqual([5])
	})

	it('creates no legacy database where there is none', async () => {
		expect(await cached()).toEqual([])
		await append(4)
		expect(await cached()).toEqual([4])
		expect([...disks.keys()]).toEqual([NEW])
		expect(errors).not.toHaveBeenCalled()
	})

	it('works from version 3, which a development build may have left', async () => {
		const legacy = seedLegacy(3)
		expect(await cached('none')).toEqual([1, 2, 3])
		expect(await cached('epoch-1')).toEqual([])
		expect(legacy.version).toBe(3)
	})

	it('skips a version below 2, which had another key format', async () => {
		seedLegacy(1)
		expect(await cached()).toEqual([])
		expect(disks.get(NEW)?.stores.cache.size).toBe(0)
		expect(closed).toEqual([LEGACY])
	})

	it('counts unsynced edits not copied yet when the key is missing', async () => {
		seedLegacy()
		swKey = null
		expect(await getDirtyDocIds()).toEqual(new Set([DOC]))
	})
})

describe('a failing copy leaves the legacy database to the next page load', () => {
	it.each([
		['reading', 'getAll', LEGACY],
		['writing', 'put', NEW]
	])('when %s fails', async (_what, failingOp, failingDb) => {
		const legacy = seedLegacy()
		const before = copyOf(legacy.stores)
		onRequest = (op, db) => {
			if (op === failingOp && db === failingDb) throw new Error('disk failure')
		}
		let page = await loadPage()
		expect(await cached()).toEqual([])
		expect(disks.has(NEW)).toBe(false)
		expect(await page.getDirtyDocIds()).toEqual(new Set([DOC]))
		expect(errors).toHaveBeenCalledTimes(1)
		expect(warnings).not.toHaveBeenCalled()

		// Not retried in the same page: the cache would miss what came before
		onRequest = () => {}
		await append(4)
		expect(await cached()).toEqual([])
		expect(disks.has(NEW)).toBe(false)
		expect(legacy.stores).toEqual(before)
		// No connection is left open: it would block the wipes
		expect(times(closed, LEGACY)).toBe(times(opened, LEGACY))

		page = await loadPage()
		expect(await cached()).toEqual([1, 2, 3])
		expect(await page.getDirtyDocIds()).toEqual(new Set([DOC]))
		expect(disks.get(NEW)?.stores.cache).toEqual(migrated)
	})

	it('without indexedDB.databases() still opens the new one if it exists', async () => {
		stub('indexedDB', { open, deleteDatabase })
		seedLegacy()
		seedNew()
		onRequest = (op, db) => {
			if (op === 'getAll' && db === LEGACY) throw new Error('disk failure')
		}
		await loadPage()
		expect(await cached()).toEqual([5])
		await append(6)
		expect(await cached()).toEqual([5, 6])
		expect(errors).not.toHaveBeenCalled()
	})

	it('reports no unsynced edits when the legacy keys are not readable either', async () => {
		seedLegacy()
		onRequest = (_op, db) => {
			if (db === LEGACY) throw new Error('disk failure')
		}
		const page = await loadPage()
		expect(await page.getDirtyDocIds()).toEqual(new Set())
		expect(warnings).toHaveBeenCalledTimes(1)
	})
})

describe('both databases hold encrypted documents', () => {
	it.each([
		['the logout wipe', wipeLocalData],
		['the key-loss recovery', recoverFromKeyLoss],
		['the key reset of the worker', resetWorkerKey]
	])('%s deletes both, the legacy one first', async (_what, wipe) => {
		seedLegacy()
		await getDirtyDocIds()
		expect(disks.has(NEW)).toBe(true)

		await wipe()
		// The other way round, a reopen in between would copy the legacy one back
		expect(deleted.filter((name) => name === LEGACY || name === NEW)).toEqual([LEGACY, NEW])
		expect(disks.has(LEGACY)).toBe(false)
		expect(disks.has(NEW)).toBe(false)
	})

	it.each([LEGACY, NEW])('%s alone makes a missing key a key loss', async (name) => {
		disks.set(name, { version: 2, stores: { cache: new Map(), clientids: new Map() } })
		swKey = null
		expect(await assessKeyLoss()).toBeNull()
		expect(deleted).toContain(name)
		expect(swKey).not.toBeNull()
	})

	it('no database is a first visit, not a key loss', async () => {
		swKey = null
		expect(await assessKeyLoss()).toBeNull()
		expect(deleted).toEqual([])
		expect(swKey).toBeNull()
	})

	it('unsynced edits in the legacy one alone stop the silent recovery', async () => {
		seedLegacy()
		swKey = null
		expect(await assessKeyLoss()).toEqual({ dirtyDocs: [{ docId: DOC, name: 'f1' }] })
		expect(deleted).toEqual([])
	})
})

// vim: ts=4
