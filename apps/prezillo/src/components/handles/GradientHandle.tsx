// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Handles of gradient mode, in the fixed layer: the direction line of a linear gradient, which can be
 * turned by both ends, or the centre dot of a radial one
 */

import type { Gradient } from '@cloudillo/canvas-tools'
import * as React from 'react'
import { rotatePoint, useSvgCanvas } from 'react-svg-canvas'

import type { Bounds } from '../../crdt'
import { useHandleDrag } from './CornerRadiusHandle'

/** What a drag changes */
export type GradientGeometry = Pick<Gradient, 'angle' | 'centerX' | 'centerY'>

export interface GradientHandleProps {
	canvasBounds: Bounds
	rotation: number
	pivotX: number
	pivotY: number
	gradient: Gradient
	coarsePointer: boolean
	onDrag: (geometry: GradientGeometry) => void
	/** `null`: nothing to write */
	onDragEnd: (geometry: GradientGeometry | null) => void
}

/** A point of the object's box, in fractions of its size */
type BoxPoint = [x: number, y: number]

export function GradientHandle({
	canvasBounds: { x, y, width, height },
	rotation,
	pivotX,
	pivotY,
	gradient,
	coarsePointer,
	onDrag,
	onDragEnd
}: GradientHandleProps) {
	const { translateFrom } = useSvgCanvas()
	const startDrag = useHandleDrag()
	const [dragged, setDragged] = React.useState<GradientGeometry | null>(null)
	const { type, angle = 180, centerX = 0.5, centerY = 0.5 } = { ...gradient, ...dragged }

	function toScreen([fx, fy]: BoxPoint) {
		const point = rotatePoint(
			{ x: x + width * fx, y: y + height * fy },
			{ x: x + width * pivotX, y: y + height * pivotY },
			rotation
		)
		return translateFrom(point.x, point.y)
	}

	function handlePointerDown(
		e: React.PointerEvent<SVGElement>,
		from: BoxPoint,
		read: (point: BoxPoint) => GradientGeometry
	) {
		// Not a marquee too: that would change the selection and so end the mode
		e.stopPropagation()
		e.preventDefault()
		if (e.button !== 0) return
		let next: GradientGeometry | null = null
		startDrag(
			e,
			(dx, dy) => {
				const local = rotatePoint({ x: dx, y: dy }, { x: 0, y: 0 }, -rotation)
				next = read([
					from[0] + local.x / Math.max(width, 1),
					from[1] + local.y / Math.max(height, 1)
				])
				setDragged(next)
				onDrag(next)
			},
			(completed) => {
				setDragged(null)
				onDragEnd(completed ? next : null)
			}
		)
	}

	function renderDot(point: BoxPoint, read: (point: BoxPoint) => GradientGeometry) {
		const [cx, cy] = toScreen(point)
		return (
			<>
				<circle className="canvas-handle" cx={cx} cy={cy} r={coarsePointer ? 8 : 6} />
				<circle
					className="canvas-handle-hit"
					cx={cx}
					cy={cy}
					r={coarsePointer ? 22 : 10}
					onPointerDown={(e) => handlePointerDown(e, point, read)}
				/>
			</>
		)
	}

	if (type === 'radial') {
		return (
			<g>
				{renderDot([centerX, centerY], ([px, py]) => ({
					centerX: toFraction(px),
					centerY: toFraction(py)
				}))}
			</g>
		)
	}
	if (type !== 'linear') return null

	// As drawn by `createLinearGradientDef`: 0 = up, 90 = right, in fractions of the box
	const radians = ((angle - 90) * Math.PI) / 180
	const dx = Math.cos(radians) / 2
	const dy = Math.sin(radians) / 2
	const start: BoxPoint = [0.5 - dx, 0.5 - dy]
	const end: BoxPoint = [0.5 + dx, 0.5 + dy]
	const [x1, y1] = toScreen(start)
	const [x2, y2] = toScreen(end)
	const line = { x1, y1, x2, y2, pointerEvents: 'none' as const }

	return (
		<g>
			{/* The white edge keeps it visible on any fill */}
			<line {...line} stroke="#ffffff" strokeWidth={4} />
			<line {...line} stroke="#0066ff" strokeWidth={1.5} />
			{renderDot(start, ([px, py]) => ({ angle: toAngle(0.5 - px, 0.5 - py) }))}
			{renderDot(end, ([px, py]) => ({ angle: toAngle(px - 0.5, py - 0.5) }))}
		</g>
	)
}

/** Whole percents, as the gradient is drawn */
const toFraction = (value: number) => Math.round(Math.max(0, Math.min(1, value)) * 100) / 100

const toAngle = (dx: number, dy: number) =>
	(Math.round((Math.atan2(dy, dx) * 180) / Math.PI) + 90 + 360) % 360

// vim: ts=4
