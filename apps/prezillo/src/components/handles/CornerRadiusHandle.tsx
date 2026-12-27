// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Corner radius handle of a rect: a dot inside its top-left corner, in the fixed layer */

import * as React from 'react'
import { rotatePoint, useSvgCanvas } from 'react-svg-canvas'

import type { Bounds } from '../../crdt'
import { onceDragged } from '../../hooks/useObjectDrag'

/** The smaller side a selection needs on screen (px) to get secondary handles */
export const MIN_SECONDARY_HANDLE_SIZE = 48

/** Screen px between the corner and the dot, along both axes, for a small radius */
const MIN_OFFSET = 16
/** On touch screens the hit area of the resize handle in the corner is bigger */
const MIN_OFFSET_COARSE = 24

/**
 * Pointer drag of a handle in the fixed layer. `onMove` gets the distance from the press in canvas
 * units; neither callback runs for a mere click. A cancelled gesture ends with `completed: false`.
 */
export function useHandleDrag() {
	const canvas = useSvgCanvas()
	// The canvas can be zoomed during the drag
	const canvasRef = React.useRef(canvas)
	canvasRef.current = canvas

	return (
		e: React.PointerEvent<SVGElement>,
		onMove: (dx: number, dy: number, e: PointerEvent) => void,
		onEnd: (completed: boolean) => void
	) => {
		const { pointerId } = e
		const svg = e.currentTarget.ownerSVGElement
		if (!svg) return
		const toCanvas = ({ clientX, clientY }: { clientX: number; clientY: number }) => {
			const rect = svg.getBoundingClientRect()
			return canvasRef.current.translateTo(clientX - rect.left, clientY - rect.top)
		}
		const start = toCanvas(e)

		const handleMove = (e: PointerEvent) => {
			if (e.pointerId !== pointerId) return
			const [x, y] = toCanvas(e)
			onMove(x - start[0], y - start[1], e)
		}
		const handleEnd = (e: PointerEvent) => {
			if (e.pointerId !== pointerId) return
			window.removeEventListener('pointermove', handleMove)
			window.removeEventListener('pointerup', handleEnd)
			window.removeEventListener('pointercancel', handleEnd)
			onEnd(e.type === 'pointerup')
		}
		onceDragged(e, () => {
			window.addEventListener('pointermove', handleMove)
			window.addEventListener('pointerup', handleEnd)
			window.addEventListener('pointercancel', handleEnd)
		})
	}
}

export interface CornerRadiusHandleProps {
	canvasBounds: Bounds
	rotation: number
	pivotX: number
	pivotY: number
	radius: number
	coarsePointer: boolean
	onDrag: (radius: number) => void
	/** `null`: nothing to write */
	onDragEnd: (radius: number | null) => void
}

export function CornerRadiusHandle({
	canvasBounds: { x, y, width, height },
	rotation,
	pivotX,
	pivotY,
	radius,
	coarsePointer,
	onDrag,
	onDragEnd
}: CornerRadiusHandleProps) {
	const { translateFrom, scale } = useSvgCanvas()
	const startDrag = useHandleDrag()
	const [draggedRadius, setDraggedRadius] = React.useState<number | null>(null)

	const shortSide = Math.min(width, height)
	const maxRadius = shortSide / 2
	const shownRadius = Math.min(draggedRadius ?? radius, maxRadius)
	const offset = Math.max(shownRadius, (coarsePointer ? MIN_OFFSET_COARSE : MIN_OFFSET) / scale)
	const dot = rotatePoint(
		{ x: x + offset, y: y + offset },
		{ x: x + width * pivotX, y: y + height * pivotY },
		rotation
	)
	const [cx, cy] = translateFrom(dot.x, dot.y)

	function handlePointerDown(e: React.PointerEvent<SVGElement>) {
		// Not a marquee too
		e.stopPropagation()
		e.preventDefault()
		if (e.button !== 0) return
		let next = shownRadius
		startDrag(
			e,
			(dx, dy) => {
				// Along the diagonal of the rect
				const local = rotatePoint({ x: dx, y: dy }, { x: 0, y: 0 }, -rotation)
				const wanted = Math.round(shownRadius + (local.x + local.y) / 2)
				next = Math.max(0, Math.min(maxRadius, wanted))
				setDraggedRadius(next)
				onDrag(next)
			},
			(completed) => {
				setDraggedRadius(null)
				onDragEnd(completed && next !== shownRadius ? next : null)
			}
		)
	}

	return (
		<g>
			<circle className="canvas-handle" cx={cx} cy={cy} r={coarsePointer ? 6 : 4} />
			<circle
				className="canvas-handle-hit"
				cx={cx}
				cy={cy}
				// Capped, so that the centre of a small rect can still be grabbed to move it
				r={Math.min(coarsePointer ? 22 : 10, (shortSide * scale) / 4)}
				onPointerDown={handlePointerDown}
			/>
		</g>
	)
}

// vim: ts=4
