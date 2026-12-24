// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The shared schema gate of the React Yjs apps, and the end of their headless migration. */

import { jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'
import * as Y from 'yjs'

import type { useCloudilloEditor } from '../hooks.js'

type Editor = ReturnType<typeof useCloudilloEditor>

const finishMigrate = jest.fn()
const crdt = await import('@cloudillo/crdt')
jest.unstable_mockModule('@cloudillo/crdt', () => ({ ...crdt, finishMigrate }))

const bus = {
	embedMode: undefined as string | undefined,
	accessCapReason: undefined as string | undefined,
	capAccess: jest.fn((max?: string, reason?: string) => {
		bus.accessCapReason = max && reason
	}),
	answerMigrate: jest.fn()
}
const core = await import('@cloudillo/core')
jest.unstable_mockModule('@cloudillo/core', () => ({ ...core, getAppBus: () => bus }))

const { useDocSchemaGate, useMigrateMode } = await import('../doc-schema-gate.js')

const SUPPORTED = 3
const MIN = 2

let m: Y.Map<unknown>
function editor(synced: boolean): Editor {
	return { access: 'write', synced, provider: {} } as unknown as Editor
}

beforeEach(() => {
	m = new Y.Doc().getMap('m')
	bus.embedMode = undefined
	bus.accessCapReason = undefined
	jest.clearAllMocks()
})

describe('useDocSchemaGate', () => {
	const gate = (synced: boolean, schema?: number) => {
		if (schema !== undefined) m.set('schema', schema)
		const ed = editor(synced)
		return renderHook(() => useDocSchemaGate(ed, m, SUPPORTED, MIN)).result
	}

	it('is read-only before the sync, without blaming the document', () => {
		expect(gate(false).current.access).toBe('read')
		expect(bus.capAccess).not.toHaveBeenCalled()
	})

	it.each([
		['newer', 4],
		['old', 1]
	])('caps access for a %s document', (reason, schema) => {
		expect(gate(true, schema).current.access).toBe('read')
		expect(bus.capAccess).toHaveBeenLastCalledWith('comment', reason)
	})

	it('is read-only while the server converts the document', () => {
		m.set('schema', 3)
		const { result, rerender } = renderHook(
			({ ed }) => useDocSchemaGate(ed, m, SUPPORTED, MIN),
			{ initialProps: { ed: { ...editor(true), converting: true } } }
		)
		expect(result.current.access).toBe('read')
		expect(bus.capAccess).not.toHaveBeenCalled()
		rerender({ ed: { ...editor(true), converting: false } })
		expect(result.current.access).toBe('write')
	})

	it('leaves a document in range writable, until a newer client upgrades it', () => {
		const result = gate(true, 3)
		expect(result.current.access).toBe('write')
		act(() => void m.set('schema', 4))
		expect(result.current.access).toBe('read')
	})
})

describe('useMigrateMode', () => {
	/** Mounts both hooks as the apps do */
	function migrate(synced: boolean, ready: boolean, schema: number) {
		m.set('schema', schema)
		const props = { ed: editor(synced), ready }
		return renderHook(
			({ ed, ready }) => {
				useMigrateMode(useDocSchemaGate(ed, m, SUPPORTED, MIN), ready, m)
			},
			{ initialProps: props }
		)
	}

	it('does nothing in other modes', () => {
		migrate(true, true, 3)
		expect(finishMigrate).not.toHaveBeenCalled()
	})

	it('finishes once the document is synced and migrated, and only once', () => {
		bus.embedMode = 'migrate'
		const { rerender } = migrate(false, false, 3)
		rerender({ ed: editor(true), ready: false })
		expect(finishMigrate).not.toHaveBeenCalled()
		rerender({ ed: editor(true), ready: true })
		rerender({ ed: editor(true), ready: true })
		expect(finishMigrate).toHaveBeenCalledTimes(1)
		expect(bus.answerMigrate).not.toHaveBeenCalled()
	})

	it('reports a document that could not be opened once, although it never syncs', () => {
		bus.embedMode = 'migrate'
		const { rerender } = migrate(false, false, 3)
		expect(bus.answerMigrate).not.toHaveBeenCalled()
		const error = { code: 4404, reason: 'not found' }
		rerender({ ed: { ...editor(false), error }, ready: false })
		rerender({ ed: { ...editor(true), error: { ...error } }, ready: true })
		expect(bus.answerMigrate).toHaveBeenCalledTimes(1)
		const [answer] = bus.answerMigrate.mock.calls[0] as [{ ok: boolean; error: string }]
		expect(answer.ok).toBe(false)
		expect(answer.error).toContain('4404')
		expect(finishMigrate).not.toHaveBeenCalled()
	})

	it('reports a document out of range at once, although it never gets ready', () => {
		bus.embedMode = 'migrate'
		const { rerender } = migrate(true, false, 4)
		rerender({ ed: editor(true), ready: true })
		expect(bus.answerMigrate).toHaveBeenCalledTimes(1)
		expect(bus.answerMigrate).toHaveBeenCalledWith({
			ok: false,
			error: expect.stringContaining('newer')
		})
		expect(finishMigrate).not.toHaveBeenCalled()
	})
})

// vim: ts=4
