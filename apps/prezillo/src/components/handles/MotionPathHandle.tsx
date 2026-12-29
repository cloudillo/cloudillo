// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The way the selected object takes at the selected step, in the fixed layer: the path of its pivot,
 * as `motionKeyframes` plays it, with a round handle in the middle that bends it.
 */

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useSvgCanvas } from 'react-svg-canvas'

import type { StoredChange } from '../../crdt'
import { ARROW_KEYS, useValueDrag } from './CornerRadiusHandle'

type Point = [number, number]
type Bend = StoredChange['p']

/** The smallest hit area (screen px), for a path that ends near its handle */
const MIN_HIT_RADIUS = 4

export interface MotionPathHandleProps {
	/** The pivot before the step and after it, in canvas coordinates */
	from: Point
	to: Point
	/** `p` of the change entry; `undefined` = straight */
	bend: Bend
	coarsePointer: boolean
	/** `null`: nothing to write */
	onDragEnd: (bend: { p: Bend } | null) => void
	/** A key or a double click, to be written at once; `repeat` while the key is held */
	onChange: (bend: Bend, repeat: boolean) => void
}

export function MotionPathHandle({
	from,
	to,
	bend,
	coarsePointer,
	onDragEnd,
	onChange
}: MotionPathHandleProps) {
	const { t } = useTranslation()
	const { translateFrom } = useSvgCanvas()
	const [dragged, startDrag] = useValueDrag(onDragEnd)

	const p = (dragged ? dragged.p : bend) ?? [0, 0]
	const middle: Point = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2]
	const [x0, y0] = translateFrom(...from)
	const [x1, y1] = translateFrom(...to)
	const [controlX, controlY] = translateFrom(middle[0] + p[0], middle[1] + p[1])
	// A quadratic curve goes half as far as its control point
	const [cx, cy] = translateFrom(middle[0] + p[0] / 2, middle[1] + p[1] / 2)

	/** The handle moved by this much from where it is stored */
	function bentBy(dx: number, dy: number): Bend {
		const [x, y] = bend ?? [0, 0]
		const next: Point = [Math.round(x + 2 * dx), Math.round(y + 2 * dy)]
		return next[0] || next[1] ? next : undefined
	}

	function handleKeyDown(e: React.KeyboardEvent) {
		if (e.ctrlKey || e.metaKey || e.altKey) return
		if (Object.hasOwn(ARROW_KEYS, e.key)) {
			const step = e.shiftKey ? 10 : 1
			const [x, y] = ARROW_KEYS[e.key]
			onChange(bentBy(x * step, y * step), e.repeat)
		} else if (e.key === 'Delete' || e.key === 'Backspace') {
			// Also when it is straight: the canvas would delete the selected object
			if (bend) onChange(undefined, e.repeat)
		} else return
		e.preventDefault()
	}

	return (
		<g className="canvas-motion">
			<path
				className="canvas-motion-path"
				d={`M${x0} ${y0}Q${controlX} ${controlY} ${x1} ${y1}`}
				aria-hidden="true"
			/>
			<circle className="canvas-motion-start" cx={x0} cy={y0} r={3} aria-hidden="true" />
			<circle className="canvas-handle" cx={cx} cy={cy} r={coarsePointer ? 8 : 6} />
			<circle
				className="canvas-handle-hit"
				cx={cx}
				cy={cy}
				// Capped, so that the object can still be grabbed at its pivot after a short move
				r={Math.max(
					MIN_HIT_RADIUS,
					Math.min(coarsePointer ? 22 : 10, Math.hypot(cx - x1, cy - y1) / 2)
				)}
				tabIndex={0}
				role="button"
				aria-label={t('Movement curve: arrow keys bend it, Delete straightens it')}
				onPointerDown={(e) => startDrag(e, (dx, dy) => ({ p: bentBy(dx, dy) }))}
				onDoubleClick={(e) => {
					// Not a double click on the object below
					e.stopPropagation()
					if (bend) onChange(undefined, false)
				}}
				onKeyDown={handleKeyDown}
			/>
		</g>
	)
}

// vim: ts=4
