// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Losing write access with a text editor open: the editor closes and the document is not touched.
 *
 * Quill writes past `edit`, so refusing edits is not enough: useObjectTextEditor closes the editor
 * when `isReadOnly` turns true.
 *
 * Undoing the creation of the text closes the editor for the same reason.
 */

import { createEditor } from '@cloudillo/crdt'
import { act, renderHook } from '@testing-library/react'
import * as Y from 'yjs'

import { getOrCreateDocument } from '../crdt/document.js'
import type { NewObjectInput, ObjectId } from '../crdt/index.js'
import { addObject, DEFAULT_STYLE, getObject } from '../crdt/index.js'
import { useObjectTextEditor } from '../hooks/useObjectTextEditor.js'

const BASE = {
	x: 0,
	y: 0,
	width: 200,
	height: 40,
	rotation: 0,
	pivotX: 0.5,
	pivotY: 0.5,
	locked: false,
	style: { ...DEFAULT_STYLE }
}
const EMPTY_TEXT: NewObjectInput = { ...BASE, type: 'text', text: '' }
const RECT: NewObjectInput = { ...BASE, type: 'rect' }

function setup(input: NewObjectInput) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc)
	const id = addObject(yDoc, doc, input)
	const access = { write: true }
	const undo = new Y.UndoManager([doc.o, doc.txt], { trackedOrigins: new Set([yDoc.clientID]) })
	const editor = createEditor<string[]>({ yDoc, undo, canEdit: () => access.write })
	const edit = <T,>(fn: () => T): T | undefined => editor.edit([id], fn)
	const deleted: ObjectId[] = []

	const view = renderHook(
		({ isReadOnly }) =>
			useObjectTextEditor({
				yDoc,
				doc,
				edit,
				isReadOnly,
				undo: editor.undo,
				redo: editor.redo,
				onObjectDeleted: (objectId) => deleted.push(objectId)
			}),
		{ initialProps: { isReadOnly: false } }
	)
	const open = () => act(() => view.result.current.startEditing(getObject(doc, id)!))
	const loseAccess = () => {
		access.write = false
		view.rerender({ isReadOnly: true })
	}
	const stateVector = () => Y.encodeStateVector(yDoc)
	return { doc, id, undo, view, open, loseAccess, stateVector, deleted }
}

describe('losing write access', () => {
	it('closes the open editor without writing, and keeps an empty label', () => {
		const { doc, id, view, open, loseAccess, stateVector, deleted } = setup(EMPTY_TEXT)
		open()
		expect(view.result.current.editing?.id).toBe(id)

		const before = stateVector()
		loseAccess()
		expect(view.result.current.editing).toBeNull()
		expect(stateVector()).toEqual(before)
		// A delete leaves the state vector alone, so look at the object too
		expect(doc.o.has(id)).toBe(true)
		expect(deleted).toEqual([])
	})

	it('still drops an empty label on a normal close', () => {
		const { doc, id, view, open, deleted } = setup(EMPTY_TEXT)
		open()
		act(() => view.result.current.endEditing())
		expect(doc.o.has(id)).toBe(false)
		expect(deleted).toEqual([id])
	})

	it('opens no editor on a shape once access is gone', () => {
		const { view, open, loseAccess, stateVector } = setup(RECT)
		loseAccess()
		const before = stateVector()
		open()
		expect(view.result.current.editing).toBeNull()
		expect(stateVector()).toEqual(before)
	})
})

describe('undo inside the editor', () => {
	it('closes the editor when the step takes its text away, and keeps the shape', () => {
		const { doc, id, undo, view, open } = setup(RECT)
		open()
		expect(view.result.current.editing?.id).toBe(id)

		act(() => view.result.current.undoWhileEditing())
		expect(view.result.current.editing).toBeNull()
		expect(doc.o.has(id)).toBe(true)
		expect(undo.canRedo()).toBe(true)
	})
})

// vim: ts=4
