// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * CRDT Message Handlers for Shell
 *
 * Manages Yjs clientId reuse and encrypted document cache in a unified
 * IndexedDB database (`cloudillo-crdt-2`).
 *
 * Architecture:
 * - Per-document clientId records with clocks
 * - Web Locks ensure no two tabs use the same clientId for the same document
 * - Encrypted CRDT update logs for offline persistence, per document epoch (see `epochRows`)
 * - Apps communicate via the message bus (untrusted ones run in opaque-origin iframes)
 */

import type {
	CrdtCacheAppendReq,
	CrdtCacheCompactReq,
	CrdtCacheConfirmReq,
	CrdtCacheData,
	CrdtCacheDropReq,
	CrdtCacheReadReq,
	CrdtClientIdReq
} from '@cloudillo/core'

import { CRDT_DB, databaseExists, LEGACY_CRDT_DB, openDb, openedDb } from '../../../shared/idb.js'
import { reportKeyUnavailable } from '../../auth/key-signal.js'
import { decryptBinary, encryptBinary } from '../../cache/crypto.js'
import { readSwKeyCookie } from '../../pwa/cookie.js'
import { hadEncryptedData } from '../../pwa/encrypted-data-flag.js'
import type { ShellMessageBus } from '../shell-bus.js'
import { idTagFromResId } from './resId.js'

// ============================================
// CONSTANTS
// ============================================

const DB_NAME = CRDT_DB
const DB_VERSION = 2
const CLIENTIDS_STORE = 'clientids'
const CACHE_STORE = 'cache'

// Old database names to clean up
const OLD_DB_NAMES = ['cloudillo-yjs-clientids', 'cloudillo-crdt-cache']

// ============================================
// WEB LOCK HELPERS
// ============================================

interface AcquiredLock {
	release: () => void
}

/**
 * Try to acquire an exclusive Web Lock without blocking.
 * Returns { release } if acquired, or null if the lock is held by another context.
 */
function tryAcquireLock(name: string): Promise<AcquiredLock | null> {
	if (!navigator.locks) return Promise.resolve(null)

	return new Promise((resolveAcquire) => {
		navigator.locks.request(name, { ifAvailable: true }, (lock) => {
			if (!lock) {
				resolveAcquire(null)
				return undefined
			}
			return new Promise<void>((resolveHold) => {
				resolveAcquire({ release: () => resolveHold(undefined) })
			})
		})
	})
}

// ============================================
// UNIFIED INDEXEDDB
// ============================================

let warnedNewer = false

/**
 * `null` when a newer shell has already upgraded the database, as after a rollback: this one then
 * works without local persistence, instead of failing every document.
 */
async function unlessNewer(open: Promise<IDBDatabase | null>): Promise<IDBDatabase | null> {
	try {
		return await open
	} catch (err) {
		if ((err as Error | null)?.name !== 'VersionError') throw err
		if (!warnedNewer) {
			warnedNewer = true
			console.warn('[CRDT] The local database is from a newer version; working without it')
		}
		return null
	}
}

/**
 * Read the `cache` store of the legacy database, or `none` if it does not exist. `read` places its
 * requests, and returns what gives their result once the transaction is done.
 */
async function readLegacy<T>(none: T, read: (store: IDBObjectStore) => () => T): Promise<T> {
	const legacy = await new Promise<IDBDatabase | null>((resolve, reject) => {
		// No version: any existing one will do
		const request = indexedDB.open(LEGACY_CRDT_DB)
		let missing = false
		request.onupgradeneeded = () => {
			// It did not exist: abort, or an empty one stays behind
			missing = true
			request.transaction?.abort()
		}
		request.onsuccess = () => resolve(request.result)
		request.onerror = () => (missing ? resolve(null) : reject(request.error))
	})
	if (!legacy) return none
	try {
		// v1 had another key format; v2 cleared it too
		if (legacy.version < 2) return none
		return await new Promise<T>((resolve, reject) => {
			const tx = legacy.transaction(CACHE_STORE, 'readonly')
			const result = read(tx.objectStore(CACHE_STORE))
			tx.oncomplete = () => resolve(result())
			tx.onabort = () => reject(tx.error)
		})
	} finally {
		legacy.close()
	}
}

/**
 * Every `cache` row of the legacy database. The values are copied encrypted, so no key is needed.
 * Its `clientids` stay behind: a rolled-back shell would continue the same Yjs clientId from an old
 * clock, and produce different content under the same ids.
 */
const readLegacyCache = () =>
	readLegacy<[IDBValidKey, unknown][]>([], (store) => {
		const keys = store.getAllKeys()
		const values = store.getAll()
		return () => keys.result.map((key, i) => [key, values.result[i]])
	})

const readLegacyKeys = () =>
	readLegacy<IDBValidKey[]>([], (store) => {
		const keys = store.getAllKeys()
		return () => keys.result
	})

/**
 * Map the `cache` rows of the legacy database (`<docId>:state`, `:log:*`, `:dirty`), which knows no
 * epochs, to the current layout.
 */
export function migrateCacheRows(rows: [IDBValidKey, unknown][]): [string, unknown][] {
	const migrated = new Map<string, unknown>()
	for (const [key, value] of rows) {
		// Greedy: a file id may hold a `:` too
		const match = /^(.+):(state|dirty|log:[^:]+)$/.exec(String(key))
		if (!match) continue
		const [, docId, row] = match
		migrated.set(`${epochRows(docId, NO_EPOCH)}:${row}`, value)
		migrated.set(`${docId}:epoch`, NO_EPOCH)
	}
	return [...migrated]
}

/**
 * The legacy database could not be copied, so this page works without local persistence. Not
 * retried before the next page load: a cache started mid-session has a gap in its log.
 */
let copyFailed = false

/**
 * Open the database; when that creates it, with the rows of the legacy one. Those are read before,
 * as a versionchange transaction cannot wait for another database. `null` when the copy fails: the
 * database is not created then, as its existence would strand the unsynced edits of the legacy one.
 */
async function openWithLegacyCopy(): Promise<IDBDatabase | null> {
	let rows: [string, unknown][] = []
	let readError: unknown
	// `'unknown'` reads them at every page load, in vain once the database exists
	if ((await databaseExists(DB_NAME)) !== true) {
		try {
			rows = migrateCacheRows(await readLegacyCache())
		} catch (err) {
			readError = err ?? new Error('Legacy database not readable')
		}
	}

	let copying = false
	try {
		return await openDb(DB_NAME, DB_VERSION, (database, oldVersion, tx) => {
			// Not so if another tab has created it since the check
			copying = oldVersion === 0 && (!!readError || rows.length > 0)
			if (copying && readError) {
				tx.abort()
				return
			}
			if (!database.objectStoreNames.contains(CLIENTIDS_STORE)) {
				database.createObjectStore(CLIENTIDS_STORE)
			}
			if (!database.objectStoreNames.contains(CACHE_STORE)) {
				database.createObjectStore(CACHE_STORE)
			}
			if (!copying) return
			const cache = tx.objectStore(CACHE_STORE)
			for (const [key, value] of rows) cache.put(value, key)
		})
	} catch (err) {
		if (!copying) throw err
		// The failed versionchange transaction has rolled the create back
		copyFailed = true
		console.error(
			'[CRDT] Could not copy the legacy database; no local cache until the next page load:',
			readError ?? err
		)
		return null
	}
}

/** Shared by parallel callers, so they read the legacy database once; dropped when settled */
let opening: Promise<IDBDatabase | null> | undefined

async function openDB(): Promise<IDBDatabase | null> {
	if (copyFailed) return null
	const open = opening ?? openedDb(DB_NAME)
	// May still be pending, and reject
	if (open) return unlessNewer(open)

	// Local persistence is optional — it only enables offline support. Without an
	// encryption key, return null so callers can degrade (random clientId, no cache
	// reads/writes) and keep working over the WebSocket. Creating the IDB is skipped
	// too, so a pre-auth visit leaves no empty database behind.
	if (!readSwKeyCookie()) {
		// `'unknown'` means the browser has no `indexedDB.databases()`; the
		// localStorage flag is the only remaining evidence of prior writes.
		// The legacy one counts too: it may hold unsynced edits not yet copied.
		const exists = [await databaseExists(DB_NAME), await databaseExists(LEGACY_CRDT_DB)]
		const dbExists = exists.includes(true) || (exists.includes('unknown') && hadEncryptedData())
		if (!dbExists) return null
		// Cookie lost but the DB exists on disk — open it anyway so the dirty
		// markers stay readable, and let the key-loss assessment decide whether
		// anything is actually at risk. Encrypt/decrypt fail individually.
		reportKeyUnavailable()
	}

	opening ??= openWithLegacyCopy().finally(() => {
		opening = undefined
	})
	return unlessNewer(opening)
}

// ============================================
// CLIENT ID MANAGEMENT
// ============================================

function randomClientId(): number {
	const arr = new Uint32Array(1)
	crypto.getRandomValues(arr)
	return arr[0] || 1
}

// Map: appWindow → Map<docId, release function>
const allocations = new Map<Window, Map<string, () => void>>()

function trackAllocation(appWindow: Window, docId: string, release: () => void): void {
	let windowMap = allocations.get(appWindow)
	if (!windowMap) {
		windowMap = new Map()
		allocations.set(appWindow, windowMap)
	}
	const prev = windowMap.get(docId)
	if (prev) prev()
	windowMap.set(docId, release)
}

/**
 * Release all clientId locks held by a specific app window, and forget which log rows it knows.
 * Called when the MicrofrontendContainer unmounts.
 */
export function releaseClientIdsForWindow(appWindow: Window): void {
	// A closing compact that arrives after this deletes no log row: they are redundant, not lost
	knownKeys.delete(appWindow)
	const windowMap = allocations.get(appWindow)
	if (!windowMap) return

	for (const [, release] of windowMap) {
		release()
	}
	allocations.delete(appWindow)
}

async function allocateClientId(appWindow: Window, docId: string): Promise<number> {
	const database = await openDB()
	// No local persistence — return a random clientId, no reuse, no lock.
	if (!database) return randomClientId()

	// Query all clientId records for this docId
	const keys = await new Promise<string[]>((resolve, reject) => {
		const tx = database.transaction(CLIENTIDS_STORE, 'readonly')
		const store = tx.objectStore(CLIENTIDS_STORE)
		const range = IDBKeyRange.bound(`${docId}:`, `${docId}:\uffff`)
		const request = store.getAllKeys(range)
		request.onsuccess = () => resolve(request.result as string[])
		request.onerror = () => reject(request.error)
	})

	// Try to lock each existing clientId
	for (const key of keys) {
		const clientId = Number(key.slice(docId.length + 1))
		if (!clientId) continue
		const lock = await tryAcquireLock(`yjs:${docId}:${clientId}`)
		if (lock) {
			trackAllocation(appWindow, docId, lock.release)
			return clientId
		}
	}

	// All locked or none exist — create new
	const newClientId = randomClientId()

	// Acquire lock BEFORE writing to IDB to prevent another tab from
	// finding and locking the same clientId between write and lock.
	const lock = await tryAcquireLock(`yjs:${docId}:${newClientId}`)
	if (lock) {
		await new Promise<void>((resolve, reject) => {
			const tx = database.transaction(CLIENTIDS_STORE, 'readwrite')
			const store = tx.objectStore(CLIENTIDS_STORE)
			const request = store.put(0, `${docId}:${newClientId}`)
			request.onsuccess = () => resolve()
			request.onerror = () => reject(request.error)
		})
		trackAllocation(appWindow, docId, lock.release)
	}
	return newClientId
}

// ============================================
// CACHE OPERATIONS
// ============================================

function randomBase64url(len: number): string {
	const bytes = crypto.getRandomValues(new Uint8Array(len))
	let s = ''
	for (const b of bytes) {
		s += 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[b & 63]
	}
	return s
}

/** Epoch of a document without one */
const NO_EPOCH = 'none'

/**
 * A document replaced by its converted copy gets a new epoch, and each epoch has cache rows of its
 * own: a tab that still holds the replaced document can neither damage the new one's cache nor be
 * refused by it.
 *
 * - `<docId>:epoch`: the epoch a cold open reads, as the app learns it only from the document
 * - `<docId>|<epoch>:log:<random>`: an update, or the whole document as a compact wrote it. Rows
 *   are only added and deleted, never overwritten: two tabs may compact at once, and neither has
 *   the other's edits
 * - `<docId>|<epoch>:state`: the document as older shells wrote it; the next compact replaces it
 * - `<docId>|<epoch>:sent:<id>`: the mark of one edit, written with it and named by the app. Only
 *   the server's confirmation of that very edit removes it, so a compact never does. The value is
 *   the bus name of the app that made the edit, or `true` when that is not known
 * - `<docId>|<epoch>:dirty`: one flag for all unsynced edits of apps that know no marks. Same value
 * - `<docId>|<epoch>:gone`: replaced on the server, so dropped; `true` if unsynced edits were lost
 *
 * An app names a mark by what follows the `|`: `<epoch>:sent:<id>`, or `<epoch>:dirty`.
 *
 * This is the `<docId>|<epoch>` part. No file id, id tag or epoch holds a `|` (`FILE_ID_RE` and
 * `ID_TAG_RE` in `libs/types/src/types.ts`, `docEpoch` in `libs/crdt/src/crdt-persistence.ts`).
 */
function epochRows(docId: string, epoch: string): string {
	return `${docId}|${epoch}`
}

function logRange(rows: string): IDBKeyRange {
	return IDBKeyRange.bound(`${rows}:log:`, `${rows}:log:\uffff`)
}

function sentRange(rows: string): IDBKeyRange {
	return IDBKeyRange.bound(`${rows}:sent:`, `${rows}:sent:\uffff`)
}

/** An app may be untrusted, so a mark from it must not reach any other row */
const MARK_RE = /^[A-Za-z0-9_-]+:(sent:[A-Za-z0-9_-]+|dirty)$/

/**
 * The row keys each app window got from a read or wrote itself, by `epochRows()`: the state it
 * sends covers these, so its compact deletes them and no others. A relaying host frame is one
 * window.
 *
 * Per window, not per compact. When two compacts of a window overlap, the first also deletes
 * what only the second one's read returned; the second then writes it. Lost if that one never
 * comes: so `CrdtPersistence` runs one at a time. Older apps, and two embeds of one document in the
 * same host, can still overlap.
 */
const knownKeys = new WeakMap<Window, Map<string, Set<string>>>()

function keysOf(appWindow: Window, rows: string): Set<string> {
	let byRows = knownKeys.get(appWindow)
	if (!byRows) {
		byRows = new Map()
		knownKeys.set(appWindow, byRows)
	}
	let keys = byRows.get(rows)
	if (!keys) {
		keys = new Set()
		byRows.set(rows, keys)
	}
	return keys
}

/**
 * Run `fn` with the epoch a cold open of the document reads, in one transaction: another tab may
 * change it between two. `fn` must stay synchronous. Resolves once the transaction is committed.
 */
function withCache(
	database: IDBDatabase,
	docId: string,
	mode: IDBTransactionMode,
	fn: (cache: IDBObjectStore, current: string | undefined, tx: IDBTransaction) => void
): Promise<void> {
	return new Promise((resolve, reject) => {
		const tx = database.transaction([CACHE_STORE, CLIENTIDS_STORE], mode)
		const cache = tx.objectStore(CACHE_STORE)
		const epochReq = cache.get(`${docId}:epoch`)
		epochReq.onsuccess = () => {
			fn(cache, epochReq.result as string | undefined, tx)
		}
		tx.oncomplete = () => resolve()
		// Not `onerror`: `tx.error` is still null when a failed request bubbles up to it
		tx.onabort = () => reject(tx.error)
	})
}

/** `withCache` for a write of `epoch`, with its `:gone` value too: `undefined` unless dropped */
function writeEpoch(
	database: IDBDatabase,
	docId: string,
	epoch: string,
	fn: (
		cache: IDBObjectStore,
		gone: boolean | undefined,
		current: string | undefined,
		tx: IDBTransaction
	) => void
): Promise<void> {
	return withCache(database, docId, 'readwrite', (cache, current, tx) => {
		const goneReq = cache.get(`${epochRows(docId, epoch)}:gone`)
		goneReq.onsuccess = () => fn(cache, goneReq.result as boolean | undefined, current, tx)
	})
}

/** Set the flag `key` (`:dirty` or `:sent:`) to `dirty`, or clear it with `false`; `changed` runs
 *  only if it was not set, or not clear, before. */
function setFlag(cache: IDBObjectStore, key: string, dirty: string | boolean, changed: () => void) {
	const req = cache.get(key)
	req.onsuccess = () => {
		if (!!req.result === !!dirty) return
		if (dirty) cache.put(dirty, key)
		else cache.delete(key)
		changed()
	}
}

/** Log an update; resolves whether it was written. To a dropped epoch only the loss of an unsynced
 *  edit is noted. `unsynced`: the mark of the edit, or `<epoch>:dirty` for one of an older app.
 *  `appName`: the app of the document, kept with it. */
async function cacheAppend(
	appWindow: Window,
	docId: string,
	update: Uint8Array,
	clientId: number,
	clock: number,
	unsynced: string | undefined,
	epoch = NO_EPOCH,
	appName?: string
): Promise<boolean> {
	const database = await openDB()
	// No local persistence: only WebSocket sync delivers it.
	if (!database) return false

	const encrypted = await encryptBinary(update)
	if (!encrypted) throw new Error('Encryption unavailable')

	const rows = epochRows(docId, epoch)
	// Retry with a new random key on collision (add() throws ConstraintError on duplicate)
	for (let attempt = 0; attempt < 3; attempt++) {
		const key = `${rows}:log:${randomBase64url(6)}`
		let logged = false
		let flagged = false
		try {
			await writeEpoch(database, docId, epoch, (cache, gone, current, tx) => {
				if (gone !== undefined) {
					// Neither the cache nor the server has this edit
					if (unsynced) cache.put(true, `${rows}:gone`)
					return
				}
				cache.add(encrypted, key)
				logged = true
				tx.objectStore(CLIENTIDS_STORE).put(clock, `${docId}:${clientId}`)
				if (current === undefined) cache.put(epoch, `${docId}:epoch`)
				// In the same transaction: an edit is never in the log without its mark
				if (unsynced) {
					setFlag(cache, epochRows(docId, unsynced), appName ?? true, () => {
						flagged = true
					})
				}
			})
			if (flagged) notifyDirtyDocs()
			if (logged) keysOf(appWindow, rows).add(key)
			return logged
		} catch (err) {
			if (err instanceof DOMException && err.name === 'ConstraintError' && attempt < 2) {
				continue
			}
			throw err
		}
	}
	return false
}

/** The rows of `epoch`; without one, those of the epoch a cold open reads, if there is any. */
async function cacheRead(appWindow: Window, docId: string, epoch?: string): Promise<CrdtCacheData> {
	const database = await openDB()
	const results: CrdtCacheData = []
	results.marks = []
	// No local persistence — nothing cached to read.
	if (!database) return results

	// Everything in one transaction, so that the marks belong to these updates
	let rows = ''
	const updates: [key: string, value: ArrayBuffer][] = []
	const markKeys: string[] = []
	await withCache(database, docId, 'readonly', (cache, current) => {
		const from = epoch ?? current
		if (from === undefined) return
		rows = epochRows(docId, from)
		const stateReq = cache.get(`${rows}:state`)
		stateReq.onsuccess = () => {
			if (stateReq.result) updates.push([`${rows}:state`, stateReq.result])
		}
		const keysReq = cache.getAllKeys(logRange(rows))
		const logReq = cache.getAll(logRange(rows))
		logReq.onsuccess = () => {
			const values = logReq.result as ArrayBuffer[]
			for (const [i, value] of values.entries()) {
				updates.push([keysReq.result[i] as string, value])
			}
		}
		const dirtyReq = cache.get(`${rows}:dirty`)
		dirtyReq.onsuccess = () => {
			if (dirtyReq.result) markKeys.push(`${rows}:dirty`)
		}
		const sentReq = cache.getAllKeys(sentRange(rows))
		sentReq.onsuccess = () => {
			// Not a spread: too many arguments throw, and nothing limits the number of marks
			for (const key of sentReq.result) markKeys.push(key as string)
		}
	})

	let unreadable = false
	for (const [key, value] of updates) {
		const update = await decryptBinary(value)
		// The app never gets an unreadable one, so its compact must not delete it
		if (!update) {
			unreadable = true
			continue
		}
		results.push(update)
		keysOf(appWindow, rows).add(key)
	}

	results.dirty = unreadable || markKeys.length > 0
	// Any of the marks may stand for an unreadable edit, which the app could not send
	if (!unreadable) results.marks = markKeys.map((key) => key.slice(docId.length + 1))
	return results
}

/**
 * Replace the rows of `epoch` that `appWindow` knows with `state`, unless the epoch was dropped.
 * What another tab logged or compacted since the window's last read stays. Never touches the rows
 * of another epoch, as a tab may still hold a document the server has replaced since. `synced`: the
 * first compact after the tab's server sync, from which on a cold open reads this epoch.
 *
 * Such a compact of a replaced epoch may arrive late, before any drop, and point `:epoch` back.
 * That heals itself: the server refuses the next open (4410), which drops the epoch and loads
 * again. The rows of the new epoch are untouched.
 *
 * `clearDirty`, of apps that know no marks, clears the dirty flag only. The marks stay: they are
 * for the app that confirms them.
 */
async function cacheCompact(
	appWindow: Window,
	docId: string,
	state: Uint8Array,
	clearDirty?: boolean,
	epoch = NO_EPOCH,
	synced = false
): Promise<void> {
	const database = await openDB()
	// No local persistence — nothing to compact.
	if (!database) return

	const encrypted = await encryptBinary(state)
	if (!encrypted) throw new Error('Encryption unavailable')

	const rows = epochRows(docId, epoch)
	const known = keysOf(appWindow, rows)
	// A read may add keys meanwhile, which `state` does not cover
	const covered = new Set(known)
	const added = `${rows}:log:${randomBase64url(6)}`
	let written = false
	let cleared = false
	await writeEpoch(database, docId, epoch, (cache, gone, current) => {
		if (gone !== undefined) return
		// Fails on a key that exists, as rare as that is: the next compact tries again
		cache.add(encrypted, added)
		written = true
		const stateReq = cache.getAllKeys(`${rows}:state`)
		const keysReq = cache.getAllKeys(logRange(rows))
		keysReq.onsuccess = () => {
			let left = false
			for (const key of [...stateReq.result, ...keysReq.result] as string[]) {
				if (key === added) continue
				if (covered.has(key)) cache.delete(key)
				else left = true
			}
			// Post-sync recompact. A row that is left may be another tab's unsynced edit: the flag
			// then stays until a compact covers it, rather than that edit getting lost unreported.
			if (clearDirty && !left) {
				setFlag(cache, `${rows}:dirty`, false, () => {
					cleared = true
				})
			}
		}
		// Older apps never send `synced`: without a pointer no cold open would find their state
		if (synced || current === undefined) cache.put(epoch, `${docId}:epoch`)
	})
	// Only now: after a failed write the next compact must still delete them
	for (const key of covered) known.delete(key)
	if (written) known.add(added)
	if (cleared) notifyDirtyDocs()
}

/**
 * Drop `epoch`, which the server has replaced: the only thing that removes an epoch's rows.
 * Resolves `true` when edits of it that the server never received were lost, with this drop or
 * since an earlier one. `:gone` keeps that, so every stale tab that drops learns it.
 */
async function cacheDrop(docId: string, epoch = NO_EPOCH): Promise<boolean> {
	const database = await openDB()
	if (!database) return false

	const rows = epochRows(docId, epoch)
	let lost = false
	let cleared = false
	await writeEpoch(database, docId, epoch, (cache, gone, current) => {
		// Requests run in order: these read the flags before they are deleted
		const dirtyReq = cache.get(`${rows}:dirty`)
		const sentReq = cache.getAllKeys(sentRange(rows))
		sentReq.onsuccess = () => {
			cleared = !!dirtyReq.result || sentReq.result.length > 0
			lost = gone || cleared
			cache.put(lost, `${rows}:gone`)
		}
		cache.delete(`${rows}:state`)
		cache.delete(logRange(rows))
		cache.delete(`${rows}:dirty`)
		cache.delete(sentRange(rows))
		if (current === epoch) cache.delete(`${docId}:epoch`)
	})
	if (cleared) notifyDirtyDocs()
	return lost
}

/** The server has the edits with these marks: delete those, and no others. */
async function cacheConfirm(docId: string, marks: string[]): Promise<void> {
	const database = await openDB()
	if (!database) return

	let cleared = false
	await withCache(database, docId, 'readwrite', (cache) => {
		for (const mark of marks) {
			if (!MARK_RE.test(mark)) continue
			setFlag(cache, epochRows(docId, mark), false, () => {
				cleared = true
			})
		}
	})
	if (cleared) notifyDirtyDocs()
}

/** The last write of each cache key, while it runs */
const writes = new Map<string, Promise<unknown>>()

/**
 * Run `write` after the earlier ones of the same cache: they encrypt before their transaction, so a
 * small append could overtake the compact sent before it, which then deletes it. Orders the writes
 * of this page only.
 */
function inOrder<T>(key: string, write: () => Promise<T>): Promise<T> {
	const result = (writes.get(key) ?? Promise.resolve()).then(write)
	// A failed write must not stop the next one
	const settled = result
		.catch(() => {})
		.then(() => {
			if (writes.get(key) === settled) writes.delete(key)
		})
	writes.set(key, settled)
	return result
}

// ============================================
// DIRTY FLAG QUERIES
// ============================================

const dirtyListeners = new Set<() => void>()

function notifyDirtyDocs(): void {
	for (const cb of dirtyListeners) cb()
}

/** Runs `cb` after this page, not another tab, set or cleared a dirty flag or mark */
export function onDirtyDocsChange(cb: () => void): () => void {
	dirtyListeners.add(cb)
	return () => {
		dirtyListeners.delete(cb)
	}
}

/** The docId of a `<docId>|<epoch>:dirty` or `…:sent:<id>` key, or of `<docId>:dirty` in the legacy
 *  database; `undefined` for any other key */
function dirtyDocId(key: IDBValidKey): string | undefined {
	return /^([^|]+)(?:\|[^|:]*:sent:[^|:]+|(?:\|[^|:]*)?:dirty)$/.exec(String(key))?.[1]
}

/**
 * The documents with unsynced local edits: docId (`<ownerTag>:<fileId>`) → bus name of the app that
 * made them, `undefined` when that is not known.
 */
export async function getDirtyDocs(): Promise<Map<string, string | undefined>> {
	const dirty = new Map<string, string | undefined>()
	const add = (key: IDBValidKey, value?: unknown) => {
		const docId = dirtyDocId(key)
		if (docId === undefined) return
		dirty.set(docId, typeof value === 'string' ? value : dirty.get(docId))
	}
	const isDirtyKey = (key: IDBValidKey) => dirtyDocId(key) !== undefined
	try {
		const database = await openDB()
		if (database) {
			await new Promise<void>((resolve, reject) => {
				const tx = database.transaction(CACHE_STORE, 'readonly')
				const store = tx.objectStore(CACHE_STORE)
				const keysReq = store.getAllKeys()
				keysReq.onsuccess = () => {
					// Not `getAll()`: that would load every cached document
					for (const key of keysReq.result.filter(isDirtyKey)) {
						const req = store.get(key)
						req.onsuccess = () => add(key, req.result)
					}
				}
				tx.oncomplete = () => resolve()
				tx.onabort = () => reject(tx.error)
			})
		} else if (copyFailed) {
			// Unsynced edits not copied yet are still there
			for (const key of (await readLegacyKeys()).filter(isDirtyKey)) add(key)
		}
	} catch (err) {
		console.warn('[CRDT] Could not list the documents with unsynced edits:', err)
	}
	return dirty
}

/** The ids of the documents with unsynced local edits */
export async function getDirtyDocIds(): Promise<Set<string>> {
	return new Set((await getDirtyDocs()).keys())
}

/**
 * Delete the writers' cache of a document in every epoch, with its unsynced edits: the way out when
 * those can never be sent. `'open'` when a tab has the document open: what that logs later would
 * leave a cache with a gap.
 */
export async function discardUnsynced(docId: string): Promise<'done' | 'open'> {
	const database = await openDB()
	if (!database) throw new Error('No local database')

	return inOrder(docId, async () => {
		const { held = [] } = (await navigator.locks?.query?.()) ?? {}
		if (held.some((lock) => lock.name?.startsWith(`yjs:${docId}:`))) return 'open'

		await withCache(database, docId, 'readwrite', (cache, _current, tx) => {
			const keysReq = cache.getAllKeys(IDBKeyRange.bound(`${docId}|`, `${docId}|\uffff`))
			keysReq.onsuccess = () => {
				for (const key of keysReq.result as string[]) {
					// Still stops the late writes of a replaced copy
					if (!key.endsWith(':gone')) cache.delete(key)
				}
			}
			cache.delete(`${docId}:epoch`)
			// A client id must not be reused: the server may have got some of its discarded edits
			tx.objectStore(CLIENTIDS_STORE).delete(
				IDBKeyRange.bound(`${docId}:`, `${docId}:\uffff`)
			)
		})
		notifyDirtyDocs()
		return 'done'
	})
}

// ============================================
// OLD DATABASE CLEANUP
// ============================================

function deleteOldDatabases(): void {
	for (const name of OLD_DB_NAMES) {
		const req = indexedDB.deleteDatabase(name)
		req.onerror = () => {} // Intentionally ignored
	}
}

// ============================================
// MESSAGE HANDLERS
// ============================================

/**
 * The key of the sender's cache of `docId`, `undefined` when it may not use one. The cache holds
 * the document in clear text for any app that can name it: so only its own document or, relayed,
 * the one of the embed instance the relay stamped (`relayedFrom`). A relayed request without the
 * stamp (an embed in an embed, or a forged one) is refused: nested that deep there is no cache.
 *
 * Callers without write access (for an embed, by its token) share a cache of their own. Writers
 * merge theirs upstream, so a reader, or a host forging a read-only embed's request, must not be
 * able to drop or poison it. Nor do readers fall back to it: they could not drop a stale copy.
 */
function cacheKey(
	bus: ShellMessageBus,
	source: MessageEventSource | null,
	msg: { relayed?: boolean; relayedFrom?: string; payload: { docId: string } }
): string | undefined {
	const connection = bus.getAppTracker().validateSource(source, true)
	if (!connection) return undefined
	const { docId } = msg.payload
	let owned = docId === connection.resId
	let access: string | undefined = connection.access
	if (msg.relayed) {
		const via = msg.relayedFrom
			? bus.getAppTracker().getEmbedToken(source as Window, msg.relayedFrom)
			: undefined
		// The node an embed lives on, derived as in `embed:open.req`
		const owner = idTagFromResId(connection.resId) || connection.idTag || bus.getApi()?.idTag
		owned = !!via && docId === `${owner}:${via.fileId}`
		access = via?.access
	}
	if (!owned) {
		console.warn('[CRDT] Refused cache access to a foreign document:', docId)
		return undefined
	}
	return access === 'write' ? docId : `${docId}${READER_SUFFIX}`
}

/** No file id holds a `#`, so the key ranges of the writers' cache leave these keys out */
const READER_SUFFIX = '#ro'

const NOT_ALLOWED = 'Not allowed'

/** Frames whose last cache drop lost unsynced edits: the shell's own record, so an app cannot make
 *  the shell warn of lost edits by just claiming it. For a relayed embed drop it is the host frame,
 *  the one that reports the replacement. */
const lostDrops = new WeakSet<Window>()

/** Whether `win` dropped a cache with lost edits since the last call; clears the record. */
export function takeLostDrop(win: Window | null | undefined): boolean {
	return !!win && lostDrops.delete(win)
}

type CacheReq =
	| CrdtCacheAppendReq
	| CrdtCacheReadReq
	| CrdtCacheCompactReq
	| CrdtCacheDropReq
	| CrdtCacheConfirmReq

/**
 * Handler of a cache request: answers with what `run` returns for the sender's cache `key`, or with
 * the error it throws. A sender that may not use the cache gets `denied`, or an error without it.
 */
function cacheHandler<M extends CacheReq>(
	bus: ShellMessageBus,
	run: (key: string, payload: M['payload'], appWindow: Window, msg: M) => Promise<unknown>,
	denied?: unknown
) {
	return async (msg: M, source: MessageEventSource | null): Promise<void> => {
		const appWindow = source as Window
		if (!appWindow) return

		try {
			const key = cacheKey(bus, source, msg)
			if (!key && denied === undefined) throw new Error(NOT_ALLOWED)
			const data = key ? await run(key, msg.payload, appWindow, msg) : denied
			bus.sendResponse(appWindow, 'crdt:cache.res', msg.id, true, data)
		} catch (err) {
			bus.sendResponse(
				appWindow,
				'crdt:cache.res',
				msg.id,
				false,
				undefined,
				(err as Error).message
			)
		}
	}
}

export function initCrdtHandlers(bus: ShellMessageBus): void {
	// Clean up old databases
	deleteOldDatabases()

	// ClientId allocation
	bus.on('crdt:clientid.req', async (msg: CrdtClientIdReq, source) => {
		const appWindow = source as Window
		if (!appWindow) return

		const { docId } = msg.payload

		try {
			if (!cacheKey(bus, source, msg) || !navigator.locks || !indexedDB) {
				const clientId = randomClientId()
				bus.sendResponse(appWindow, 'crdt:clientid.res', msg.id, true, { clientId })
				return
			}

			const clientId = await allocateClientId(appWindow, docId)
			console.log('[CRDT] Allocated clientId:', clientId, 'for doc:', docId)
			bus.sendResponse(appWindow, 'crdt:clientid.res', msg.id, true, { clientId })
		} catch (err) {
			console.error('[CRDT] Failed to allocate clientId:', err)
			const clientId = randomClientId()
			bus.sendResponse(appWindow, 'crdt:clientid.res', msg.id, true, { clientId })
		}
	})

	// Cache: append update
	bus.on(
		'crdt:cache.append.req',
		cacheHandler<CrdtCacheAppendReq>(bus, async (key, payload, appWindow, msg) => {
			const { docId, update, clientId, clock, offline, mark, epoch = NO_EPOCH } = payload
			if (!(update instanceof Uint8Array)) throw new Error('invalid update type')
			if (mark && !(MARK_RE.test(mark) && mark.startsWith(`${epoch}:sent:`))) {
				throw new Error('invalid mark')
			}
			// Older apps send only `offline`, and those that predate it neither, so
			// their edits don't permanently flag docs as dirty.
			// A reader has no edits to lose, so its cache is never dirty.
			const writer = key === docId
			const unsynced = writer ? mark || (offline ? `${epoch}:dirty` : undefined) : undefined
			// A relayed request comes from an embed, but over the connection of its host app
			const appName = msg.relayed
				? undefined
				: bus.getAppTracker().validateSource(appWindow, true)?.appName
			return inOrder(key, () =>
				cacheAppend(appWindow, key, update, clientId, clock, unsynced, epoch, appName)
			)
		})
	)

	// Cache: read
	bus.on(
		'crdt:cache.read.req',
		cacheHandler<CrdtCacheReadReq>(
			bus,
			(key, { epoch }, appWindow) => cacheRead(appWindow, key, epoch),
			// Not an error: a rejected read would keep the app from opening the document
			Object.assign([], { refused: true }) satisfies CrdtCacheData
		)
	)

	// Cache: compact
	bus.on(
		'crdt:cache.compact.req',
		cacheHandler<CrdtCacheCompactReq>(bus, async (key, payload, appWindow) => {
			const { state, clearDirty, epoch, synced } = payload
			if (!(state instanceof Uint8Array)) throw new Error('invalid state type')
			return inOrder(key, () =>
				cacheCompact(appWindow, key, state, clearDirty, epoch, synced)
			)
		})
	)

	// Cache: drop the copy of a replaced document
	bus.on(
		'crdt:cache.drop.req',
		cacheHandler<CrdtCacheDropReq>(bus, async (key, { epoch }, appWindow) => {
			const lost = await inOrder(key, () => cacheDrop(key, epoch))
			if (lost) lostDrops.add(appWindow)
			return lost
		})
	)

	// Cache: the server has these edits
	bus.on(
		'crdt:cache.confirm.req',
		cacheHandler<CrdtCacheConfirmReq>(bus, (key, { marks }) =>
			// In order: an append sent before must not write its mark after this
			inOrder(key, () => cacheConfirm(key, marks))
		)
	)
}

// vim: ts=4
