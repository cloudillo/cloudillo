// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	APP_STORAGE_DB,
	CRDT_DB,
	DATA_CACHE_DB,
	deleteDatabase,
	LEGACY_CRDT_DB
} from '../../shared/idb.js'
import { STORAGE_NOTICE_PREFIX } from '../apps/files/storage-notice-key.js'
import { DRAFT_PREFIX } from '../apps/messages/composer/drafts.js'
import { clearCache, getCachedFileByFileId, resetKeyErrorState } from '../cache/index.js'
import { clearRefTokens } from '../context/guest-document.js'
import { forgetHostSchemas } from '../doc-schema/host-schemas-store.js'
import { getDirtyDocs } from '../message-bus/handlers/crdt.js'
import { fileIdFromResId, idTagFromResId } from '../message-bus/handlers/resId.js'
import { closeAppStorage } from '../message-bus/handlers/storage.js'
import { cleanupEncryptionCookie, resetEncryptionState } from '../pwa.js'
import type { DocumentTitleState } from '../title.js'

function clearLocalStorageKeys(): void {
	localStorage.removeItem('cloudillo:guestName')
	localStorage.removeItem('notify.local')
	localStorage.removeItem('notify.pushSubscriptionId')
	forgetHostSchemas()
	for (const key of Object.keys(localStorage)) {
		if (
			key.startsWith('form.') ||
			key.startsWith(DRAFT_PREFIX) ||
			// Per tenant (`StorageNotice`): would tell which communities were visited
			key.startsWith(STORAGE_NOTICE_PREFIX)
		)
			localStorage.removeItem(key)
	}
}

/**
 * Delete every piece of account-bound state from this device:
 * - SW-managed encrypted credential stores (authToken, apiKey, blob metadata)
 * - The `cloudillo-crdt-2`, `cloudillo-crdt` (legacy) and `cloudillo-data-cache` IndexedDB
 *   databases
 * - The blob CacheStorage
 * - The `cloudillo-app-storage` IndexedDB (apps' sandboxed storage)
 * - Account-bound localStorage keys
 * - The `swKey` encryption cookie and its tracking flag
 *
 * Must be called BEFORE the page navigates away so the SW message channel
 * and IndexedDB connections are still alive.
 */
export async function wipeLocalData(): Promise<void> {
	clearRefTokens()
	// Tear down SW-owned encrypted state and the in-page cache. Both can
	// trigger encrypted IDB writes during teardown, which re-set the
	// `cloudillo-had-encrypted-data` localStorage flag — so we defer the
	// flag/cookie cleanup to the very end.
	try {
		if (!(await resetEncryptionState())) {
			console.warn('[Logout] The worker-side encrypted wipe did not complete')
		}
	} catch (err) {
		console.error('[Logout] resetEncryptionState failed:', err)
	}
	// Drop the cached CryptoKey so the next encrypt re-reads the (new) cookie.
	// Unconditional: the key the cache holds is dead either way.
	resetKeyErrorState()

	try {
		await clearCache()
	} catch (err) {
		console.error('[Logout] clearCache failed:', err)
	}

	// Belt-and-braces: the SW's sw:key.reset handler also wipes these, but
	// a dead/uninstalled/uncontrolled SW silently drops the message. Direct
	// IDB deletes guarantee no encrypted blobs survive into the next session —
	// except when another tab still holds the database open, which is the one
	// outcome the caller must not mistake for a completed wipe.
	// The app-storage connection is held open for the page's lifetime, and an open
	// connection defers `deleteDatabase` — close it first or the wipe below reports
	// `'blocked'` on the one database this page itself is holding.
	closeAppStorage()
	// Legacy first: a reopen without the new database would copy it back.
	for (const name of [LEGACY_CRDT_DB, CRDT_DB, DATA_CACHE_DB, APP_STORAGE_DB]) {
		if ((await deleteDatabase(name)) === 'blocked') {
			console.warn(`[Logout] Delete of ${name} was blocked by another open connection`)
		}
	}

	// Final step: clear localStorage keys and the encryption cookie/flag
	// only after all encrypted data is gone. cleanupEncryptionCookie clears
	// the `cloudillo-had-encrypted-data` flag, so if anything wrote
	// encrypted data above and re-set the flag, this run wipes it.
	clearLocalStorageKeys()
	cleanupEncryptionCookie()
}

export interface DirtyDocSummary {
	docId: string
	name: string
	/** Missing when the file is not in the cache */
	contentType?: string
	/** The app that made the edits; missing when not known */
	appId?: string
}

/** What the encrypted file cache knows of a document. */
async function cachedFile(docId: string): Promise<{ name?: string; contentType?: string }> {
	// The file cache is keyed by the tenant that served the listing, so the docId's tag only finds
	// rows that ORIGINATE on that node: a mirrored doc misses and degrades to showing its fileId.
	const idTag = idTagFromResId(docId)
	const fileId = fileIdFromResId(docId)
	if (!idTag || !fileId) return {}
	try {
		const file = await getCachedFileByFileId(idTag, fileId)
		return { name: file?.fileName || undefined, contentType: file?.contentType }
	} catch {
		// Best-effort
		return {}
	}
}

const fallbackName = (docId: string) => fileIdFromResId(docId) ?? docId

/**
 * Resolve every locally-dirty CRDT doc to a human-readable name by looking
 * up the file metadata in the encrypted file cache. Falls back to the raw
 * fileId when no cache entry is available.
 */
export async function listDirtyDocs(): Promise<DirtyDocSummary[]> {
	const out: DirtyDocSummary[] = []
	for (const [docId, appName] of await getDirtyDocs()) {
		const { name = fallbackName(docId), contentType } = await cachedFile(docId)
		// The bus name of another node's bundle is `<app>@<host>`
		out.push({ docId, name, contentType, appId: appName?.split('@')[0] })
	}
	return out
}

/** `dirty` plus the open document, whose edits may be in memory only, unknown to the CRDT cache */
export async function withOpenDoc(
	dirty: DirtyDocSummary[],
	open: DocumentTitleState
): Promise<DirtyDocSummary[]> {
	const { resId } = open
	if (!open.dirty || !resId || dirty.some((d) => d.docId === resId)) return dirty
	const { name, contentType } = await cachedFile(resId)
	// An app may push any title, so that is not shown as the name of a document
	const title = open.appManaged ? undefined : open.title
	return [...dirty, { docId: resId, name: name ?? title ?? fallbackName(resId), contentType }]
}

/** Whether `now` holds a document that `shown` does not */
export function hasNewDirtyDocs(shown: DirtyDocSummary[], now: DirtyDocSummary[]): boolean {
	return now.some((d) => !shown.some((s) => s.docId === d.docId))
}

// vim: ts=4
