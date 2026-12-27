// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Edits of the properties panel on several objects: locks, template overrides and undo steps. */

import { createEditor, type EditFn } from '@cloudillo/crdt'
import i18next from 'i18next'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { initReactI18next } from 'react-i18next'
import * as Y from 'yjs'

import { useSelectionEdit } from '../components/PropertiesPanel/common-value'
import {
	createCanvasUndo,
	getOrCreateDocument,
	type ObjectId,
	type PrezilloObject,
	resolveObject,
	type StoredObject,
	toObjectId,
	updateObject
} from '../crdt'
import { EditProvider } from '../hooks/useEdit'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const [A, B, LOCKED, PROTO, INST, OWN] = ['A', 'B', 'K', 'P', 'I', 'O'].map(toObjectId)
let root: Root | undefined

beforeAll(() =>
	i18next.use(initReactI18next).init({
		lng: 'en',
		keySeparator: '@',
		nsSeparator: '$',
		resources: { en: { translation: {} } }
	})
)
afterEach(() => act(() => root?.unmount()))

function load(objectIds: ObjectId[]) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	const set = (id: ObjectId, stored: object) =>
		doc.o.set(id, { t: 'R', ...stored } as unknown as StoredObject)
	const box = { xy: [0, 0], wh: [100, 50] }
	set(A, box)
	set(B, box)
	set(LOCKED, { ...box, k: true })
	set(PROTO, { ...box, s: { f: '#ff0000', sw: 5 } })
	set(INST, { proto: PROTO })
	set(OWN, { proto: PROTO, s: { sw: 9 } })

	const undo = createCanvasUndo(yDoc, doc)
	const editor = createEditor({ yDoc, undo, canEdit: () => true })
	const edit: EditFn = (fn, mergeKey) => editor.edit(null, fn, mergeKey)
	const notices: string[] = []
	const objects = objectIds.map((id) => resolveObject(doc, id)!)
	let result!: ReturnType<typeof useSelectionEdit>
	function Harness() {
		result = useSelectionEdit({ doc, yDoc, objects, onNotice: (text) => notices.push(text) })
		return null
	}
	root = createRoot(document.createElement('div'))
	act(() => root?.render(h(EditProvider, { value: edit }, h(Harness))))
	return {
		undo,
		notices,
		selection: () => result,
		stored: (id: ObjectId) => doc.o.get(id),
		rename: ({ id }: PrezilloObject) => updateObject(yDoc, doc, id, { name: 'New' })
	}
}

it('writes to every object as one undo step', () => {
	const { undo, notices, selection, stored, rename } = load([A, B])
	selection().writeEach(rename)
	expect([stored(A)?.n, stored(B)?.n]).toEqual(['New', 'New'])
	expect(undo.undoStack).toHaveLength(1)
	expect(notices).toEqual([])
})

it('skips locked objects and tells how many', () => {
	const { notices, selection, stored, rename } = load([A, LOCKED])
	selection().writeEach(rename)
	expect([stored(A)?.n, stored(LOCKED)?.n]).toEqual(['New', undefined])
	expect(notices).toEqual(['1 object skipped — locked'])
})

it('unlocks an inherited group before the write, and keeps an existing override', () => {
	const { undo, selection, stored } = load([INST, OWN])
	const seen: unknown[] = []
	selection().overrideEach('shapeStyle', ({ id }) => {
		seen.push(stored(id)?.s)
	})
	expect(seen).toEqual([{ f: '#ff0000', sw: 5 }, { sw: 9 }])
	expect(undo.undoStack).toHaveLength(1)
})

it('clears the override with the marker, as one undo step', () => {
	const { undo, selection, stored } = load([INST, OWN])
	expect(selection().groupMarker('shapeStyle')).toMatchObject({
		isInstance: true,
		isLocked: false
	})
	selection().groupMarker('shapeStyle').onReset()
	expect(stored(OWN)).not.toHaveProperty('s')
	expect(selection().groupMarker('shapeStyle').isLocked).toBe(true)
	expect(undo.undoStack).toHaveLength(1)
})

// vim: ts=4
