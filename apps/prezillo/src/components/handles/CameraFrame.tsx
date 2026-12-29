// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The camera of the selected step, in the fixed layer: a frame round what the show will display,
 * with the rest dimmed, and a thin outline of the camera before the step.
 *
 * Only the edge and the corners take the pointer, so that objects inside can still be selected.
 */

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { getRotatedCursor, type ResizeHandle, useSvgCanvas } from 'react-svg-canvas'

import {
	type Camera,
	type CameraPlace,
	cameraOf,
	clampZoom,
	resizeCamera
} from '../../animation/camera'
import type { StoredCamera, ViewNode } from '../../crdt'
import { ARROW_KEYS, useValueDrag } from './CornerRadiusHandle'

const CORNERS: Array<[handle: ResizeHandle, x: -1 | 1, y: -1 | 1]> = [
	['nw', -1, -1],
	['ne', 1, -1],
	['se', 1, 1],
	['sw', -1, 1]
]

/** `=` is the `+` key without Shift */
const RESIZE_KEYS: Record<string, number> = { '+': 1.1, '=': 1.1, '-': 1 / 1.1 }

/** Screen px that the dimming reaches beyond the frame: past the canvas at any zoom */
const FAR = 100_000

export interface CameraFrameProps {
	view: ViewNode
	/** Of the selected step */
	camera: StoredCamera
	/** Before the step; `undefined` = the whole slide */
	previous: StoredCamera | undefined
	/** Without it the frame is only shown */
	editable: boolean
	coarsePointer: boolean
	/** `null`: nothing to write */
	onDragEnd: (place: CameraPlace | null) => void
	/** A step with a key, to be written at once; `repeat` while the key is held */
	onKeyChange: (place: CameraPlace, repeat: boolean) => void
}

export function CameraFrame({
	view,
	camera,
	previous,
	editable,
	coarsePointer,
	onDragEnd,
	onKeyChange
}: CameraFrameProps) {
	const { t } = useTranslation()
	const { translateFrom, scale } = useSvgCanvas()
	const [dragged, startDrag] = useValueDrag(onDragEnd)

	/** On screen, before the rotation */
	function frameOf({ x, y, w, r }: Camera) {
		const [cx, cy] = translateFrom(x, y)
		const width = w * scale
		const height = (width * view.height) / view.width
		return {
			box: { x: cx - width / 2, y: cy - height / 2, width, height },
			transform: `rotate(${r} ${cx} ${cy})`
		}
	}

	const moved = (dx: number, dy: number): CameraPlace => ({
		c: [camera.c[0] + dx, camera.c[1] + dy],
		z: camera.z
	})

	function handleKeyDown(e: React.KeyboardEvent) {
		if (e.ctrlKey || e.metaKey || e.altKey) return
		if (Object.hasOwn(ARROW_KEYS, e.key)) {
			const step = e.shiftKey ? 10 : 1
			const [x, y] = ARROW_KEYS[e.key]
			onKeyChange(moved(x * step, y * step), e.repeat)
		} else if (Object.hasOwn(RESIZE_KEYS, e.key)) {
			const z = clampZoom(camera.z / RESIZE_KEYS[e.key])
			if (z !== camera.z) onKeyChange({ c: camera.c, z }, e.repeat)
		} else if (e.key !== 'Delete' && e.key !== 'Backspace') return
		// Delete does nothing here: the canvas would delete the selected objects
		e.preventDefault()
	}

	const { box, transform } = frameOf(cameraOf(view, { ...camera, ...dragged }))
	const { x, y, width, height } = box
	const before = frameOf(cameraOf(view, previous))
	// Capped, so that the inside of a small frame stays free
	const hitRadius = Math.min(coarsePointer ? 22 : 10, Math.min(width, height) / 4)

	return (
		<g className="canvas-camera">
			<rect
				className="canvas-camera-previous"
				{...before.box}
				transform={before.transform}
				aria-hidden="true"
			/>
			<g transform={transform}>
				<path
					className="canvas-camera-dim"
					fillRule="evenodd"
					d={`M${x - FAR} ${y - FAR}h${width + 2 * FAR}v${height + 2 * FAR}h${-width - 2 * FAR}z M${x} ${y}h${width}v${height}h${-width}z`}
				/>
				<rect className="canvas-camera-frame" {...box} />
				{editable && (
					<>
						<rect
							className="canvas-camera-grip"
							{...box}
							strokeWidth={hitRadius * 2}
							tabIndex={0}
							role="button"
							aria-label={t(
								'Camera frame: arrow keys move it, plus and minus resize it'
							)}
							onPointerDown={(e) => startDrag(e, moved)}
							onKeyDown={handleKeyDown}
						/>
						{CORNERS.map(([handle, sx, sy]) => {
							const position = {
								cx: x + (width * (1 + sx)) / 2,
								cy: y + (height * (1 + sy)) / 2
							}
							return (
								<React.Fragment key={handle}>
									<circle
										className="canvas-handle"
										{...position}
										r={coarsePointer ? 8 : 6}
									/>
									<circle
										className="canvas-handle-hit"
										{...position}
										r={hitRadius}
										style={{ cursor: getRotatedCursor(handle, camera.r ?? 0) }}
										onPointerDown={(e) =>
											startDrag(e, (dx, dy) =>
												resizeCamera(view, camera, [sx, sy], dx, dy)
											)
										}
									/>
								</React.Fragment>
							)
						})}
					</>
				)}
			</g>
		</g>
	)
}

// vim: ts=4
