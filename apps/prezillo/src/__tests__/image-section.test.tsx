// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The alt text field writes on blur or unmount, and not to an image locked meanwhile. */

import { createEditor, type EditFn } from '@cloudillo/crdt'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import { ImageSection } from '../components/PropertiesPanel/ImageSection'
import {
	createCanvasUndo,
	getOrCreateDocument,
	type ImageObject,
	resolveObject,
	type StoredObject,
	toObjectId,
	updateObject
} from '../crdt'
import { EditProvider } from '../hooks/useEdit'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const PROTO = toObjectId('P1')
const ID = toObjectId('I1')

/** Types an alt text into the section without leaving the field */
function typeAlt(own: object) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	const box = { t: 'I', xy: [0, 0], wh: [100, 50], fid: 'f1' }
	doc.o.set(PROTO, { ...box, alt: 'Template' } as unknown as StoredObject)
	doc.o.set(ID, { ...box, ...own } as unknown as StoredObject)
	const editor = createEditor({
		yDoc,
		undo: createCanvasUndo(yDoc, doc),
		canEdit: () => true
	})
	const edit: EditFn = (fn, mergeKey) => editor.edit(null, fn, mergeKey)

	const host = document.createElement('div')
	const root = createRoot(host)
	act(() =>
		root.render(
			<EditProvider value={edit}>
				<ImageSection
					doc={doc}
					yDoc={yDoc}
					object={resolveObject(doc, ID) as ImageObject}
				/>
			</EditProvider>
		)
	)
	const field = host.querySelector('textarea')!
	act(() => {
		// Past React's own setter, or it sees no change
		Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
			field,
			'typed '
		)
		field.dispatchEvent(new Event('input', { bubbles: true }))
	})
	return {
		host,
		field,
		close: () => act(() => root.unmount()),
		lock: () => updateObject(yDoc, doc, ID, { locked: true }),
		stored: () => doc.o.get(ID)
	}
}

it('writes a pending text on close', () => {
	const { close, stored } = typeAlt({ alt: 'old' })
	close()
	expect(stored()).toHaveProperty('alt', 'typed')
})

it('drops it if the image was locked meanwhile, and shows the stored text', () => {
	const { field, close, lock, stored } = typeAlt({ alt: 'old' })
	lock()
	// React listens to `focusout` for `onBlur`
	act(() => {
		field.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
	})
	expect(field.value).toBe('old')
	close()
	expect(stored()).toHaveProperty('alt', 'old')
})

it("goes back to the template's text on reset, without the pending one", () => {
	const { host, field, close, stored } = typeAlt({ proto: PROTO, alt: 'old', fid: undefined })
	act(() => host.querySelector<HTMLButtonElement>('.c-property-lock__btn--reset')?.click())
	expect(field.value).toBe('Template')
	close()
	expect(stored()).not.toHaveProperty('alt')
})

// vim: ts=4
