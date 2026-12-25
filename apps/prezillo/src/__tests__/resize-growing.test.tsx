// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Dragging a side handle of a rotated text box that grows: the text rewraps, the height follows, and
 * the edge opposite to the growth stays where it is. jsdom has no layout, so the text height is stubbed.
 */

import { clearTextMeasurements } from '@cloudillo/canvas-text'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { type Bounds, rotatePointAroundCenter } from 'react-svg-canvas'
import * as Y from 'yjs'

import { getOrCreateDocument, resolveObject, toObjectId } from '../crdt'
import type { StoredObject } from '../crdt/stored-types'
import {
	type UseInteractionHooksOptions,
	type UseInteractionHooksResult,
	useInteractionHooks
} from '../hooks/useInteractionHooks'
import type { TempObjectState } from '../hooks/useObjectDrag'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const BOX = toObjectId('T1')
const ROTATION = 30
const PIVOT = [0.25, 0.75]

let textHeight = 200
HTMLElement.prototype.getBoundingClientRect = () =>
	({ left: 0, top: 0, height: textHeight }) as DOMRect

/** Canvas position of the top left corner */
const topLeft = ({ x, y, width, height }: Bounds) =>
	rotatePointAroundCenter(
		{ x, y },
		{ x: x + width * PIVOT[0], y: y + height * PIVOT[1] },
		ROTATION
	)

it.each(['e', 'w'] as const)('keeps the top edge in place: %s handle', (handle) => {
	clearTextMeasurements()
	textHeight = 200
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	doc.o.set(BOX, {
		t: 'T',
		xy: [100, 100],
		wh: [300, 60],
		r: ROTATION,
		pv: PIVOT,
		tf: 'G'
	} as unknown as StoredObject)
	doc.rt.set(BOX, new Y.Text('Hello'))
	const before = resolveObject(doc, BOX)!
	expect(before.height).toBe(200)

	const previews: TempObjectState[] = []
	const options = {
		prezillo: {
			yDoc,
			doc,
			selectedIds: new Set([BOX]),
			edit: <R,>(fn: () => R) => fn(),
			live: null
		},
		canvasObjects: [before],
		canvasContextRef: { current: null },
		canvasScale: 1,
		templateLayouts: new Map(),
		snapSettings: { settings: {} },
		snapResizeRef: { current: null },
		clearSnaps: () => {},
		isReadOnly: false,
		setTempObjectState: (state: TempObjectState | null) => state && previews.push(state),
		justFinishedInteractionRef: { current: false }
	} as unknown as UseInteractionHooksOptions

	const shown: { hook?: UseInteractionHooksResult } = {}
	const Probe = () => {
		shown.hook = useInteractionHooks(options)
		return null
	}
	const root = createRoot(document.createElement('div'))
	act(() => root.render(<Probe />))

	const pointer = (type: string, clientX: number, clientY: number) =>
		Object.assign(new MouseEvent(type, { clientX, clientY }), { pointerId: 1 })
	const start = Object.assign(pointer('pointerdown', 0, 0), {})
	Object.defineProperty(start, 'target', { value: document.createElement('div') })
	act(() => shown.hook?.handleResizeStart(handle, start as unknown as React.PointerEvent))
	// Narrower along the box's own axis, so the text needs more lines
	textHeight = 260
	const by = handle === 'e' ? -80 : 80
	const rad = (ROTATION * Math.PI) / 180
	const [dx, dy] = [by * Math.cos(rad), by * Math.sin(rad)]
	act(() => {
		window.dispatchEvent(pointer('pointermove', dx, dy))
	})
	act(() => {
		window.dispatchEvent(pointer('pointerup', dx, dy))
	})
	act(() => root.unmount())

	const after = resolveObject(doc, BOX)!
	expect(after.width).toBeCloseTo(220)
	expect(after.height).toBe(260)
	// The height is not the user's, so it is not stored
	expect(doc.o.get(BOX)?.wh?.[1]).toBe(60)

	// The top edge runs along the box's axis; the west handle moves its left end by the drag
	const from = topLeft(before)
	const expected = handle === 'e' ? from : { x: from.x + dx, y: from.y + dy }
	for (const box of [previews.at(-1)!, after]) {
		const at = topLeft(box)
		expect(at.x).toBeCloseTo(expected.x)
		expect(at.y).toBeCloseTo(expected.y)
	}
})

// vim: ts=4
