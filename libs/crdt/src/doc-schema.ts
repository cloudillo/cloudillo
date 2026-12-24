// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Document schema version gate.
 *
 * Apps keep their schema number in the meta map (`m`), key `schema`. A document stamped
 * by a newer client than this one understands, or older than it can still migrate, opens
 * read-only, so this client does not write content it cannot interpret. The gate is
 * client-side only: older clients and scripts holding a write token still can. Server
 * enforcement is not implemented yet.
 */

import { errorMessage, getAppBus } from '@cloudillo/core'
import type { WebsocketProvider } from 'y-websocket'
import type * as Y from 'yjs'

import { docEvents, waitStoredOnServer } from './crdt.js'

/** Highest schema treated as real; anything above (or not a small non-negative integer) is corrupt */
const MAX_SCHEMA = 1000

function isValidSchema(v: unknown): v is number {
	return typeof v === 'number' && Number.isInteger(v) && v >= 0 && v <= MAX_SCHEMA
}

/** What `checkDocSchema` found */
export type DocSchemaCheck = 'rw' | 'ro' | 'old'

/**
 * 'ro' when the document was stamped with a schema newer than `supported`, 'old' when it is
 * below `min`, the oldest one this client can migrate. A missing or invalid schema
 * (non-integer, negative, absurdly large) reads as 0: a corrupt value must not lock everyone
 * out of the document.
 *
 * Precondition: only meaningful after the provider has synced. A doc that has not synced has
 * no `schema` yet and reads as 0.
 */
export function checkDocSchema(m: Y.Map<unknown>, supported: number, min = 0): DocSchemaCheck {
	const stored = m.get('schema')
	const v = isValidSchema(stored) ? stored : 0
	if (v > supported) return 'ro'
	return v < min ? 'old' : 'rw'
}

/** Why `check` caps the access, as `capAccess` takes it; `undefined` when it does not */
export function docSchemaCapReason(check: DocSchemaCheck): 'newer' | 'old' | undefined {
	if (check === 'rw') return undefined
	return check === 'ro' ? 'newer' : 'old'
}

/** Stored schema is valid and >= `n`; an invalid one reads as missing, like the siblings */
export function docSchemaAtLeast(m: Y.Map<unknown>, n: number): boolean {
	const v = m.get('schema')
	return isValidSchema(v) && v >= n
}

/**
 * The stored schema is below `swapBelow`, the first one reached by `convertDocument` instead of in
 * place. Also true for a new, empty document, so test for old content too.
 */
export function needsSwap(m: Y.Map<unknown>, swapBelow: number): boolean {
	return checkDocSchema(m, MAX_SCHEMA, swapBelow) === 'old'
}

/** Raise the stored schema to `n`; never lowers a valid one, overwrites an invalid one. */
export function stampDocSchema(m: Y.Map<unknown>, n: number): void {
	const v = m.get('schema')
	if (!isValidSchema(v) || v < n) m.set('schema', n)
}

/**
 * Finish a headless `migrate` run: wait until the server holds the migrated document, then report
 * the stamped schema to the shell. Call after the app's on-open migration has run. Never
 * rejects; a failure is reported as `ok: false`. For a document replaced meanwhile, `openYDoc`
 * answers itself, after it dropped the cache.
 */
export async function finishMigrate(
	provider: WebsocketProvider | undefined,
	m: Y.Map<unknown>
): Promise<void> {
	const bus = getAppBus()
	let replaced = false
	const onReplaced = () => {
		replaced = true
	}
	try {
		if (!provider) throw new Error('no provider')
		docEvents(provider).on('replaced', onReplaced)
		await waitStoredOnServer(provider, provider.doc)
		const schema = m.get('schema')
		bus.answerMigrate({ ok: true, schema: isValidSchema(schema) ? schema : undefined })
	} catch (err) {
		if (replaced) return
		bus.answerMigrate({ ok: false, error: errorMessage(err) })
	} finally {
		if (provider) docEvents(provider).off('replaced', onReplaced)
	}
}

// vim: ts=4
