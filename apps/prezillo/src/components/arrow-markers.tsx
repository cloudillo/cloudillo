// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Arrowheads and drop shadows, shared by the canvas, presentation mode and the PDF export
 * (which builds DOM nodes, so it does not use the components).
 */

import * as React from 'react'

import type {
	ArrowStyle,
	ArrowType,
	ConnectorObject,
	LineObject,
	PrezilloObject,
	ResolvedShapeStyle
} from '../crdt'

type Point = [number, number]

export interface Box {
	x: number
	y: number
	width: number
	height: number
}

/** Stored shadow colours are opaque; the PPTX export uses the same value */
export const SHADOW_OPACITY = 0.5

/** Arrow length (and height) in stroke widths, for an arrow that stores no `size` */
const DEFAULT_ARROW_SIZE = 5
/** Smaller than this the outline has no room */
const MIN_ARROW_SIZE = 1.5

/**
 * One arrowhead. Lengths are in stroke widths, x runs along the line and the tip is at 0, so
 * the marker box is `-size -size/2 size size`. The path has a round-joined stroke of width 1.
 */
export interface ArrowMarker {
	d: string
	filled: boolean
	size: number
	/** Where the shortened line ends, relative to the tip */
	refX: number
}

export interface ArrowLayout {
	/** The line's ends, pulled back so that it does not show through the arrowheads */
	from: Point
	to: Point
	start?: ArrowMarker
	end?: ArrowMarker
}

/**
 * The ends of a line, in absolute coordinates. `bounds` is where it is drawn, if not at its own
 * place (while dragging). A connector is a straight line across its box: its attachments,
 * waypoints and routing are not used.
 */
export function lineEnds(
	object: LineObject | ConnectorObject,
	{ x, y, width, height }: Box = object
): [Point, Point] {
	if (object.type === 'connector') {
		return [
			[x, y],
			[x + width, y + height]
		]
	}
	const [from, to] = object.points || [
		[0, height / 2],
		[width, height / 2]
	]
	return [
		[x + from[0], y + from[1]],
		[x + to[0], y + to[1]]
	]
}

/** The path of an arrowhead and how far before the tip the line ends */
function arrowShape(type: Exclude<ArrowType, 'none'>, size: number): { d: string; inset: number } {
	const back = -(size - 0.5)
	const half = size / 2 - 0.5
	const mid = -size / 2
	switch (type) {
		case 'arrow':
			return { d: `M${back} ${-half}L-0.5 0L${back} ${half}`, inset: 1 }
		case 'triangle':
			return { d: `M${back} ${-half}L-0.5 0L${back} ${half}Z`, inset: -back }
		case 'circle':
			return {
				d: `M${back} 0A${half} ${half} 0 1 0 -0.5 0A${half} ${half} 0 1 0 ${back} 0Z`,
				inset: -back
			}
		case 'diamond':
			return { d: `M${back} 0L${mid} ${-half}L-0.5 0L${mid} ${half}Z`, inset: -back }
		case 'bar':
			return { d: `M-0.5 ${-half}V${half}`, inset: 0.5 }
	}
}

/** Place the arrowheads of a line; they shrink on a line too short to hold them */
export function layoutArrows(
	from: Point,
	to: Point,
	startArrow: ArrowStyle | undefined,
	endArrow: ArrowStyle | undefined,
	strokeWidth: number
): ArrowLayout {
	const dx = to[0] - from[0]
	const dy = to[1] - from[1]
	const length = Math.hypot(dx, dy)
	// A line without length has no direction to point in
	if (!(length > 0) || !(strokeWidth > 0)) return { from, to }

	const sizeOf = (arrow?: ArrowStyle) =>
		arrow && arrow.type !== 'none' ? (arrow.size ?? DEFAULT_ARROW_SIZE) : 0
	const total = sizeOf(startArrow) + sizeOf(endArrow)
	const fit = total > 0 ? Math.min(1, (0.9 * length) / strokeWidth / total) : 1

	function marker(arrow?: ArrowStyle): ArrowMarker | undefined {
		if (!arrow || arrow.type === 'none') return undefined
		const size = Math.max(MIN_ARROW_SIZE, sizeOf(arrow) * fit)
		const { d, inset } = arrowShape(arrow.type, size)
		const filled = arrow.type !== 'arrow' && arrow.type !== 'bar' && arrow.filled !== false
		return { d, filled, size, refX: -inset }
	}
	const start = marker(startArrow)
	const end = marker(endArrow)

	// Never pull the ends past each other: that would turn the arrows around
	const cut = (m?: ArrowMarker) =>
		(m ? Math.min(-m.refX * strokeWidth, 0.45 * length) : 0) / length
	return {
		from: [from[0] + dx * cut(start), from[1] + dy * cut(start)],
		to: [to[0] - dx * cut(end), to[1] - dy * cut(end)],
		start,
		end
	}
}

interface ArrowLineProps
	extends Omit<React.SVGProps<SVGLineElement>, 'from' | 'to' | 'strokeWidth'> {
	/** Unique in the HTML document; the marker ids derive from it */
	id: string
	from: Point
	to: Point
	startArrow?: ArrowStyle
	endArrow?: ArrowStyle
	/** Width the line is drawn with */
	strokeWidth: number
	/** Width that sizes the arrows; differs from `strokeWidth` on a selected line */
	arrowWidth?: number
	/** Object id, for `animation/play.ts`; goes to the `<marker>`s */
	'data-anim-marker'?: string
}

/** A `<line>` with its arrowheads; the other props go to the `<line>` */
export function ArrowLine({
	id,
	from,
	to,
	startArrow,
	endArrow,
	strokeWidth,
	arrowWidth = strokeWidth,
	'data-anim-marker': animMarker,
	...lineProps
}: ArrowLineProps) {
	const layout = layoutArrows(from, to, startArrow, endArrow, arrowWidth)

	function markerDef(side: 'start' | 'end') {
		const marker = layout[side]
		if (!marker) return null
		const { d, filled, size, refX } = marker
		// Marker units are the drawn stroke width
		const drawnSize = (size * arrowWidth) / strokeWidth
		return (
			<marker
				id={`${id}-${side}`}
				data-anim-marker={animMarker}
				viewBox={`${-size} ${-size / 2} ${size} ${size}`}
				refX={refX}
				refY={0}
				markerWidth={drawnSize}
				markerHeight={drawnSize}
				orient="auto-start-reverse"
			>
				<path
					d={d}
					fill={filled ? lineProps.stroke : 'none'}
					stroke={lineProps.stroke}
					strokeWidth={1}
					strokeLinecap="round"
					strokeLinejoin="round"
					opacity={lineProps.strokeOpacity}
				/>
			</marker>
		)
	}

	return (
		<>
			{(layout.start || layout.end) && (
				<defs>
					{markerDef('start')}
					{markerDef('end')}
				</defs>
			)}
			<line
				x1={layout.from[0]}
				y1={layout.from[1]}
				x2={layout.to[0]}
				y2={layout.to[1]}
				strokeWidth={strokeWidth}
				{...lineProps}
				markerStart={layout.start && `url(#${id}-start)`}
				markerEnd={layout.end && `url(#${id}-end)`}
			/>
		</>
	)
}

/**
 * What an object and its shadow can cover: its box and line ends, with room for the stroke, the
 * arrows, the blur (a Gaussian fades out within 3 deviations) and `extra`. Without the offset.
 */
export function shadowRegion(
	object: PrezilloObject,
	style: ResolvedShapeStyle,
	bounds: Box = object,
	extra = 0
): Box {
	const { x, y, width, height } = bounds
	const xs = [x, x + width]
	const ys = [y, y + height]
	let arrow = DEFAULT_ARROW_SIZE
	if (object.type === 'line' || object.type === 'connector') {
		for (const [px, py] of lineEnds(object, bounds)) {
			xs.push(px)
			ys.push(py)
		}
		arrow = Math.max(arrow, object.startArrow?.size ?? 0, object.endArrow?.size ?? 0)
	}
	const pad = arrow * style.strokeWidth + 1.5 * (style.shadow?.blur ?? 0) + extra
	const left = Math.min(...xs) - pad
	const top = Math.min(...ys) - pad
	return {
		x: left,
		y: top,
		width: Math.max(...xs) + pad - left,
		height: Math.max(...ys) + pad - top
	}
}

interface ShadowedProps {
	/** Unique in the HTML document */
	id: string
	style: ResolvedShapeStyle
	object: PrezilloObject
	/** Where the object is drawn, if not at its own place (while dragging) */
	bounds?: Box
	children: React.ReactNode
}

/**
 * The drawn object with its drop shadow, if it has one. The group is there without a shadow too,
 * so that switching the shadow on does not remount the children.
 */
export function Shadowed({ id, style, object, bounds = object, children }: ShadowedProps) {
	if (!style.shadow) {
		return (
			<g>
				{null}
				{children}
			</g>
		)
	}

	const { offsetX, offsetY, blur, color } = style.shadow
	if (object.type === 'text') {
		// Text can overflow its box by any amount, which a filter region would cut off. This is
		// inherited by the HTML in the foreignObject. Custom bullet icons cast no shadow.
		const paint = `color-mix(in srgb, ${color} ${SHADOW_OPACITY * 100}%, transparent)`
		return (
			<g style={{ textShadow: `${offsetX}px ${offsetY}px ${blur}px ${paint}` }}>
				{null}
				{children}
			</g>
		)
	}

	// The region must be in user space: one relative to the bounding box is empty for a horizontal
	// or vertical line, which would hide the line. The 16 is room for a selected object's stroke.
	const region = shadowRegion(object, style, bounds, 16)

	return (
		<g filter={`url(#${id})`}>
			<defs>
				<filter
					id={id}
					filterUnits="userSpaceOnUse"
					x={region.x + Math.min(0, offsetX)}
					y={region.y + Math.min(0, offsetY)}
					width={region.width + Math.abs(offsetX)}
					height={region.height + Math.abs(offsetY)}
					colorInterpolationFilters="sRGB"
				>
					<feDropShadow
						dx={offsetX}
						dy={offsetY}
						stdDeviation={blur / 2}
						floodColor={color}
						floodOpacity={SHADOW_OPACITY}
					/>
				</filter>
			</defs>
			{children}
		</g>
	)
}

// vim: ts=4
