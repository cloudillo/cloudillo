// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useUndo` tears its manager down with the component (a DOM test, hence not in `undo.test.ts`). */

import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import { openPublication, setMeta } from '../crdt/document.js'
import { type Undo, useUndo } from '../editor/undo.js'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('records edits while mounted, under a clientID changed at sync, and none after', () => {
	const yDoc = new Y.Doc()
	const doc = openPublication(yDoc)
	let undo = {} as Undo
	function Harness({ synced }: { synced: boolean }) {
		undo = useUndo(yDoc, doc, synced, true)
		return null
	}
	const root = createRoot(document.createElement('div'))
	act(() => root.render(<Harness synced={false} />))
	yDoc.clientID++
	act(() => root.render(<Harness synced />))

	act(() => setMeta(yDoc, doc, { facing: true }))
	expect(undo.depth()).toBe(1)
	undo.mark()

	act(() => root.unmount())
	const depth = undo.depth()
	setMeta(yDoc, doc, { facing: false })
	expect(undo.depth()).toBe(depth)
})

it('undoes and redoes only while editing is allowed', () => {
	const yDoc = new Y.Doc()
	const doc = openPublication(yDoc)
	let undo = {} as Undo
	function Harness({ canEdit }: { canEdit: boolean }) {
		undo = useUndo(yDoc, doc, true, canEdit)
		return null
	}
	const root = createRoot(document.createElement('div'))
	act(() => root.render(<Harness canEdit />))
	act(() => setMeta(yDoc, doc, { facing: true }))
	expect(undo.canUndo).toBe(true)

	act(() => root.render(<Harness canEdit={false} />))
	act(() => undo.undo())
	expect(undo.depth()).toBe(1)
	act(() => undo.undoTo(0))
	expect(undo.depth()).toBe(1)
	expect(doc.m.get('facing')).toBe(true)

	act(() => root.render(<Harness canEdit />))
	act(() => undo.undo())
	expect(undo.depth()).toBe(0)
	expect(undo.canRedo).toBe(true)

	for (const facing of [true, false, true]) {
		act(() => setMeta(yDoc, doc, { facing }))
		undo.mark()
	}
	expect(undo.depth()).toBe(3)
	act(() => undo.undoTo(1))
	expect(undo.depth()).toBe(1)
	act(() => undo.undoTo(0))
	expect(undo.depth()).toBe(0)
	act(() => root.unmount())
})

// vim: ts=4
