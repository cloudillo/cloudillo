// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The pointer drag in progress, and how it changes. Pure: pointer.ts reads the events and applies
// what `endDrag` returns, draw.ts paints the preview.

import type { RankRange } from '../model/range'
import { fillTarget } from './fill'
import { moveTarget } from './move'
import { type Axis, dragSize } from './resize'
import type { CellPos } from './selection'

/** Extending the selection by cells or whole lines */
interface SelectDrag {
	kind: 'cell' | 'row' | 'col'
}

/** Pointing a formula reference: the cell it started on */
interface PointDrag {
	kind: 'point'
	from: CellPos
}

/** A header edge: pointer start px, the rank's size at start and now */
interface ResizeDrag {
	kind: 'resize'
	axis: Axis
	rank: number
	from: number
	start: number
	size: number
}

/** The fill handle: the source range and the range it would fill */
interface FillDrag {
	kind: 'fill'
	from: RankRange
	to: RankRange
}

/** The grabbed range, the grab cell inside it, the drop top-left */
interface MoveDrag {
	kind: 'move'
	from: RankRange
	grab: CellPos
	to: CellPos
}

export type Drag = SelectDrag | PointDrag | ResizeDrag | FillDrag | MoveDrag

/** What a finished drag writes */
export type DragEnd =
	| { kind: 'resize'; axis: Axis; rank: number; size: number }
	| { kind: 'fill'; from: RankRange; to: RankRange }
	| { kind: 'move'; from: RankRange; to: CellPos }

/** The pointer is at canvas px (x, y) */
export const resizeTo = (d: ResizeDrag, x: number, y: number): ResizeDrag => ({
	...d,
	size: dragSize(d.start, (d.axis === 'col' ? x : y) - d.from)
})

/** The pointer is over the cell (r, c) */
export const dragOver = (d: FillDrag | MoveDrag, r: number, c: number): FillDrag | MoveDrag =>
	d.kind === 'fill'
		? { ...d, to: fillTarget(d.from, r, c) }
		: { ...d, to: moveTarget(d.grab, r, c) }

/** Null: nothing to write. `cancelled` = the browser took the pointer away (`pointercancel`) */
export function endDrag(d: Drag | null, cancelled: boolean): DragEnd | null {
	if (!d || cancelled) return null
	switch (d.kind) {
		case 'resize': {
			const { kind, axis, rank, size } = d
			return size === d.start ? null : { kind, axis, rank, size }
		}
		case 'fill': // `fillTarget` gives the source itself while the pointer is inside it
			return d.to === d.from ? null : { kind: d.kind, from: d.from, to: d.to }
		case 'move':
			return d.to.r === d.from.r0 && d.to.c === d.from.c0
				? null
				: { kind: d.kind, from: d.from, to: d.to }
		default:
			return null
	}
}

// vim: ts=4
