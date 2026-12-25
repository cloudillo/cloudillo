// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	type Bounds,
	calculateResizedPosition,
	initResizeState,
	type Point,
	type ResizeHandle
} from 'react-svg-canvas'

/**
 * Where a dragged box goes when it gets another height than the drag gave it: its bottom edge stays
 * under a top handle, its top edge otherwise.
 *
 * @param pivot relative to the box, 0..1
 * @param rotation in degrees
 */
export function refitHeight(
	box: Bounds,
	height: number,
	handle: ResizeHandle,
	pivot: Point,
	rotation: number
): Point {
	const state = initResizeState(
		{ x: 0, y: 0 },
		handle.startsWith('n') ? 'n' : 's',
		box,
		pivot,
		rotation
	)
	const { x, y } = calculateResizedPosition(
		box.width,
		height,
		state.anchor,
		state.pivot,
		state.anchorScreenPos,
		state.rotationMatrix
	)
	return { x, y }
}

// vim: ts=4
