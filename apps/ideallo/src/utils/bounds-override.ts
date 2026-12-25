// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { Bounds, IdealloObject } from '../crdt/index.js'
import { getObjectBounds } from './bounds.js'
import { scaleConnectorTerminals } from './geometry.js'
import { scalePathData } from './path-scaling.js'

/**
 * Map a previewed bounding box onto an object, for the resize preview - the local one in Canvas.tsx
 * and the ghosts of remote users in GhostEditing.tsx.
 * Shapes take the box directly; endpoint and vertex geometry is scaled into it.
 *
 * `originalBounds` is the box the resize started from, threaded down from app.tsx through
 * GeometryOverride. It cannot be measured here: connector routes are derived AFTER this runs, so
 * `getObjectBounds(obj)` would fall back to the tight endpoint box rather than the padded
 * `route.bounds` the commit scales out of.
 */
export function applyBoundsOverride(
	obj: IdealloObject,
	bounds: Bounds,
	rotation?: number,
	pivot?: { x: number; y: number },
	originalBounds?: Bounds
): IdealloObject {
	const rotated = rotation !== undefined ? { rotation } : {}
	// The pivot rides along because a pivot drag compensates the object's position: without the
	// new pivot the renderer would still turn about the OLD one and the shape would visibly jump.
	const pivoted = pivot ? { pivotX: pivot.x, pivotY: pivot.y } : {}
	switch (obj.type) {
		case 'connector': {
			// Same mapper the commit calls (onResizeEnd in app.tsx), out of the same source box.
			const patch = scaleConnectorTerminals(
				obj,
				originalBounds ?? getObjectBounds(obj),
				bounds
			)
			// Fully bound: both terminals are derived, so there is nothing to preview.
			if (!patch) return { ...obj, ...rotated, ...pivoted }
			return {
				...obj,
				...rotated,
				...pivoted,
				...patch
			}
		}
		case 'polygon': {
			const current = obj.vertices
			if (!current.length) return { ...obj, ...rotated, ...pivoted, x: bounds.x, y: bounds.y }
			const xs = current.map((v) => v[0])
			const ys = current.map((v) => v[1])
			const minX = Math.min(...xs)
			const minY = Math.min(...ys)
			const width = Math.max(...xs) - minX
			const height = Math.max(...ys) - minY
			const sx = width ? bounds.width / width : 1
			const sy = height ? bounds.height / height : 1
			return {
				...obj,
				...rotated,
				...pivoted,
				x: bounds.x,
				y: bounds.y,
				vertices: current.map(
					(v) =>
						[bounds.x + (v[0] - minX) * sx, bounds.y + (v[1] - minY) * sy] as [
							number,
							number
						]
				)
			}
		}
		case 'freehand': {
			// FreehandPath ignores width/height, so pathData is scaled, as in the commit (app.tsx
			// onResizeEnd). Both divide by getObjectBounds: a freehand's box is MEASURED from the
			// path and can differ from the stored width/height.
			const src = getObjectBounds(obj)
			const sx = src.width ? bounds.width / src.width : 1
			const sy = src.height ? bounds.height / src.height : 1
			return {
				...obj,
				...rotated,
				...pivoted,
				// pathData is RELATIVE to x/y, and the measured box need not start there, so the
				// origin keeps its offset within the box - the same arithmetic the commit does.
				x: bounds.x + (obj.x - src.x) * sx,
				y: bounds.y + (obj.y - src.y) * sy,
				width: obj.width * sx,
				height: obj.height * sy,
				pathData: scalePathData(obj.pathData, sx, sy)
			}
		}
		default:
			return {
				...obj,
				...rotated,
				...pivoted,
				x: bounds.x,
				y: bounds.y,
				width: bounds.width,
				height: bounds.height
			}
	}
}

// vim: ts=4
