// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The properties panel writes through the guarded `edit`: a value still pending when write access goes
 * is dropped.
 */

import { createEditor, type EditFn } from '@cloudillo/crdt'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import { QRCodeSection } from '../components/PropertiesPanel/QRCodeSection'
import { createCanvasUndo, getOrCreateDocument, resolveObject, toObjectId } from '../crdt'
import type { StoredObject } from '../crdt/stored-types'
import { EditProvider } from '../hooks/useEdit'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const QR = toObjectId('Q1')

/** Types a URL into the panel, then closes it with or without write access */
function closeWithPendingUrl(access: boolean) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	doc.o.set(QR, { t: 'Q', xy: [0, 0], wh: [100, 100], url: 'old' } as unknown as StoredObject)
	let canEdit = true
	const undo = createCanvasUndo(yDoc, doc)
	const editor = createEditor({ yDoc, undo, canEdit: () => canEdit })
	const edit: EditFn = (fn, mergeKey) => editor.edit(null, fn, mergeKey)

	const host = document.createElement('div')
	const root = createRoot(host)
	act(() =>
		root.render(
			<EditProvider value={edit}>
				<QRCodeSection doc={doc} yDoc={yDoc} object={resolveObject(doc, QR)!} />
			</EditProvider>
		)
	)
	const input = host.querySelector<HTMLInputElement>('input[placeholder^="https"]')!
	act(() => {
		// Past React's own setter, or it sees no change
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(
			input,
			'new'
		)
		input.dispatchEvent(new Event('input', { bubbles: true }))
	})
	canEdit = access
	const before = Y.encodeStateVector(yDoc)
	act(() => root.unmount())
	return { doc, undo, changed: !Buffer.from(before).equals(Y.encodeStateVector(yDoc)) }
}

it('writes a pending URL on close, as an undo step', () => {
	const { doc, undo } = closeWithPendingUrl(true)
	expect(doc.o.get(QR)).toHaveProperty('url', 'new')
	expect(undo.undoStack).toHaveLength(1)
})

it('drops it once access is gone', () => {
	const { doc, changed } = closeWithPendingUrl(false)
	expect(changed).toBe(false)
	expect(doc.o.get(QR)).toHaveProperty('url', 'old')
})

// vim: ts=4
