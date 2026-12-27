// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Handles of crop mode, in the fixed layer: the whole image faintly behind the box, the edges and
 * corners that move the box over it, and the box itself, which moves the image
 */

import { getFileUrl } from '@cloudillo/core'
import { useFileImage } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import {
	calculateResizeBounds,
	calculateResizedPosition,
	getAnchorForHandle,
	getRotatedCursor,
	initResizeState,
	type ResizeHandle,
	type ResizeState,
	rotatePoint,
	useSvgCanvas
} from 'react-svg-canvas'

import type { Bounds, ImageObject } from '../../crdt'
import { onceDragged } from '../../hooks/useObjectDrag'
import { type Crop, fullImageBounds } from '../ImageRenderer'
import { useHandleDrag } from './CornerRadiusHandle'

/** What a drag changes. `bounds` are in canvas coordinates; only an edge or corner changes them. */
export interface CropChange {
	crop: Crop
	bounds?: Bounds
}

export interface ImageSize {
	width: number
	height: number
}

/** The proportions of a stored image (the size is that of a rendition), `null` if it can't be loaded */
export async function loadImageSize(
	ownerTag: string | undefined,
	fileId: string,
	token?: string
): Promise<ImageSize | null> {
	const url = ownerTag && getFileUrl(ownerTag, fileId, 'vis.sd', token ? { token } : undefined)
	if (!url) return null
	const image = new Image()
	image.src = url
	try {
		await image.decode()
	} catch {
		return null
	}
	const { naturalWidth: width, naturalHeight: height } = image
	return width > 0 && height > 0 ? { width, height } : null
}

/** The part of an uncropped image that its box shows (`xMidYMid slice`) */
export function sliceCrop(image: ImageSize, box: ImageSize): Crop {
	const scale = Math.max(box.width / image.width, box.height / image.height)
	const width = Math.min(1, box.width / (image.width * scale))
	const height = Math.min(1, box.height / (image.height * scale))
	return [(1 - width) / 2, (1 - height) / 2, width, height]
}

/** How long a side can get before it leaves the image, if its point at `anchor` (0-1) stays */
function maxFraction(start: number, size: number, anchor: number) {
	const fixed = start + size * anchor
	return Math.min(
		anchor > 0 ? fixed / anchor : Infinity,
		anchor < 1 ? (1 - fixed) / (1 - anchor) : Infinity
	)
}

/** Moves an edge or corner of the box over the image, which stays where it is */
export function resizeCrop(
	state: ResizeState,
	[cx, cy, cw, ch]: Crop,
	delta: { x: number; y: number },
	keepAspect: boolean
): CropChange {
	const { originalBounds: box, anchor, pivot, anchorScreenPos, rotationMatrix } = state
	const wanted = calculateResizeBounds(
		state,
		delta,
		Math.min(10, box.width),
		Math.min(10, box.height),
		keepAspect ? box.width / box.height : undefined
	)
	let scaleX = Math.min(1, ((maxFraction(cx, cw, anchor.x) / cw) * box.width) / wanted.width)
	let scaleY = Math.min(1, ((maxFraction(cy, ch, anchor.y) / ch) * box.height) / wanted.height)
	if (keepAspect) scaleX = scaleY = Math.min(scaleX, scaleY)
	const width = wanted.width * scaleX
	const height = wanted.height * scaleY
	const cropWidth = (cw * width) / box.width
	const cropHeight = (ch * height) / box.height
	return {
		bounds: {
			...calculateResizedPosition(
				width,
				height,
				anchor,
				pivot,
				anchorScreenPos,
				rotationMatrix
			),
			width,
			height
		},
		crop: [
			cx + anchor.x * (cw - cropWidth),
			cy + anchor.y * (ch - cropHeight),
			cropWidth,
			cropHeight
		]
	}
}

/** Moves the image under the box */
export function panCrop(
	[cx, cy, cw, ch]: Crop,
	box: Bounds,
	delta: { x: number; y: number }
): Crop {
	const clamp = (value: number, max: number) => Math.max(0, Math.min(max, value))
	return [
		clamp(cx - (delta.x * cw) / box.width, 1 - cw),
		clamp(cy - (delta.y * ch) / box.height, 1 - ch),
		cw,
		ch
	]
}

/** The corners last, so that they are above the edges */
const EDGES: ResizeHandle[] = ['n', 'e', 's', 'w']
const CORNERS: ResizeHandle[] = ['nw', 'ne', 'se', 'sw']

const ARROW_KEYS: Record<string, [number, number]> = {
	ArrowLeft: [-1, 0],
	ArrowRight: [1, 0],
	ArrowUp: [0, -1],
	ArrowDown: [0, 1]
}

export interface CropHandlesProps {
	canvasBounds: Bounds
	rotation: number
	pivotX: number
	pivotY: number
	image: Pick<ImageObject, 'fileId' | 'crop'>
	ownerTag?: string
	token?: string
	coarsePointer: boolean
	/** Set while the box can't be changed: called instead, when an edge or corner is dragged */
	onBlockedResize?: () => void
	onDrag: (change: CropChange) => void
	/** `null`: nothing to write */
	onDragEnd: (change: CropChange | null) => void
	/** A step with an arrow key, to be written at once */
	onKeyChange: (change: CropChange) => void
}

export function CropHandles({
	canvasBounds,
	rotation,
	pivotX,
	pivotY,
	image: { fileId, crop: storedCrop },
	ownerTag,
	token,
	coarsePointer,
	onBlockedResize,
	onDrag,
	onDragEnd,
	onKeyChange
}: CropHandlesProps) {
	const { t } = useTranslation()
	const { translateFrom, scale } = useSvgCanvas()
	const startDrag = useHandleDrag()
	const [dragged, setDragged] = React.useState<CropChange | null>(null)

	// Uncropped, which is after a reset: starts from what the box shows
	const cropped = !!storedCrop
	const [imageSize, setImageSize] = React.useState<ImageSize | null>(null)
	React.useEffect(() => {
		if (cropped) return
		let live = true
		loadImageSize(ownerTag, fileId, token).then((size) => {
			if (live) setImageSize(size)
		})
		return () => {
			live = false
		}
	}, [cropped, ownerTag, fileId, token])

	const currentCrop = storedCrop ?? (imageSize && sliceCrop(imageSize, canvasBounds))
	const crop = dragged?.crop ?? currentCrop
	const box = dragged?.bounds ?? canvasBounds
	const [x, y] = translateFrom(box.x, box.y)
	const screenBox = { x, y, width: box.width * scale, height: box.height * scale }
	const { width, height } = screenBox
	const fullImage = fullImageBounds(screenBox, crop ?? undefined)
	const { url } = useFileImage(ownerTag, fileId, fullImage.width, fullImage.height, token)
	if (!currentCrop) return null

	const initResize = (handle: ResizeHandle) =>
		initResizeState({ x: 0, y: 0 }, handle, canvasBounds, { x: pivotX, y: pivotY }, rotation)

	const pan = (start: Crop, delta: { x: number; y: number }) =>
		panCrop(start, canvasBounds, rotatePoint(delta, { x: 0, y: 0 }, -rotation))

	/** Moves the image, or the edge */
	function handleKeyDown(e: React.KeyboardEvent, start: Crop, handle?: ResizeHandle) {
		if (e.ctrlKey || e.metaKey || e.altKey || !Object.hasOwn(ARROW_KEYS, e.key)) return
		e.preventDefault()
		const step = e.shiftKey ? 10 : 1
		const [x, y] = ARROW_KEYS[e.key]
		const delta = { x: x * step, y: y * step }
		const next = handle
			? resizeCrop(initResize(handle), start, delta, false)
			: { crop: pan(start, delta) }
		// At the end of the image, or along the edge
		if (next.crop.every((value, i) => Math.abs(value - start[i]) < 1e-9)) return
		onKeyChange(next)
	}

	function handlePointerDown(
		e: React.PointerEvent<SVGElement>,
		start: Crop,
		handle?: ResizeHandle
	) {
		// Not a marquee too: that would change the selection and so end the mode
		e.stopPropagation()
		e.preventDefault()
		if (e.button !== 0) return
		if (handle && onBlockedResize) {
			onceDragged(e, onBlockedResize)
			return
		}
		const state = handle && initResize(handle)
		let next: CropChange | null = null
		startDrag(
			e,
			(dx, dy, { shiftKey }) => {
				next = state
					? resizeCrop(state, start, { x: dx, y: dy }, shiftKey)
					: { crop: pan(start, { x: dx, y: dy }) }
				setDragged(next)
				onDrag(next)
			},
			(completed) => {
				setDragged(null)
				onDragEnd(completed ? next : null)
			}
		)
	}

	// Capped, so that a small image can still be moved
	const hitRadius = Math.min(coarsePointer ? 22 : 10, Math.min(width, height) / 4)

	/** The middle of the edge, or the corner */
	function handlePosition(handle: ResizeHandle) {
		const anchor = getAnchorForHandle(handle)
		return { cx: x + width * (1 - anchor.x), cy: y + height * (1 - anchor.y) }
	}

	function hitProps(handle: ResizeHandle, start: Crop) {
		return {
			className: 'canvas-handle-hit',
			style: { cursor: getRotatedCursor(handle, rotation) },
			onPointerDown: (e: React.PointerEvent<SVGElement>) =>
				handlePointerDown(e, start, handle)
		}
	}

	/** The corners have none: the edges cover them. Nor has an edge that can't be moved. */
	function edgeKeyProps(handle: ResizeHandle, start: Crop): React.SVGAttributes<SVGElement> {
		if (onBlockedResize) return {}
		const [cx, cy, cw, ch] = crop ?? start
		const [label, position] =
			handle === 'n'
				? [t('Top edge'), cy]
				: handle === 'e'
					? [t('Right edge'), cx + cw]
					: handle === 's'
						? [t('Bottom edge'), cy + ch]
						: [t('Left edge'), cx]
		return {
			tabIndex: 0,
			role: 'slider',
			'aria-label': label,
			'aria-orientation': handle === 'n' || handle === 's' ? 'vertical' : 'horizontal',
			'aria-valuemin': 0,
			'aria-valuemax': 100,
			'aria-valuenow': Math.round(position * 100),
			onKeyDown: (e) => handleKeyDown(e, start, handle)
		}
	}

	return (
		<g transform={`rotate(${rotation} ${x + width * pivotX} ${y + height * pivotY})`}>
			{url && (
				<image
					className="canvas-crop-image"
					href={url}
					{...fullImage}
					preserveAspectRatio="none"
				/>
			)}
			<rect
				className="canvas-crop-box"
				{...screenBox}
				tabIndex={0}
				role="button"
				aria-label={t('Move image')}
				onPointerDown={(e) => handlePointerDown(e, currentCrop)}
				onKeyDown={(e) => handleKeyDown(e, currentCrop)}
			/>
			{EDGES.map((handle) => {
				const { cx, cy } = handlePosition(handle)
				const horizontal = handle === 'n' || handle === 's'
				const line = (halfX: number, halfY: number) =>
					horizontal
						? { x1: cx - halfX, x2: cx + halfX, y1: cy, y2: cy }
						: { x1: cx, x2: cx, y1: cy - halfY, y2: cy + halfY }
				return (
					<React.Fragment key={handle}>
						<line
							className="canvas-crop-bar"
							{...line(Math.min(8, width / 6), Math.min(8, height / 6))}
						/>
						<line
							{...hitProps(handle, currentCrop)}
							{...edgeKeyProps(handle, currentCrop)}
							{...line(width / 2, height / 2)}
							strokeWidth={hitRadius * 2}
						/>
					</React.Fragment>
				)
			})}
			{CORNERS.map((handle) => {
				const position = handlePosition(handle)
				return (
					<React.Fragment key={handle}>
						<circle className="canvas-handle" {...position} r={coarsePointer ? 8 : 6} />
						<circle {...hitProps(handle, currentCrop)} {...position} r={hitRadius} />
					</React.Fragment>
				)
			})}
		</g>
	)
}

// vim: ts=4
