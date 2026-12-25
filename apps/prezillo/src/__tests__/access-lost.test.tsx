// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Closing the text editor. When write access is lost it closes and the document is not touched: Quill
 * writes past `edit`, so refusing edits is not enough. Opening and closing never undoes anything.
 */

import { createEditor } from '@cloudillo/crdt'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import { createCanvasUndo, getOrCreateDocument, type ObjectId, toObjectId } from '../crdt'
import type { StoredObject } from '../crdt/stored-types'
import type { UsePrezilloDocumentResult } from '../hooks/usePrezilloDocument'
import { type UseTextEditingResult, useTextEditing } from '../hooks/useTextEditing'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const T = toObjectId('T1')
/** Instance of T */
const INST = toObjectId('I1')

let unmount = () => {}
afterEach(() => unmount())

/** A text object without a `Y.Text` of its own yet, so that opening the editor writes one */
function setup() {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	doc.o.set(T, { t: 'T', xy: [0, 0], wh: [300, 40] } as unknown as StoredObject)

	doc.o.set(INST, { t: 'T', proto: T } as unknown as StoredObject)
	doc.rt.set(INST, new Y.Text())

	const access = { current: 'write' as 'write' | 'read' }
	const undo = createCanvasUndo(yDoc, doc)
	const editor = createEditor<ObjectId[]>({
		yDoc,
		undo,
		canEdit: () => access.current === 'write'
	})
	const selectedIds = new Set([T])
	const edit = <R,>(fn: () => R): R | undefined => editor.edit([...selectedIds], fn)

	const shown: { hook?: UseTextEditingResult } = {}
	const Probe = () => {
		const prezillo = {
			yDoc,
			doc,
			selectedIds,
			edit,
			docEditor: editor,
			undoManager: undo,
			cloudillo: { access: access.current }
		} as unknown as UsePrezilloDocumentResult
		shown.hook = useTextEditing({ prezillo })
		return null
	}
	const root = createRoot(document.createElement('div'))
	const render = () => act(() => root.render(<Probe />))
	render()
	unmount = () => {
		act(() => root.unmount())
		editor.destroy()
		undo.destroy()
	}

	return {
		yDoc,
		doc,
		undo,
		edit,
		hook: () => shown.hook!,
		editing: () => shown.hook?.editingTextId,
		open: (id = T) => act(() => shown.hook?.startTextEdit(id)),
		save: () => act(() => shown.hook?.handleTextEditSave()),
		loseAccess: () => {
			access.current = 'read'
			render()
		},
		stateVector: () => Y.encodeStateVector(yDoc)
	}
}

describe('losing write access', () => {
	it('closes the open editor without writing', () => {
		const { doc, editing, open, loseAccess, stateVector } = setup()
		open()
		expect(editing()).toBe(T)
		// More text than the box holds: its height is not written either
		doc.rt.get(T)?.insert(0, 'line\n'.repeat(20))

		const before = stateVector()
		loseAccess()
		expect(editing()).toBeNull()
		expect(stateVector()).toEqual(before)
		expect(doc.o.get(T)?.wh).toEqual([300, 40])
	})

	it('opens nothing once access is gone', () => {
		const { doc, editing, open, loseAccess, stateVector } = setup()
		loseAccess()
		const before = stateVector()
		open()
		expect(editing()).toBeNull()
		expect(stateVector()).toEqual(before)
		expect(doc.rt.has(T)).toBe(false)
	})
})

describe('closing the editor', () => {
	function withTemplateText() {
		const s = setup()
		s.doc.rt.set(T, new Y.Text('Template'))
		return s
	}

	it('writes nothing when nothing was typed; the template text is only a hint', () => {
		const { doc, undo, editing, hook, open, save, stateVector } = withTemplateText()
		const before = stateVector()
		open(INST)
		expect(hook().editingText).toBe(doc.rt.get(INST))
		expect(hook().editingText?.length).toBe(0)
		expect(hook().editingHint).toBe('Template')
		save()
		expect(editing()).toBeNull()
		expect(hook().editingHint).toBe('')
		expect(stateVector()).toEqual(before)
		expect(undo.undoStack).toHaveLength(0)
	})

	it('has no hint for own text', () => {
		const { hook, open } = withTemplateText()
		open(T)
		expect(hook().editingHint).toBe('')
	})

	it('creates a missing entry outside the undo stack', () => {
		const { doc, undo, open } = withTemplateText()
		doc.rt.delete(INST)
		open(INST)
		expect(doc.rt.get(INST)?.length).toBe(0)
		expect(undo.undoStack).toHaveLength(0)
	})

	it('keeps an edit of something else made meanwhile', () => {
		const { doc, undo, edit, open, save } = withTemplateText()
		open(INST)
		edit(() => doc.o.set(T, { ...doc.o.get(T)!, r: 10 }))
		save()
		expect(doc.o.get(T)?.r).toBe(10)
		expect(undo.undoStack).toHaveLength(1)
	})

	it('the open editor moves to the entry of a peer that replaced it', () => {
		const { doc, hook, open } = withTemplateText()
		open(INST)
		const theirs = new Y.Text('Theirs')
		act(() => {
			doc.rt.set(INST, theirs)
		})
		expect(hook().editingText).toBe(theirs)
	})
})

// vim: ts=4
