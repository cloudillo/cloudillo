// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** "Reset all" at a step leaves pivot and crop alone: they belong to the whole slide. */

import { createEditor, type EditFn } from '@cloudillo/crdt'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import { ObjectHeader } from '../components/PropertiesPanel/ObjectHeader'
import {
	createCanvasUndo,
	getOrCreateDocument,
	resolveObject,
	type StoredObject,
	toObjectId
} from '../crdt'
import { EditProvider } from '../hooks/useEdit'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PROTO = toObjectId('P1')
const ID = toObjectId('I1')
const CROPPED = { wh: [50, 50], cp: [0, 0, 0.5, 1] }

/** Presses "Reset all" of an image with these overrides; returns the button and what is stored */
async function resetAll(own: object, stepActive?: boolean) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	const template = { t: 'I', xy: [0, 0], wh: [100, 50], fid: 'f1' }
	doc.o.set(PROTO, template as unknown as StoredObject)
	doc.o.set(ID, { t: 'I', proto: PROTO, ...own } as unknown as StoredObject)
	const editor = createEditor({
		yDoc,
		undo: createCanvasUndo(yDoc, doc),
		canEdit: () => true
	})
	const edit: EditFn = (fn, mergeKey) => editor.edit(null, fn, mergeKey)

	const host = document.createElement('div')
	const root = createRoot(host)
	const object = resolveObject(doc, ID)
	if (!object) throw new Error('no object')
	act(() =>
		root.render(
			<EditProvider value={edit}>
				<ObjectHeader doc={doc} yDoc={yDoc} objects={[object]} stepActive={stepActive} />
			</EditProvider>
		)
	)
	const button = [...host.querySelectorAll('button')].find((el) => el.textContent === 'Reset all')
	if (!button) throw new Error('no button')
	const blocked = button.disabled || button.getAttribute('aria-disabled') === 'true'
	await act(async () => {
		button.click()
		// The button acts after its press animation
		await new Promise((resolve) => setTimeout(resolve, 300))
	})
	act(() => root.unmount())
	return { blocked, stored: doc.o.get(ID) }
}

it('keeps pivot, crop and the size of the crop at a step, and resets the rest', async () => {
	const { blocked, stored } = await resetAll({ ...CROPPED, pv: [0, 0], o: 0.5 }, true)
	expect(blocked).toBe(false)
	expect(stored).toEqual({ t: 'I', proto: PROTO, ...CROPPED, pv: [0, 0] })
})

it('resets the size of an uncropped image at a step', async () => {
	const { stored } = await resetAll({ wh: [50, 50] }, true)
	expect(stored).toEqual({ t: 'I', proto: PROTO })
})

it('is blocked at a step if only the pivot is overridden', async () => {
	const { blocked, stored } = await resetAll({ pv: [0, 0] }, true)
	expect(blocked).toBe(true)
	expect(stored).toHaveProperty('pv', [0, 0])
})

it('resets everything on the slide', async () => {
	const { blocked, stored } = await resetAll({ ...CROPPED, pv: [0, 0], o: 0.5 })
	expect(blocked).toBe(false)
	expect(stored).toEqual({ t: 'I', proto: PROTO })
})

// vim: ts=4
