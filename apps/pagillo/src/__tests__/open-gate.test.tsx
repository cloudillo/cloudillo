// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** What opening a publication writes into it. */

import { getAppBus } from '@cloudillo/core'
import { jest } from '@jest/globals'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import { openPublication } from '../crdt/document.js'
import { type OpenNormalizerOptions, useOpenNormalizer } from '../crdt/open-gate.js'
import { PAGILLO_SCHEMA } from '../schema.js'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Gates = Pick<OpenNormalizerOptions, 'writer' | 'readOnlyReason'>

let unmount = () => {}
afterEach(() => {
	unmount()
	jest.restoreAllMocks()
})

/** Opens a synced document with `meta`; each `render` tells the state after it */
async function open(gates: Gates, meta: Record<string, unknown> = {}) {
	const yDoc = new Y.Doc()
	const doc = openPublication(yDoc)
	// Not normalised, and an orphan for the load-time sweep: there is something to write
	const story = new Y.Text()
	story.insert(0, 'text\n')
	doc.tx.set('t1', story)
	for (const [key, value] of Object.entries(meta)) doc.m.set(key, value)
	const before = Y.encodeStateAsUpdate(yDoc)

	let normalized = false
	function Host(props: Gates) {
		normalized = useOpenNormalizer({ yDoc, doc, synced: true, ...props })
		return null
	}
	const root = createRoot(document.createElement('div'))
	unmount = () => act(() => root.unmount())
	const render = async (next: Gates) => {
		await act(async () => root.render(<Host {...next} />))
		const unchanged = String(before) === String(Y.encodeStateAsUpdate(yDoc))
		return { normalized, unchanged, schema: doc.m.get('schema') }
	}
	return { opened: await render(gates), render }
}

const WRITER: Gates = { writer: true, readOnlyReason: undefined }
const READER: Gates = { writer: false, readOnlyReason: undefined }
const MIGRATED = { normalized: true, unchanged: false, schema: PAGILLO_SCHEMA }
const UNTOUCHED = { normalized: false, unchanged: true, schema: undefined }

describe('opening a publication', () => {
	it('stamps a legacy document for a writer', async () => {
		expect((await open(WRITER)).opened).toEqual(MIGRATED)
	})

	it('writes nothing into a document above our schema', async () => {
		const schema = PAGILLO_SCHEMA + 1
		expect((await open(WRITER, { schema })).opened).toEqual({ ...UNTOUCHED, schema })
	})

	it('writes nothing into a document of a newer layout engine', async () => {
		expect((await open(WRITER, { engine: '9999.0.0' })).opened).toEqual(UNTOUCHED)
	})

	it.each([
		['migrate', [[{ ok: false, error: 'newer layout engine' }]]],
		['view', []]
	] as const)('answers a migration of such a document as failed (%s)', async (mode, answers) => {
		jest.spyOn(getAppBus(), 'embedMode', 'get').mockReturnValue(mode)
		const answer = jest.spyOn(getAppBus(), 'answerMigrate').mockImplementation(() => {})
		await open(WRITER, { engine: '9999.0.0' })
		expect(answer.mock.calls).toEqual(answers)
	})

	it('writes nothing for a reader, until they may write', async () => {
		const { opened, render } = await open(READER)
		expect(opened).toEqual(UNTOUCHED)
		expect(await render(WRITER)).toEqual(MIGRATED)
	})

	it('writes nothing while the layout is read-only', async () => {
		const { opened, render } = await open({ writer: true, readOnlyReason: 'engine' })
		expect(opened).toEqual(UNTOUCHED)
		expect(await render(WRITER)).toEqual(MIGRATED)
	})
})

// vim: ts=4
