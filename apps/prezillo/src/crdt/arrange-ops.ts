// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Align, distribute, move, scale and rotate several objects at once.
 *
 * Boxes are absolute (canvas) and enclose the objects as rotated. Writes add a delta to the stored,
 * page-relative position, so objects of different slides can be arranged together. A prototype's box
 * is relative to its template: the document does not know where the template is shown.
 *
 * Locked and template-locked objects are never changed, but they count towards the box.
 */
// The delta ignores the rotation and scale of a parent container, as the arrow keys do.
// Nothing creates such containers; if that changes, transform the delta back in `moveBy`/`scaleGroup`.

import { getRotatedBoundsProjection, unionAllBounds } from 'react-svg-canvas'
import type * as Y from 'yjs'

import type { ObjectId } from './ids'
import {
	getObject,
	isLocked,
	resizeObject,
	updateObjectPosition,
	updateObjectRotation
} from './object-ops'
import { isPropertyGroupLocked, type PropertyGroup } from './prototype-ops'
import type { Bounds } from './runtime-types'
import type { YPrezilloDocument } from './stored-types'
import { getAbsoluteBounds } from './transforms'

export type AlignEdge = 'left' | 'center' | 'right' | 'top' | 'middle' | 'bottom'

export interface ArrangeResult {
	/** Objects left alone. One that is both locked and template-locked counts as `locked`. */
	skipped: { template: number; locked: number }
}

type RotatedBox = Bounds & { rotation: number; pivotX: number; pivotY: number }

/** The object's own box on the canvas, with the rotation to apply to it */
function rotatedBox(doc: YPrezilloDocument, id: ObjectId): RotatedBox | undefined {
	const object = getObject(doc, id)
	const bounds = getAbsoluteBounds(doc, id)
	if (!object || !bounds) return undefined
	const { rotation, pivotX, pivotY } = object
	return { ...bounds, rotation, pivotX, pivotY }
}

/** The axis-aligned box around a rotated one */
function enclosingBox(box: RotatedBox): Bounds {
	const p = getRotatedBoundsProjection(box)
	return { x: p.left, y: p.top, width: p.width, height: p.height }
}

function enclosingBoxes(doc: YPrezilloDocument, ids: Iterable<ObjectId>) {
	return [...ids].flatMap((id) => {
		const box = rotatedBox(doc, id)
		return box ? [{ id, box: enclosingBox(box) }] : []
	})
}

/** Calls `write` for each object that may change in all of `groups`, and counts the others */
function writeEach(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	ids: Iterable<ObjectId>,
	groups: PropertyGroup[],
	write: (id: ObjectId) => void
): ArrangeResult {
	const skipped = { template: 0, locked: 0 }
	yDoc.transact(() => {
		for (const id of ids) {
			if (isLocked(doc, id)) skipped.locked++
			else if (groups.some((group) => isPropertyGroupLocked(doc, id, group)))
				skipped.template++
			else write(id)
		}
	}, yDoc.clientID)
	return { skipped }
}

function moveBy(yDoc: Y.Doc, doc: YPrezilloDocument, id: ObjectId, dx: number, dy: number): void {
	// Rounding errors must not write to an object that is already in place
	if (Math.abs(dx) < 1e-6 && Math.abs(dy) < 1e-6) return
	const object = getObject(doc, id)
	if (object) updateObjectPosition(yDoc, doc, id, object.x + dx, object.y + dy)
}

/** The box around all the objects, or null if none has a size */
export function selectionBox(doc: YPrezilloDocument, ids: Iterable<ObjectId>): Bounds | null {
	return unionAllBounds(enclosingBoxes(doc, ids).map(({ box }) => box))
}

/** Align the objects to an edge or the middle of their common box */
export function alignObjects(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	ids: Iterable<ObjectId>,
	edge: AlignEdge
): ArrangeResult {
	const boxes = new Map(enclosingBoxes(doc, ids).map(({ id, box }) => [id, box]))
	const all = unionAllBounds([...boxes.values()])
	return writeEach(yDoc, doc, boxes.keys(), ['position'], (id) => {
		const box = boxes.get(id)
		if (!box || !all) return
		const right = all.x + all.width - (box.x + box.width)
		const bottom = all.y + all.height - (box.y + box.height)
		const left = all.x - box.x
		const top = all.y - box.y
		const [dx, dy] = {
			left: [left, 0],
			center: [(left + right) / 2, 0],
			right: [right, 0],
			top: [0, top],
			middle: [0, (top + bottom) / 2],
			bottom: [0, bottom]
		}[edge]
		moveBy(yDoc, doc, id, dx, dy)
	})
}

/** Make the gaps between the objects equal. The first and the last one stay; needs at least three. */
export function distributeObjects(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	ids: Iterable<ObjectId>,
	axis: 'h' | 'v'
): ArrangeResult {
	const spans = enclosingBoxes(doc, ids)
		.map(({ id, box }) =>
			axis === 'h'
				? { id, start: box.x, size: box.width }
				: { id, start: box.y, size: box.height }
		)
		.sort((a, b) => a.start + a.size / 2 - (b.start + b.size / 2))
	if (spans.length < 3) return { skipped: { template: 0, locked: 0 } }

	const first = spans[0]
	const last = spans[spans.length - 1]
	const filled = spans.reduce((sum, { size }) => sum + size, 0)
	const gap = (last.start + last.size - first.start - filled) / (spans.length - 1)

	const deltas = new Map<ObjectId, number>()
	let next = first.start
	for (const { id, start, size } of spans) {
		deltas.set(id, next - start)
		next += size + gap
	}
	return writeEach(yDoc, doc, deltas.keys(), ['position'], (id) => {
		const delta = deltas.get(id) ?? 0
		moveBy(yDoc, doc, id, axis === 'h' ? delta : 0, axis === 'v' ? delta : 0)
	})
}

export function moveGroup(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	ids: Iterable<ObjectId>,
	dx: number,
	dy: number
): ArrangeResult {
	return writeEach(yDoc, doc, ids, ['position'], (id) => moveBy(yDoc, doc, id, dx, dy))
}

/**
 * Scale positions and sizes about the top-left of `box`, the current `selectionBox` of the objects.
 * An axis on which the box has no extent stays. A rotated object keeps its angle, so when the two
 * axes scale differently it fills the new box only approximately, unless it is at a right angle.
 */
export function scaleGroup(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	ids: Iterable<ObjectId>,
	box: Bounds,
	newW: number,
	newH: number
): ArrangeResult {
	// At least 1: a selection scaled to nothing could not be scaled back
	const sx = box.width ? Math.max(newW, 1) / box.width : 1
	const sy = box.height ? Math.max(newH, 1) / box.height : 1

	return writeEach(yDoc, doc, ids, ['position', 'size'], (id) => {
		const object = getObject(doc, id)
		const old = rotatedBox(doc, id)
		if (!object || !old || (sx === 1 && sy === 1)) return

		// How much the object's own axes stretch: just sx and sy without rotation, swapped at 90°
		const angle = (old.rotation * Math.PI) / 180
		const scaleW = Math.hypot(sx * Math.cos(angle), sy * Math.sin(angle))
		const scaleH = Math.hypot(sx * Math.sin(angle), sy * Math.cos(angle))
		const width = old.width * scaleW
		const height = old.height * scaleH

		// Its centre scales with the group
		const from = enclosingBox(old)
		const to = enclosingBox({ ...old, width, height })
		const cx = box.x + (from.x + from.width / 2 - box.x) * sx
		const cy = box.y + (from.y + from.height / 2 - box.y) * sy

		resizeObject(yDoc, doc, id, {
			x: object.x + cx - (to.x + to.width / 2),
			y: object.y + cy - (to.y + to.height / 2),
			// Only what changes: any height makes a growing text box a fixed one
			...(Math.abs(scaleW - 1) > 1e-9 && { width }),
			...(Math.abs(scaleH - 1) > 1e-9 && { height })
		})
	})
}

/** Set the rotation (degrees) of each object, about its own pivot */
export function rotateEach(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	ids: Iterable<ObjectId>,
	angle: number
): ArrangeResult {
	return writeEach(yDoc, doc, ids, ['rotation'], (id) =>
		updateObjectRotation(yDoc, doc, id, angle)
	)
}

// vim: ts=4
