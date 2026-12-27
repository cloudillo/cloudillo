// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The canvas UndoManager restores every root exactly, covers typing in text objects, and leaves
 * speaker notes to their own UndoManager.
 */

import { QuillBinding } from 'y-quill'
import * as Y from 'yjs'

import {
	applyPreset,
	createCanvasUndo,
	createContainer,
	createObject,
	deleteObject,
	deleteView,
	duplicateObject,
	getOrCreateDocument,
	getOrCreateViewNotes,
	moveContainer,
	moveObject,
	PALETTE_PRESETS,
	reorderContainer,
	reorderObject,
	reorderObjects,
	toViewId,
	updateObject,
	updateObjectPosition,
	updateObjectTextStyle,
	updatePaletteColorSlot
} from '../crdt'

/** Two slides with notes, a layer and a group, two rects and a formatted text object. */
function filled() {
	const yDoc = new Y.Doc()
	const v1 = toViewId('V1')
	const v2 = toViewId('V2')
	for (const id of [v1, v2]) {
		yDoc.getMap('v').set(id, { name: id, x: 0, y: 0, width: 1920, height: 1080 })
		yDoc.getArray<string>('vo').push([id])
	}
	// Not empty: no initializeDocument
	yDoc.getArray('r').push([[0, 'X']])
	const doc = getOrCreateDocument(yDoc, true)

	const layer = createContainer(yDoc, doc, 'layer', { name: 'Layer' })
	const group = createContainer(yDoc, doc, 'group', { name: 'Group' })
	const rect = createObject(yDoc, doc, 'rect', 10, 20, 100, 50, layer, undefined, v1)
	const text = createObject(yDoc, doc, 'text', 30, 40, 200, 60, layer, undefined, v1)
	const top = createObject(yDoc, doc, 'rect', 50, 60, 70, 80, layer, undefined, v1)
	doc.rt
		.get(text)!
		.applyDelta([{ insert: 'Hello ' }, { insert: 'bold', attributes: { bold: true } }])
	getOrCreateViewNotes(yDoc, doc, v1).insert(0, 'Notes')
	applyPreset(yDoc, doc, PALETTE_PRESETS[0])

	return { yDoc, doc, v1, layer, group, rect, text, top }
}

type Filled = ReturnType<typeof filled>

/** Every root but `m`; a new root missing from the undo scope fails here. Text keeps its format. */
function snapshot({ doc }: Filled) {
	const { m: _m, ...roots } = doc
	const json = Object.fromEntries(
		Object.entries(roots).map(([key, root]) => [key, root.toJSON()])
	)
	const deltas = [...doc.rt.entries()].map(([id, text]) => [id, text.toDelta()] as const)
	return { ...json, deltas: Object.fromEntries(deltas) }
}

/** `origin.constructor` and `instanceof` are all the UndoManager looks at. */
const quillOrigin = () => Object.create(QuillBinding.prototype) as QuillBinding

const ops: Array<[string, (f: Filled) => void]> = [
	['add rect', (f) => createObject(f.yDoc, f.doc, 'rect', 0, 0, 10, 10, f.layer)],
	['add text', (f) => createObject(f.yDoc, f.doc, 'text', 0, 0, 10, 10)],
	['delete text with content', (f) => deleteObject(f.yDoc, f.doc, f.text)],
	['duplicate text', (f) => duplicateObject(f.yDoc, f.doc, f.text)],
	['move', (f) => updateObjectPosition(f.yDoc, f.doc, f.rect, 300, 400)],
	['move to another parent', (f) => moveObject(f.yDoc, f.doc, f.rect, f.group)],
	['bring to front', (f) => reorderObjects(f.yDoc, f.doc, [f.rect], 'toFront')],
	['send to back', (f) => reorderObjects(f.yDoc, f.doc, [f.top], 'toBack')],
	['bring forward', (f) => reorderObjects(f.yDoc, f.doc, [f.rect], 'forward')],
	['send backward', (f) => reorderObjects(f.yDoc, f.doc, [f.top], 'backward')],
	['reorder', (f) => reorderObject(f.yDoc, f.doc, f.top, 0)],
	['palette color', (f) => updatePaletteColorSlot(f.yDoc, f.doc, 'accent1', '#123456')],
	['palette preset', (f) => applyPreset(f.yDoc, f.doc, PALETTE_PRESETS[1])],
	['object style', (f) => updateObject(f.yDoc, f.doc, f.rect, { opacity: 0.5, rotation: 30 })],
	['text style', (f) => updateObjectTextStyle(f.yDoc, f.doc, f.text, { fs: 48, fc: '#ff0000' })],
	['add container', (f) => createContainer(f.yDoc, f.doc, 'group', { parentId: f.layer })],
	['move container', (f) => moveContainer(f.yDoc, f.doc, f.group, f.layer)],
	['reorder container', (f) => reorderContainer(f.yDoc, f.doc, f.group, 0)],
	['delete slide with notes', (f) => deleteView(f.yDoc, f.doc, f.v1)]
]

describe('canvas undo', () => {
	it.each(ops)('restores every root: %s', (_name, op) => {
		const f = filled()
		const undo = createCanvasUndo(f.yDoc, f.doc)
		const before = snapshot(f)

		op(f)
		const after = snapshot(f)
		expect(after).not.toEqual(before)
		expect(undo.undoStack).toHaveLength(1)

		undo.undo()
		expect(snapshot(f)).toEqual(before)
		undo.redo()
		expect(snapshot(f)).toEqual(after)
	})

	it('covers typing in a text object', () => {
		const f = filled()
		const undo = createCanvasUndo(f.yDoc, f.doc)
		const before = snapshot(f)

		f.yDoc.transact(() => f.doc.rt.get(f.text)!.insert(0, 'Typed '), quillOrigin())
		expect(f.doc.rt.get(f.text)!.toString()).toBe('Typed Hello bold')

		undo.undo()
		expect(snapshot(f)).toEqual(before)
	})

	it('does not undo the initial content of a new document', () => {
		const yDoc = new Y.Doc()
		// The app creates the UndoManager first and initializes after the sync
		const undo = createCanvasUndo(yDoc, getOrCreateDocument(yDoc, false))
		const doc = getOrCreateDocument(yDoc, true)
		expect(doc.vo).toHaveLength(1)
		expect(undo.undoStack).toHaveLength(0)
	})

	it('ignores typing in speaker notes', () => {
		const f = filled()
		const undo = createCanvasUndo(f.yDoc, f.doc)

		f.yDoc.transact(() => f.doc.vn.get(f.v1)!.insert(0, 'Typed '), quillOrigin())
		expect(f.doc.vn.get(f.v1)!.toString()).toBe('Typed Notes')
		expect(undo.undoStack).toHaveLength(0)
	})
})

// vim: ts=4
