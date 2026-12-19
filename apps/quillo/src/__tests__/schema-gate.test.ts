// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { checkDocSchema } from '@cloudillo/crdt'
import * as Y from 'yjs'

import { QUILLO_MIN_SCHEMA, QUILLO_SCHEMA } from '../schema.js'
import { connectSchemaGate, mayEdit, type SchemaGateDeps, stampIfEditable } from '../schema-gate.js'

describe('mayEdit', () => {
	it('needs write access and a schema known to be in range', () => {
		expect(mayEdit('write', 'rw')).toBe(true)
	})
	it('keeps the editor locked while the schema is unknown', () => {
		expect(mayEdit('write', undefined)).toBe(false)
	})
	it.each(['ro', 'old'] as const)('keeps it locked for a %s document', (gate) => {
		expect(mayEdit('write', gate)).toBe(false)
	})
	it.each(['read', 'comment'])('keeps it locked for %s access', (access) => {
		expect(mayEdit(access, 'rw')).toBe(false)
	})
})

describe('stampIfEditable', () => {
	/** Opens a document with `schema`; whether it may be edited, and whether it was written to */
	function open(access: string, schema?: number) {
		const yDoc = new Y.Doc()
		yDoc.getText('doc').insert(0, 'text')
		const m = yDoc.getMap('m')
		if (schema !== undefined) m.set('schema', schema)
		const before = Y.encodeStateAsUpdate(yDoc)
		const gate = checkDocSchema(m, QUILLO_SCHEMA, QUILLO_MIN_SCHEMA)
		const editable = stampIfEditable(yDoc, m, access, gate)
		const unchanged = String(before) === String(Y.encodeStateAsUpdate(yDoc))
		return { editable, unchanged, schema: m.get('schema') }
	}

	it('stamps a legacy document for a writer', () => {
		expect(open('write')).toEqual({ editable: true, unchanged: false, schema: QUILLO_SCHEMA })
	})
	it('writes nothing into a document above our schema', () => {
		const schema = QUILLO_SCHEMA + 1
		expect(open('write', schema)).toEqual({ editable: false, unchanged: true, schema })
	})
	it.each(['read', 'comment'])('writes nothing with %s access', (access) => {
		expect(open(access)).toEqual({ editable: false, unchanged: true, schema: undefined })
	})
})

describe('connectSchemaGate', () => {
	const NEWER = QUILLO_SCHEMA + 1

	/** Connects a document with `schema` to a fake bus and provider; `log` is what happened */
	function connect({
		schema,
		access = 'write',
		...opts
	}: { schema?: number; access?: string } & Partial<SchemaGateDeps> = {}) {
		const yDoc = new Y.Doc()
		const m = yDoc.getMap('m')
		if (schema !== undefined) m.set('schema', schema)
		const log: string[] = []
		yDoc.on('update', () => log.push(`write ${m.get('schema')}`))
		let sync = () => {}
		const identity: (() => void)[] = []
		const bus = {
			access,
			capAccess: (max?: string, reason?: string) =>
				log.push(max ? `cap ${max} ${reason}` : 'uncap'),
			onIdentityChange: (cb: () => void) => identity.push(cb),
			answerMigrate: ({ ok, error }: { ok: boolean; error?: string }) =>
				log.push(`answer ${ok} ${error}`)
		}
		connectSchemaGate({
			yDoc,
			m,
			provider: {
				synced: false,
				once: (_type, cb) => {
					sync = cb
				}
			},
			offlineCached: false,
			bus: bus as unknown as SchemaGateDeps['bus'],
			migrateMode: false,
			onGate: (gate) => log.push(`gate ${gate}`),
			startNormalizer: () => {
				log.push('normalize')
				return () => log.push('normalize again')
			},
			finishMigrate: () => log.push('finish'),
			...opts
		})
		return {
			m,
			/** What happened since the last call */
			events: () => log.splice(0),
			sync: () => sync(),
			setAccess(next: string) {
				bus.access = next
				for (const cb of identity) cb()
			}
		}
	}
	const STAMP = `write ${QUILLO_SCHEMA}`

	it('does nothing before the sync, then gates before anything is written', () => {
		const { events, sync } = connect()
		expect(events()).toEqual([])
		sync()
		expect(events().slice(0, 4)).toEqual(['uncap', 'gate rw', 'normalize', STAMP])
	})

	it('gates at once when the provider is synced already', () => {
		const { events } = connect({ provider: { synced: true, once: () => {} } })
		expect(events().slice(0, 2)).toEqual(['uncap', 'gate rw'])
	})

	it('never writes into a newer document, and caps it', () => {
		const { events, sync, setAccess } = connect({ schema: NEWER })
		sync()
		setAccess('write')
		expect(events()).toEqual(['cap comment newer', 'gate ro', 'normalize', 'normalize again'])
	})

	it('gates a cached document at once, and again on the sync', () => {
		const { events, sync } = connect({ offlineCached: true, schema: QUILLO_SCHEMA })
		expect(events()).toEqual(['uncap', 'gate rw'])
		sync()
		expect(events().slice(0, 3)).toEqual(['uncap', 'gate rw', 'normalize'])
	})

	it.each([false, true])('locks a document upgraded while open (cached: %s)', (offlineCached) => {
		const { m, events, sync } = connect({ offlineCached, schema: QUILLO_SCHEMA })
		sync()
		events()
		m.set('schema', NEWER)
		expect(events()).toEqual(['cap comment newer', 'gate ro', `write ${NEWER}`])
	})

	describe('in migrate mode', () => {
		const count = (log: string[], start: string) =>
			log.filter((e) => e.startsWith(start)).length

		it('answers a failure once for a document out of range', () => {
			const { events, sync, setAccess } = connect({ migrateMode: true, schema: NEWER })
			sync()
			setAccess('write')
			const log = events()
			expect(count(log, 'answer')).toBe(1)
			expect(log).toContain('answer false unsupported schema: newer')
			expect(count(log, 'finish')).toBe(0)
		})

		it.each(['write', 'read'])('finishes once, starting with %s access', (access) => {
			const { events, sync, setAccess } = connect({ migrateMode: true, access })
			sync()
			expect(count(events(), 'finish')).toBe(access === 'write' ? 1 : 0)
			setAccess('write')
			setAccess('write')
			expect(count(events(), 'finish')).toBe(access === 'write' ? 0 : 1)
		})
	})
})

// vim: ts=4
