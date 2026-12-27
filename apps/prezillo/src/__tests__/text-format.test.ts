// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Bold, italic and underline on whole objects, when no text editor is open. */

import { createEditor } from '@cloudillo/crdt'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import * as Y from 'yjs'

import {
	createCanvasUndo,
	getOrCreateDocument,
	type ObjectId,
	type StoredObject,
	toObjectId
} from '../crdt'
import { type UseTextFormatResult, useTextFormat } from '../hooks/useTextFormat'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const [A, B, LOCKED, RECT, PROTO, INST] = ['A', 'B', 'K', 'R', 'P', 'I'].map(toObjectId)
let root: Root | undefined

afterEach(() => act(() => root?.unmount()))

function load(objectIds: ObjectId[]) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	const set = (id: ObjectId, stored: object) =>
		doc.o.set(id, { xy: [0, 0], wh: [100, 50], ...stored } as unknown as StoredObject)
	set(A, { t: 'T', ts: { fw: 'bold' } })
	set(B, { t: 'T' })
	set(LOCKED, { t: 'T', k: true })
	set(RECT, { t: 'R' })
	set(PROTO, { t: 'T', ts: { fw: 'bold' } })
	doc.o.set(INST, { t: 'T', proto: PROTO } as unknown as StoredObject)

	const undo = createCanvasUndo(yDoc, doc)
	const editor = createEditor({ yDoc, undo, canEdit: () => true })
	let result!: UseTextFormatResult
	function Harness() {
		result = useTextFormat({
			edit: (fn, mergeKey) => editor.edit(null, fn, mergeKey),
			yDoc,
			doc,
			objectIds
		})
		return null
	}
	const render = () => act(() => root?.render(h(Harness)))
	root = createRoot(document.createElement('div'))
	render()
	return {
		undo,
		weight: (id: ObjectId) => doc.o.get(id)?.ts?.fw,
		stored: (id: ObjectId) => doc.o.get(id),
		isBold: () => result.active.bold,
		toggleBold() {
			act(() => result.toggle('bold'))
			render()
		}
	}
}

it('turns bold on for a mixed selection, then off, each as one undo step', () => {
	const { undo, weight, isBold, toggleBold } = load([A, B])
	expect(isBold()).toBe(false)
	toggleBold()
	expect([weight(A), weight(B)]).toEqual(['bold', 'bold'])
	expect(isBold()).toBe(true)
	expect(undo.undoStack).toHaveLength(1)

	toggleBold()
	expect([weight(A), weight(B)]).toEqual([undefined, undefined])
	expect(undo.undoStack).toHaveLength(2)
	undo.undo()
	expect([weight(A), weight(B)]).toEqual(['bold', 'bold'])
})

it("stores an explicit off on an instance, or the template's bold would come back", () => {
	const { weight, toggleBold, isBold } = load([INST])
	expect(isBold()).toBe(true)
	toggleBold()
	expect(weight(INST)).toBe('normal')
	expect(weight(PROTO)).toBe('bold')
	expect(isBold()).toBe(false)
})

it('leaves locked objects and objects without text alone', () => {
	const { weight, stored, toggleBold } = load([B, LOCKED, RECT])
	const before = [stored(LOCKED), stored(RECT)]
	toggleBold()
	expect(weight(B)).toBe('bold')
	expect([stored(LOCKED), stored(RECT)]).toEqual(before)
})

// vim: ts=4
