// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Moving an object with the select tool is ONE gesture: a press on an unselected object selects it
 * and picks it up. What keeps that from nudging things on every stray click is the screen-space
 * threshold below which a press is still just a click - which is what most of this file is about.
 */

import { act, renderHook } from '@testing-library/react'
import * as React from 'react'
import * as Y from 'yjs'

import { getOrCreateDocument } from '../crdt/document.js'
import type { ObjectId } from '../crdt/ids.js'
import { toObjectId } from '../crdt/ids.js'
import { getObject } from '../crdt/object-ops.js'
import type { StoredObject, YIdealloDocument } from '../crdt/stored-types.js'
import { useSelectHandler } from '../hooks/useSelectHandler.js'

const BOX = toObjectId('box1')
/** Clear of BOX, so stacking cannot be what moves the two together */
const OTHER = toObjectId('box2')

function addStored(doc: YIdealloDocument, id: string, stored: StoredObject) {
	doc.o.set(id, stored)
	doc.r.push([id])
}

/**
 * The hook plus the selection state its caller owns, so `selectObject` really does change what the
 * next render sees - the arming path reads `selectedIds` and the tests assert on it.
 */
function setup(
	opts: { locked?: boolean; scale?: number; selected?: boolean; pair?: boolean } = {}
) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc)
	addStored(doc, BOX, {
		t: 'R',
		xy: [0, 0],
		wh: [100, 100],
		...(opts.locked ? { lk: true } : {})
	})
	if (opts.pair) addStored(doc, OTHER, { t: 'R', xy: [300, 0], wh: [100, 100] })

	/** What went out on the wire, with the position in the document at that moment */
	const sent: { editing: unknown; x: number | undefined }[] = []
	const record = (editing: unknown) => sent.push({ editing, x: doc.o.get(BOX)?.xy[0] })
	const live = {
		publish: (patch: Record<string, unknown>) => record(patch.editing),
		clear: () => record(undefined),
		dispose: () => {}
	}

	let renders = 0
	const view = renderHook(
		({ enabled }: { enabled: boolean }) => {
			renders++
			const [selectedIds, setSelectedIds] = React.useState<Set<ObjectId>>(
				() => new Set(opts.pair ? [BOX, OTHER] : opts.selected ? [BOX] : [])
			)
			const selectObject = React.useCallback((id: ObjectId, addToSelection?: boolean) => {
				setSelectedIds((prev) => (addToSelection ? new Set([...prev, id]) : new Set([id])))
			}, [])
			const clearSelection = React.useCallback(() => setSelectedIds(new Set()), [])
			const handler = useSelectHandler({
				yDoc,
				doc,
				edit: (fn) => yDoc.transact(fn, yDoc.clientID),
				live,
				selectedIds,
				selectObject,
				clearSelection,
				enabled,
				scale: opts.scale
			})
			return { handler, selectedIds }
		},
		{ initialProps: { enabled: true } }
	)

	const down = (x: number, y: number) => {
		act(() => {
			view.result.current.handler.handlePointerDown(x, y)
		})
	}
	const move = (x: number, y: number) => {
		act(() => {
			view.result.current.handler.handlePointerMove(x, y)
		})
	}
	const up = () => {
		act(() => {
			view.result.current.handler.handlePointerUp()
		})
	}
	/** Where the object actually ended up, straight out of the CRDT */
	const position = (id: ObjectId = BOX): [number, number] => {
		const obj = getObject(doc, id)
		return [obj?.x ?? Number.NaN, obj?.y ?? Number.NaN]
	}

	return { yDoc, doc, view, sent, down, move, up, position, renderCount: () => renders }
}

describe('useSelectHandler drag', () => {
	it('selects and moves an unselected object in a single gesture', () => {
		const { view, down, move, up, position } = setup()

		down(50, 50)
		move(60, 55)
		up()

		expect(view.result.current.selectedIds).toEqual(new Set([BOX]))
		expect(position()).toEqual([10, 5])
	})

	/** The reason the old two-gesture rule existed: a click that wobbles must not displace anything */
	it('treats a press under the threshold as a click, leaving the object where it was', () => {
		const { view, down, move, up, position, doc } = setup()

		down(50, 50)
		move(52, 50)
		up()

		expect(view.result.current.selectedIds).toEqual(new Set([BOX]))
		expect(position()).toEqual([0, 0])
		// Not merely back where it started - nothing was ever written
		expect(doc.o.get(BOX)?.xy).toEqual([0, 0])
	})

	it('still drags an already-selected object', () => {
		const { down, move, up, position } = setup({ selected: true })

		down(50, 50)
		move(70, 50)
		up()

		expect(position()).toEqual([20, 0])
	})

	it('moves every selected object when one of them is dragged, and keeps the selection', () => {
		const { view, down, move, up, position } = setup({ pair: true })

		down(50, 50)
		move(70, 55)
		up()

		expect(position(BOX)).toEqual([20, 5])
		expect(position(OTHER)).toEqual([320, 5])
		expect(view.result.current.selectedIds).toEqual(new Set([BOX, OTHER]))
	})

	it('collapses a multi-selection to the clicked object, on release', () => {
		const { view, down, up, position } = setup({ pair: true })

		down(350, 50)
		expect(view.result.current.selectedIds).toEqual(new Set([BOX, OTHER]))
		up()

		expect(view.result.current.selectedIds).toEqual(new Set([OTHER]))
		expect(position(BOX)).toEqual([0, 0])
		expect(position(OTHER)).toEqual([300, 0])
	})

	it('selects a locked object without moving it', () => {
		const { view, down, move, up, position } = setup({ locked: true })

		down(50, 50)
		move(90, 90)
		up()

		expect(view.result.current.selectedIds).toEqual(new Set([BOX]))
		expect(position()).toEqual([0, 0])
	})

	/** The property bar hides on isPressed, so it must cover the whole press and only movable objects */
	it('reports isPressed from press to release on a movable object only', () => {
		const { view, down, move, up } = setup()

		down(50, 50)
		expect(view.result.current.handler.isPressed).toBe(true)
		move(70, 50)
		expect(view.result.current.handler.isPressed).toBe(true)
		up()
		expect(view.result.current.handler.isPressed).toBe(false)

		const locked = setup({ locked: true })
		locked.down(50, 50)
		expect(locked.view.result.current.handler.isPressed).toBe(false)
		locked.up()
	})

	/**
	 * The threshold is in SCREEN pixels, so the same world delta is a drag when zoomed in and a
	 * click when zoomed out - the slop follows the hand, not the document.
	 */
	it('measures the threshold in screen space', () => {
		const zoomedIn = setup({ scale: 4 })
		zoomedIn.down(50, 50)
		zoomedIn.move(52, 50)
		zoomedIn.up()
		expect(zoomedIn.position()).toEqual([2, 0])

		const zoomedOut = setup({ scale: 0.25 })
		zoomedOut.down(50, 50)
		zoomedOut.move(52, 50)
		zoomedOut.up()
		expect(zoomedOut.position()).toEqual([0, 0])
	})

	/**
	 * Every pointer move reaches the handler TWICE - once as the tool move, once from the cursor
	 * broadcast - so the promotion has to be idempotent or the object travels twice as far.
	 */
	it('commits one translation when every move is delivered twice', () => {
		const { down, move, up, position } = setup()

		down(50, 50)
		move(55, 50)
		move(55, 50)
		move(70, 50)
		move(70, 50)
		up()

		expect(position()).toEqual([20, 0])
	})

	/**
	 * The duplicate delivery must also be free. Left unguarded it allocated a fresh DragState per
	 * frame, and the resulting setState-per-passive-flush is what made React log "Maximum update
	 * depth exceeded" after ~50 pointer moves of a continuous drag.
	 */
	it('does not re-render for the duplicate delivery of a move', () => {
		const { view, down, move, up, renderCount } = setup()

		down(50, 50)
		move(70, 50)

		const offset = view.result.current.handler.dragOffset
		const before = renderCount()

		move(70, 50)

		expect(renderCount()).toBe(before)
		expect(view.result.current.handler.dragOffset).toBe(offset)
		expect(offset).toMatchObject({ dx: 20, dy: 0 })

		up()
	})

	/** A gesture that starts exactly where the previous one ended must still move the object */
	it('drags again from the point the last gesture ended', () => {
		const { down, move, up, position } = setup()

		down(50, 50)
		move(70, 50)
		up()
		expect(position()).toEqual([20, 0])

		down(70, 50)
		move(90, 50)
		up()
		expect(position()).toEqual([40, 0])
	})
})

describe('useSelectHandler live preview', () => {
	it('sends the target of every dragged object, and clears after the commit', () => {
		const { sent, down, move, up } = setup({ pair: true })

		down(50, 50)
		expect(sent).toEqual([])
		move(70, 55)
		up()

		expect(sent).toEqual([
			{
				editing: {
					action: 'drag',
					objects: [
						{ id: BOX, x: 20, y: 5, width: 100, height: 100 },
						{ id: OTHER, x: 320, y: 5, width: 100, height: 100 }
					],
					// For clients up to 0.8.23
					objectIds: [BOX, OTHER],
					dx: 20,
					dy: 5
				},
				x: 0
			},
			{ editing: undefined, x: 20 }
		])
	})

	it('drops the drag and its preview when the tool is switched off', () => {
		const { view, sent, down, move, up, position } = setup()

		down(50, 50)
		move(70, 50)
		view.rerender({ enabled: false })
		expect(sent.at(-1)?.editing).toBeUndefined()

		view.rerender({ enabled: true })
		const count = sent.length
		move(90, 50)
		up()
		expect(sent).toHaveLength(count)
		expect(position()).toEqual([0, 0])
	})
})

// vim: ts=4
