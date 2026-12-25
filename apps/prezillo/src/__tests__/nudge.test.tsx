// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Arrow keys on the canvas: a held key is one undo step, separate presses are separate steps. */

import { createEditor } from '@cloudillo/crdt'
import { useSelectionEdit } from '@cloudillo/react'
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import * as Y from 'yjs'

import { createCanvasUndo, getOrCreateDocument, type ObjectId, toObjectId } from '../crdt'
import type { StoredObject } from '../crdt/stored-types'
import {
	type UseCanvasEventHandlersOptions,
	useCanvasEventHandlers
} from '../hooks/useCanvasEventHandlers'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ID = toObjectId('R1')

let root: Root
let host: HTMLElement
afterEach(() => {
	act(() => root.unmount())
	host.remove()
})

function setup() {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	doc.o.set(ID, { t: 'R', xy: [0, 0], wh: [100, 100] } as unknown as StoredObject)
	const access = { write: true }
	const undo = createCanvasUndo(yDoc, doc)
	const editor = createEditor<ObjectId[]>({ yDoc, undo, canEdit: () => access.write })

	const selectedIds = new Set([ID])
	const options = {
		canvasObjects: [],
		viewObjects: [],
		isReadOnly: false,
		justFinishedInteractionRef: { current: false },
		objectMenuRef: { current: null }
	}

	function Harness() {
		const selection = useSelectionEdit({ editor, selectedIds, exists: (id) => doc.o.has(id) })
		const prezillo = { yDoc, doc, selectedIds, ...selection }
		const { handleKeyDown } = useCanvasEventHandlers({
			...options,
			prezillo
		} as unknown as UseCanvasEventHandlersOptions)
		return (
			<div className="prezillo-canvas">
				<svg aria-hidden="true" onKeyDown={(evt) => handleKeyDown(evt.nativeEvent)} />
			</div>
		)
	}
	host = document.body.appendChild(document.createElement('div'))
	root = createRoot(host)
	act(() => root.render(<Harness />))

	const press = (repeat = false) => {
		const init = { key: 'ArrowRight', repeat, bubbles: true, cancelable: true }
		act(() => {
			host.querySelector('svg')?.dispatchEvent(new KeyboardEvent('keydown', init))
		})
	}
	return { undo, access, press, x: () => doc.o.get(ID)?.xy[0] }
}

it('merges the repeats of a held key into one undo step', () => {
	const { undo, press, x } = setup()
	press()
	press(true)
	press(true)
	expect(x()).toBe(3)
	expect(undo.undoStack).toHaveLength(1)
	undo.undo()
	expect(x()).toBe(0)
})

it('keeps separate presses as separate steps', () => {
	const { undo, press, x } = setup()
	press()
	press()
	expect(x()).toBe(2)
	expect(undo.undoStack).toHaveLength(2)
})

it('ignores a repeat once access is gone', () => {
	const { undo, access, press, x } = setup()
	press()
	access.write = false
	press(true)
	expect(x()).toBe(1)
	expect(undo.undoStack).toHaveLength(1)
})

// vim: ts=4
