// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Handles on the two ends of a line, in the fixed layer. They replace its selection box. */

import * as React from 'react'
import { type Point, rotatePoint, useSvgCanvas } from 'react-svg-canvas'

import type { Bounds, LineObject } from '../../crdt'
import { onceDragged } from '../../hooks/useObjectDrag'
import { ROTATION_SNAP_ANGLE } from '../../utils/constants'
import { lineEnds } from '../arrow-markers'
import { useHandleDrag } from './CornerRadiusHandle'

type Ends = [Point, Point]

/** An unrotated line */
export type LineGeometry = Bounds & Pick<LineObject, 'points'>

/** The ends of a line where they show, i.e. with its rotation applied */
export function rotatedLineEnds(line: LineObject, box: Bounds): Ends {
	const centre = {
		x: box.x + box.width * line.pivotX,
		y: box.y + box.height * line.pivotY
	}
	const [from, to] = lineEnds(line, box).map(([x, y]) =>
		rotatePoint({ x, y }, centre, line.rotation)
	)
	return [from, to]
}

/** The unrotated line between two points */
export function lineBetween([from, to]: Ends): LineGeometry {
	const x = Math.min(from.x, to.x)
	const y = Math.min(from.y, to.y)
	return {
		x,
		y,
		width: Math.abs(to.x - from.x),
		height: Math.abs(to.y - from.y),
		points: [
			[from.x - x, from.y - y],
			[to.x - x, to.y - y]
		]
	}
}

/** `point` turned around `origin` to the nearest snap angle, at the same distance */
export function snapToAngle(origin: Point, point: Point): Point {
	const dx = point.x - origin.x
	const dy = point.y - origin.y
	const step = (ROTATION_SNAP_ANGLE * Math.PI) / 180
	const angle = Math.round(Math.atan2(dy, dx) / step) * step
	const length = Math.hypot(dx, dy)
	return { x: origin.x + length * Math.cos(angle), y: origin.y + length * Math.sin(angle) }
}

export interface LineEndpointHandlesProps {
	line: LineObject
	canvasBounds: Bounds
	coarsePointer: boolean
	/** Set if the line must not change: runs once per drag instead of the callbacks below */
	onBlockedDrag?: () => void
	/** In canvas coordinates, to be drawn with rotation 0 */
	onDrag: (geometry: LineGeometry) => void
	/** `null`: nothing to write */
	onDragEnd: (geometry: LineGeometry | null) => void
}

export function LineEndpointHandles({
	line,
	canvasBounds,
	coarsePointer,
	onBlockedDrag,
	onDrag,
	onDragEnd
}: LineEndpointHandlesProps) {
	const { translateFrom, scale } = useSvgCanvas()
	const startDrag = useHandleDrag()
	const [draggedEnds, setDraggedEnds] = React.useState<Ends | null>(null)
	const ends = draggedEnds ?? rotatedLineEnds(line, canvasBounds)

	const length = Math.hypot(ends[1].x - ends[0].x, ends[1].y - ends[0].y) * scale
	const radius = coarsePointer ? 6 : 4
	// Capped, so that the middle of a short line can still be grabbed to move it
	const hitRadius = Math.min(coarsePointer ? 22 : 10, Math.max(radius, length / 4))

	function handlePointerDown(e: React.PointerEvent<SVGElement>, index: 0 | 1) {
		// Not a marquee too
		e.stopPropagation()
		e.preventDefault()
		if (e.button !== 0) return
		if (onBlockedDrag) {
			onceDragged(e, onBlockedDrag)
			return
		}
		const start = ends[index]
		const fixed = ends[1 - index]
		let next: Ends | null = null
		startDrag(
			e,
			(dx, dy, { shiftKey }) => {
				const free = { x: start.x + dx, y: start.y + dy }
				const moved = shiftKey ? snapToAngle(fixed, free) : free
				next = index === 0 ? [moved, fixed] : [fixed, moved]
				setDraggedEnds(next)
				onDrag(lineBetween(next))
			},
			(completed) => {
				setDraggedEnds(null)
				onDragEnd(completed && next ? lineBetween(next) : null)
			}
		)
	}

	return (
		<g>
			{([0, 1] as const).map((index) => {
				const [cx, cy] = translateFrom(ends[index].x, ends[index].y)
				return (
					<g key={index}>
						<circle className="canvas-handle" cx={cx} cy={cy} r={radius} />
						<circle
							className="canvas-handle-hit"
							cx={cx}
							cy={cy}
							r={hitRadius}
							onPointerDown={(e) => handlePointerDown(e, index)}
						/>
					</g>
				)
			})}
		</g>
	)
}

// vim: ts=4
