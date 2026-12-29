// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** "Pin to screen" in the layout section: for several objects, and for instances of a pinned one */

import { createEditor, type EditFn } from '@cloudillo/crdt'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import { LayoutSection } from '../components/PropertiesPanel/LayoutSection'
import {
	createCanvasUndo,
	getObject,
	getOrCreateDocument,
	resolveObject,
	type StoredObject,
	toObjectId,
	toTemplateId,
	toViewId
} from '../crdt'
import { EditProvider } from '../hooks/useEdit'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const V1 = toViewId('V1')
const TPL = toTemplateId('TPL')
const A = toObjectId('A')
const B = toObjectId('B')
const PROTO = toObjectId('P')
const INST = toObjectId('I')

let cleanUp = () => {}
afterEach(() => cleanUp())

/** On V1: A, B and I, an instance of the pinned template object P */
function setup(ids: Array<typeof A>, own: object = {}) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, false)
	doc.v.set(V1, { name: 'One', width: 1920, height: 1080, tpl: TPL })
	doc.vo.push([V1])
	doc.tpl.set(TPL, { n: 'Template', w: 1920, h: 1080 })
	doc.tpo.set(TPL, Y.Array.from<string>([PROTO]))
	const add = (id: string, record: object) => {
		doc.o.set(id, record as StoredObject)
		doc.r.push([[0, id]])
	}
	const box = { t: 'R', xy: [0, 0], wh: [10, 10] }
	add(A, { ...box, vi: V1, ...own })
	add(B, { ...box, vi: V1 })
	add(PROTO, { ...box, pin: true })
	add(INST, { t: 'R', vi: V1, proto: PROTO })

	const editor = createEditor({ yDoc, undo: createCanvasUndo(yDoc, doc), canEdit: () => true })
	const host = document.body.appendChild(document.createElement('div'))
	const root = createRoot(host)
	const render = () =>
		root.render(
			<EditProvider value={edit}>
				<LayoutSection
					doc={doc}
					yDoc={yDoc}
					objects={ids.map((id) => getObject(doc, id)!)}
				/>
			</EditProvider>
		)
	const edit: EditFn = (fn, mergeKey) => {
		const result = editor.edit(null, fn, mergeKey)
		render()
		return result
	}
	act(render)
	cleanUp = () => {
		act(() => root.unmount())
		host.remove()
	}

	const toggle = () => host.querySelector<HTMLInputElement>('input[type="checkbox"]')!
	return {
		doc,
		/** The label and whether it is on */
		shown: () => [toggle().closest('label')?.textContent, toggle().checked],
		click: () => act(() => toggle().click()),
		pinned: (...ids: Array<typeof A>) => ids.map((id) => resolveObject(doc, id)?.pinned)
	}
}

it('pins and unpins all selected objects', () => {
	const { click, shown, pinned } = setup([A, B])
	expect(shown()).toEqual(['Pin to screen', false])
	click()
	expect([shown(), pinned(A, B)]).toEqual([
		['Pin to screen', true],
		[true, true]
	])
	click()
	expect(shown()).toEqual(['Pin to screen', false])
	expect(pinned(A, B)).not.toContain(true)
})

it('pins all of a mixed selection', () => {
	const { click, shown, pinned } = setup([A, B], { pin: true })
	expect(shown()).toEqual(['Pin to screen · Mixed', false])
	click()
	expect([shown(), pinned(A, B)]).toEqual([
		['Pin to screen', true],
		[true, true]
	])
})

it('unpins an instance of a pinned template object, which stays pinned', () => {
	const { doc, click, shown, pinned } = setup([INST])
	expect(shown()).toEqual(['Pin to screen', true])
	click()
	expect(shown()).toEqual(['Pin to screen', false])
	expect(doc.o.get(INST)).toEqual({ t: 'R', vi: V1, proto: PROTO, pin: false })
	expect(pinned(PROTO)).toEqual([true])
})

// vim: ts=4
