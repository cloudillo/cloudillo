// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppMessageBus } from '@cloudillo/core'
import {
	checkDocSchema,
	type DocSchemaCheck,
	docSchemaCapReason,
	stampDocSchema
} from '@cloudillo/crdt'
import type * as Y from 'yjs'

import { QUILLO_MIN_SCHEMA, QUILLO_SCHEMA } from './schema.js'

/** `checkDocSchema` of the open document; `undefined` until its schema is known */
export type SchemaGate = DocSchemaCheck | undefined

/** Whether the editor may be enabled: an unknown schema may be one this build would damage */
export function mayEdit(access: string, gate: SchemaGate): boolean {
	return access === 'write' && gate === 'rw'
}

/** Stamps the document with our schema when it may be edited; whether it may */
export function stampIfEditable(
	yDoc: Y.Doc,
	m: Y.Map<unknown>,
	access: string,
	gate: SchemaGate
): boolean {
	if (!mayEdit(access, gate)) return false
	yDoc.transact(() => stampDocSchema(m, QUILLO_SCHEMA))
	return true
}

export interface SchemaGateDeps {
	yDoc: Y.Doc
	/** The meta map, which holds the schema */
	m: Y.Map<unknown>
	provider: { readonly synced: boolean; once(type: 'sync', cb: () => void): void }
	/** The document is loaded from the cache already; the sync may take long */
	offlineCached: boolean
	bus: Pick<AppMessageBus, 'access' | 'capAccess' | 'onIdentityChange' | 'answerMigrate'>
	migrateMode: boolean
	/** The gate is known, or may have changed */
	onGate: (gate: SchemaGate) => void
	/** Starts giving ids to the blocks, which writes at once; returns the function to run it again */
	startNormalizer: () => () => void
	finishMigrate: () => void
}

/** Gates the document by its schema from the moment it is loaded, from the server or the cache: a
 *  doc stamped outside this build's range is read-only. Writes into it only after the first sync. */
export function connectSchemaGate(deps: SchemaGateDeps): void {
	const { yDoc, m, provider, offlineCached, bus, migrateMode } = deps
	let gate: SchemaGate

	const applySchemaGate = () => {
		gate = checkDocSchema(m, QUILLO_SCHEMA, QUILLO_MIN_SCHEMA)
		const capReason = docSchemaCapReason(gate)
		if (capReason) bus.capAccess('comment', capReason)
		else bus.capAccess(undefined)
		deps.onGate(gate)
	}

	// Block ids: start after the binding exists AND the initial sync landed, so the
	// first pass sees the whole document (legacy docs get ids from the first writer).
	const startBlockIds = () => {
		const normalizeBlockIds = deps.startNormalizer()
		let migrateReported = false
		const finishOpen = () => {
			if (!stampIfEditable(yDoc, m, bus.access, gate)) return
			if (!migrateMode || migrateReported) return
			migrateReported = true
			deps.finishMigrate()
		}
		finishOpen()
		// A corrective `auth:init.push` can upgrade a reader to writer.
		bus.onIdentityChange(() => {
			normalizeBlockIds()
			finishOpen()
		})
	}

	if (offlineCached) {
		// The sync gates again
		applySchemaGate()
		m.observe(applySchemaGate)
	}
	const onSynced = () => {
		// Before `startBlockIds`, which writes at once
		applySchemaGate()
		const capReason = gate && docSchemaCapReason(gate)
		if (migrateMode && capReason) {
			bus.answerMigrate({ ok: false, error: `unsupported schema: ${capReason}` })
		}
		startBlockIds()
		// A newer client may upgrade the document while it is open here
		if (!offlineCached) m.observe(applySchemaGate)
	}
	if (provider.synced) onSynced()
	else provider.once('sync', onSynced)
}

// vim: ts=4
