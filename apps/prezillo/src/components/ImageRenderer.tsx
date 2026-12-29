// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Renders image objects on the canvas
 *
 * Features:
 * - Loading placeholder with dashed border
 * - Error state with icon
 * - Opacity support
 * - Smooth fade-in on load
 * - Automatic variant selection based on display size
 * - Non-destructive crop
 */

import { useFileImage } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type { Bounds, ImageObject } from '../crdt/index.js'

/** The visible part of an image, in fractions of the whole one */
export type Crop = NonNullable<ImageObject['crop']>

/** Where the whole image is when its cropped part fills `box` */
export function fullImageBounds(box: Bounds, crop?: Crop): Bounds {
	if (!crop) return box
	const [x, y, w, h] = crop
	// A damaged document can have an empty crop
	const width = box.width / Math.max(w, 0.001)
	const height = box.height / Math.max(h, 0.001)
	return { x: box.x - x * width, y: box.y - y * height, width, height }
}

export interface ImageRendererProps {
	object: ImageObject
	ownerTag?: string
	/** Access token for authenticated image fetching */
	token?: string
	/** Current canvas scale/zoom for optimal variant selection */
	scale?: number
	/** Bounds for rendering (x, y, width, height) */
	bounds?: {
		x: number
		y: number
		width: number
		height: number
	}
	/** The largest size the steps give it: picks one rendition for all of them */
	maxSize?: [number, number]
	/** Object id, for `animation/play.ts`; goes to the image and its crop */
	'data-anim-shape'?: string
}

export function ImageRenderer({
	object,
	ownerTag,
	token,
	scale = 1,
	bounds,
	maxSize,
	'data-anim-shape': animShape
}: ImageRendererProps) {
	const { t } = useTranslation()
	// Use bounds if provided, otherwise use object properties
	const x = bounds?.x ?? object.x
	const y = bounds?.y ?? object.y
	const width = bounds?.width ?? object.width
	const height = bounds?.height ?? object.height
	const { fileId, crop } = object
	const image = fullImageBounds({ x, y, width, height }, crop)
	const largest = fullImageBounds(
		{ x, y, width: maxSize?.[0] ?? width, height: maxSize?.[1] ?? height },
		crop
	)
	const clipId = `image-crop-${React.useId().replace(/[^\w-]/g, '')}`

	const { url: imageUrl, state } = useFileImage(
		ownerTag,
		fileId,
		largest.width * scale,
		largest.height * scale,
		token
	)

	return (
		<g className="prezillo-image">
			{/* Loading placeholder */}
			{state === 'loading' && (
				<rect
					x={x}
					y={y}
					width={width}
					height={height}
					fill="var(--col-container-low)"
					stroke="var(--col-outline, #ccc)"
					strokeWidth={1}
					strokeDasharray="8,4"
				/>
			)}

			{/* Error state */}
			{state === 'error' && (
				<g>
					<rect
						x={x}
						y={y}
						width={width}
						height={height}
						fill="var(--col-container-error)"
						stroke="var(--col-error, #c00)"
						strokeWidth={2}
					/>
					{/* Broken image icon */}
					<g transform={`translate(${x + width / 2 - 16}, ${y + height / 2 - 20})`}>
						<rect
							x={0}
							y={0}
							width={32}
							height={24}
							fill="none"
							stroke="var(--col-error, #c00)"
							strokeWidth={2}
							rx={2}
						/>
						<line
							x1={0}
							y1={24}
							x2={16}
							y2={12}
							stroke="var(--col-error, #c00)"
							strokeWidth={2}
						/>
						<circle cx={22} cy={8} r={4} fill="var(--col-error, #c00)" />
					</g>
					<text
						x={x + width / 2}
						y={y + height / 2 + 24}
						textAnchor="middle"
						dominantBaseline="middle"
						fill="var(--col-error, #c00)"
						fontSize={12}
						fontFamily="system-ui, sans-serif"
					>
						{t('Failed to load')}
					</text>
				</g>
			)}

			{/* Not a nested <svg>: dragging measures the `ownerSVGElement` of what was pressed */}
			{crop && (
				<clipPath id={clipId}>
					<rect x={x} y={y} width={width} height={height} data-anim-shape={animShape} />
				</clipPath>
			)}

			{/* The actual image */}
			{imageUrl && (
				<image
					href={imageUrl}
					data-anim-shape={animShape}
					x={image.x}
					y={image.y}
					width={image.width}
					height={image.height}
					preserveAspectRatio={crop ? 'none' : 'xMidYMid slice'}
					clipPath={crop && `url(#${clipId})`}
					style={{
						display: state === 'error' ? 'none' : 'block',
						opacity: state === 'loaded' ? 1 : 0,
						transition: 'opacity 0.15s ease-in'
					}}
				/>
			)}
		</g>
	)
}

// vim: ts=4
