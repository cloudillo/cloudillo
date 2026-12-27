// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * ObjectShape component - Renders a shape object on the canvas
 *
 * Supports rect, ellipse, line, and text object types with rotation and styling.
 * Memoized to prevent unnecessary re-renders when unrelated state changes.
 */

import type { BaseTextStyle } from '@cloudillo/canvas-text'
import { RichTextDisplay } from '@cloudillo/canvas-text'
import type { Gradient } from '@cloudillo/canvas-tools'
import {
	createLinearGradientDef,
	createRadialGradientDef,
	UnsupportedObjectPlaceholder
} from '@cloudillo/canvas-tools'
import { type EmbedViewReportPayload, getAppBus } from '@cloudillo/core'
import { SvgViewEmbed } from '@cloudillo/react'
import type { TFunction } from 'i18next'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type {
	ObjectId,
	PrezilloObject,
	ResolvedTextStyle,
	resolveShapeStyle,
	resolveTextStyle,
	YPrezilloDocument
} from '../crdt'
import { resolveRichText } from '../crdt'
import { buildBulletIconUrl } from '../data/bullet-icons'
import { useResolvedRichText } from '../hooks/useResolvedRichText'
import { buildFillProps, buildStrokeProps, calculateRotationTransformFromBounds } from '../utils'
import { ArrowLine, lineEnds, Shadowed } from './arrow-markers'
import { ImageRenderer } from './ImageRenderer'
import { PollFrameRenderer } from './PollFrameRenderer'
import { QRCodeRenderer } from './QRCodeRenderer'
import { StateVarRenderer } from './StateVarRenderer'
import { SymbolRenderer } from './SymbolRenderer'
import { TableGridRenderer } from './TableGridRenderer'

/**
 * Render SVG gradient definition using library functions
 */
export function GradientDef({ id, gradient }: { id: string; gradient: Gradient }) {
	if (gradient.type === 'linear' && gradient.stops) {
		const def = createLinearGradientDef(gradient.angle ?? 180, gradient.stops)
		return (
			<linearGradient id={id} x1={def.x1} y1={def.y1} x2={def.x2} y2={def.y2}>
				{def.stops.map((stop, i) => (
					<stop key={i} offset={stop.offset} stopColor={stop.stopColor} />
				))}
			</linearGradient>
		)
	}

	if (gradient.type === 'radial' && gradient.stops) {
		const def = createRadialGradientDef(
			gradient.centerX ?? 0.5,
			gradient.centerY ?? 0.5,
			gradient.stops
		)
		return (
			<radialGradient id={id} cx={def.cx} cy={def.cy} r={def.r}>
				{def.stops.map((stop, i) => (
					<stop key={i} offset={stop.offset} stopColor={stop.stopColor} />
				))}
			</radialGradient>
		)
	}

	return null
}

export interface ObjectShapeProps {
	object: PrezilloObject
	doc: YPrezilloDocument
	style: ReturnType<typeof resolveShapeStyle>
	textStyle: ReturnType<typeof resolveTextStyle>
	isSelected: boolean
	isHovered: boolean
	isStackedHighlight?: boolean // Shows when this object will move with a hovered object
	onClick: (e: React.MouseEvent) => void
	onDoubleClick?: (e: React.MouseEvent) => void
	onContextMenu?: (e: React.MouseEvent) => void
	onPointerDown?: (e: React.PointerEvent) => void
	onPointerEnter?: (e: React.PointerEvent) => void
	onPointerLeave?: (e: React.PointerEvent) => void
	// Optional bounds override for temporary state during drag/resize/rotate/pivot
	tempBounds?: {
		x: number
		y: number
		width: number
		height: number
		rotation?: number
		pivotX?: number
		pivotY?: number
	}
	// Image rendering props
	ownerTag?: string
	token?: string
	scale?: number
	// Source file ID for document embedding
	sourceFileId?: string
	// Whether this document embed is active (interactive)
	activeDocument?: boolean
	// Show instance indicator
	showInstanceIndicator?: boolean
	// State values for statevar objects
	stateValues?: {
		userCount: number
	}
	// Embedded document reported its view (natural size, kind)
	onDocumentReport?: (objectId: string, report: EmbedViewReportPayload) => void
	// "Use current view" on an embedded document; set only when the presentation is editable
	onDocumentUseView?: (objectId: string, nav: string) => void
	// "Allow editing" on an embedded document; set only when the presentation is editable
	onDocumentEditable?: (objectId: string, fileId: string, editable: boolean) => unknown
	// Host-controlled interact mode for embedded documents (chrome Interact / Done / Esc)
	onDocumentActivate?: (objectId: ObjectId | null) => void
}

/**
 * Shallow equality check for style objects
 */
function shallowEqual<T extends object>(a: T, b: T): boolean {
	if (a === b) return true
	if (!a || !b) return false
	const keysA = Object.keys(a) as (keyof T)[]
	const keysB = Object.keys(b)
	if (keysA.length !== keysB.length) return false
	for (const key of keysA) {
		if (a[key] !== b[key]) return false
	}
	return true
}

/**
 * Custom comparison function for React.memo
 * Only re-renders when relevant props change
 */
function arePropsEqual(prev: ObjectShapeProps, next: ObjectShapeProps): boolean {
	return (
		prev.object === next.object &&
		prev.doc === next.doc &&
		prev.isSelected === next.isSelected &&
		prev.isHovered === next.isHovered &&
		prev.isStackedHighlight === next.isStackedHighlight &&
		prev.tempBounds === next.tempBounds &&
		prev.showInstanceIndicator === next.showInstanceIndicator &&
		prev.activeDocument === next.activeDocument &&
		prev.onDocumentReport === next.onDocumentReport &&
		prev.onDocumentUseView === next.onDocumentUseView &&
		prev.onDocumentEditable === next.onDocumentEditable &&
		prev.onDocumentActivate === next.onDocumentActivate &&
		shallowEqual(prev.style, next.style) &&
		shallowEqual(prev.textStyle, next.textStyle)
	)
}

/**
 * Convert ResolvedTextStyle to BaseTextStyle for canvas-text
 */
function toBaseTextStyle(ts: ResolvedTextStyle): BaseTextStyle {
	return {
		fontFamily: ts.fontFamily,
		fontSize: ts.fontSize,
		fontWeight: ts.fontWeight,
		fontItalic: ts.fontItalic,
		textDecoration: ts.textDecoration,
		fill: ts.fill,
		textAlign: ts.textAlign,
		verticalAlign: ts.verticalAlign,
		lineHeight: ts.lineHeight,
		letterSpacing: ts.letterSpacing,
		listBullet: ts.listBullet
	}
}

/** Screen-reader name of an object: its type, plus its alt text, name or text if it has one */
export function objectLabel(t: TFunction, doc: YPrezilloDocument, object: PrezilloObject): string {
	const types: Record<PrezilloObject['type'], string> = {
		rect: t('Rectangle'),
		ellipse: t('Ellipse'),
		line: t('Line'),
		path: t('Path'),
		polygon: t('Polygon'),
		text: t('Text'),
		image: t('Image'),
		embed: t('Embed'),
		document: t('Embedded document'),
		connector: t('Connector'),
		qrcode: t('QR code'),
		pollframe: t('Poll frame'),
		tablegrid: t('Table'),
		symbol: t('Symbol'),
		statevar: t('Live value'),
		unknown: t('Unsupported object')
	}
	const alt = object.type === 'image' ? object.alt?.trim() : undefined
	const text = (alt || object.name || resolveRichText(doc, object.id)?.toString() || '').trim()
	return text ? `${types[object.type]}, ${text.slice(0, 120)}` : types[object.type]
}

export const ObjectShape = React.memo(function ObjectShape({
	object,
	doc,
	style,
	textStyle,
	isSelected,
	isHovered,
	isStackedHighlight,
	onClick,
	onDoubleClick,
	onContextMenu,
	onPointerDown,
	onPointerEnter,
	onPointerLeave,
	tempBounds,
	ownerTag,
	token,
	scale,
	sourceFileId,
	activeDocument,
	showInstanceIndicator,
	stateValues,
	onDocumentReport,
	onDocumentUseView,
	onDocumentEditable,
	onDocumentActivate
}: ObjectShapeProps) {
	const { t } = useTranslation()
	const yText = useResolvedRichText(doc, object.id)
	// The slide thumbnails show the same object in this HTML document: ids per mount
	const mountId = `${React.useId().replace(/[^\w-]/g, '')}-${object.id}`
	// keyed on text length; same-length edits leave the aria-label stale until next change
	const label = React.useMemo(
		() => objectLabel(t, doc, object),
		[t, doc, object, yText, yText?.length]
	)
	// Use temp bounds if provided, otherwise use object bounds
	const x = tempBounds?.x ?? object.x
	const y = tempBounds?.y ?? object.y
	const width = tempBounds?.width ?? object.width
	const height = tempBounds?.height ?? object.height
	const rotation = tempBounds?.rotation ?? object.rotation ?? 0
	const pivotX = tempBounds?.pivotX ?? object.pivotX ?? 0.5
	const pivotY = tempBounds?.pivotY ?? object.pivotY ?? 0.5

	// Apply rotation transform using centralized utility
	const rotationTransform = calculateRotationTransformFromBounds(
		x,
		y,
		width,
		height,
		rotation,
		pivotX,
		pivotY
	)

	// Object opacity (different from fill/stroke opacity)
	// Hidden objects render at 50% opacity in edit mode
	const baseOpacity = object.opacity ?? 1
	const hiddenMultiplier = object.hidden ? 0.5 : 1
	const finalOpacity = baseOpacity * hiddenMultiplier
	const objectOpacity = finalOpacity !== 1 ? finalOpacity : undefined

	// Role and name ride on the element that carries the handlers: the outer <g> for most types,
	// the shape itself for rect / ellipse / line / path
	const commonProps = {
		role: 'img',
		'aria-label': label,
		onClick,
		onDoubleClick,
		onContextMenu,
		onPointerDown,
		onPointerEnter,
		onPointerLeave,
		style: { cursor: 'pointer', pointerEvents: 'all' as const }
	}

	// Active document overlay (solid blue border when document is interactive)
	const activeDocumentOverlay = activeDocument ? (
		<rect
			x={x - 1}
			y={y - 1}
			width={width + 2}
			height={height + 2}
			fill="none"
			stroke="#0066ff"
			strokeWidth={2}
			rx={4}
			pointerEvents="none"
		/>
	) : null

	// Hover bounding box overlay (shown when hovered and not selected)
	const hoverOverlay =
		isHovered && !isSelected ? (
			<rect
				x={x - 1}
				y={y - 1}
				width={width + 2}
				height={height + 2}
				fill="none"
				stroke="#0066ff"
				strokeWidth={1}
				strokeOpacity={0.5}
				strokeDasharray="4 2"
				pointerEvents="none"
			/>
		) : null

	// Stacked highlight overlay (shown when this object will move with a hovered object)
	const stackedOverlay = isStackedHighlight ? (
		<rect
			x={x - 2}
			y={y - 2}
			width={width + 4}
			height={height + 4}
			fill="none"
			stroke="#0066ff"
			strokeWidth={2}
			strokeOpacity={0.7}
			strokeDasharray="6 3"
			pointerEvents="none"
		>
			{/* Subtle animation to draw attention */}
			<animate
				attributeName="stroke-dashoffset"
				from="0"
				to="18"
				dur="1s"
				repeatCount="indefinite"
			/>
		</rect>
	) : null

	// Instance indicator for prototype instances (small link icon in top-left)
	// Only show when object has prototypeId or showInstanceIndicator is true
	const isInstance = object.prototypeId !== undefined || showInstanceIndicator
	const indicatorScale = scale ? 1 / scale : 1
	const instanceIndicator = isInstance ? (
		<g
			transform={`translate(${x + 4 * indicatorScale}, ${y + 4 * indicatorScale}) scale(${indicatorScale})`}
			pointerEvents="none"
			className="instance-indicator"
		>
			{/* Small link/chain icon to indicate prototype instance */}
			<circle r="8" fill="rgba(0, 102, 255, 0.9)" />
			<path
				d="M-3 0h2.5a2.5 2.5 0 0 1 0 5h-2.5M3 0h-2.5a2.5 2.5 0 0 0 0 5h2.5M-1 2.5h2"
				transform="translate(0, -2.5) scale(0.8)"
				fill="none"
				stroke="white"
				strokeWidth="1.5"
				strokeLinecap="round"
			/>
		</g>
	) : null

	// Hidden indicator (crossed eye icon in top-right corner)
	// Always show for hidden objects so they're clearly identifiable
	const hiddenIndicator = object.hidden ? (
		<g
			transform={`translate(${x + width - 4 * indicatorScale}, ${y + 4 * indicatorScale}) scale(${indicatorScale})`}
			pointerEvents="none"
			className="hidden-indicator"
		>
			{/* Crossed eye icon to indicate hidden object */}
			<circle r="8" fill="rgba(100, 100, 100, 0.9)" />
			{/* Eye shape */}
			<ellipse cx="0" cy="0" rx="4" ry="2.5" fill="none" stroke="white" strokeWidth="1.2" />
			<circle cx="0" cy="0" r="1.2" fill="white" />
			{/* Diagonal slash */}
			<line
				x1="-4"
				y1="4"
				x2="4"
				y2="-4"
				stroke="white"
				strokeWidth="1.5"
				strokeLinecap="round"
			/>
		</g>
	) : null

	// Build SVG stroke and fill props using centralized utilities
	const strokeProps = buildStrokeProps(style, isSelected)
	const gradientId = style.fillGradient ? `grad-${object.id}` : null
	const fillProps = buildFillProps(style, gradientId)

	// Gradient definition element (if needed)
	const gradientDef =
		gradientId && style.fillGradient ? (
			<defs>
				<GradientDef id={gradientId} gradient={style.fillGradient} />
			</defs>
		) : null

	// For the group around the drawn object only: the overlays cast no shadow
	const shadowProps = {
		id: `shadow-${mountId}`,
		style,
		object,
		bounds: { x, y, width, height }
	}

	switch (object.type) {
		case 'rect':
			return (
				<g transform={rotationTransform} opacity={objectOpacity}>
					{gradientDef}
					<Shadowed {...shadowProps}>
						<rect
							x={x}
							y={y}
							width={width}
							height={height}
							rx={
								typeof object.cornerRadius === 'number'
									? object.cornerRadius
									: undefined
							}
							{...fillProps}
							{...strokeProps}
							{...commonProps}
						/>
					</Shadowed>
					{hoverOverlay}
					{stackedOverlay}
					{instanceIndicator}
					{hiddenIndicator}
				</g>
			)

		case 'ellipse':
			return (
				<g transform={rotationTransform} opacity={objectOpacity}>
					{gradientDef}
					<Shadowed {...shadowProps}>
						<ellipse
							cx={x + width / 2}
							cy={y + height / 2}
							rx={width / 2}
							ry={height / 2}
							{...fillProps}
							{...strokeProps}
							{...commonProps}
						/>
					</Shadowed>
					{hoverOverlay}
					{stackedOverlay}
					{instanceIndicator}
					{hiddenIndicator}
				</g>
			)

		case 'line':
		case 'connector': {
			const [from, to] = lineEnds(object, { x, y, width, height })
			return (
				<g transform={rotationTransform} opacity={objectOpacity}>
					<Shadowed {...shadowProps}>
						<ArrowLine
							id={`arrow-${mountId}`}
							from={from}
							to={to}
							startArrow={object.startArrow}
							endArrow={object.endArrow}
							arrowWidth={style.strokeWidth}
							{...strokeProps}
							{...commonProps}
						/>
					</Shadowed>
					{hoverOverlay}
					{stackedOverlay}
					{instanceIndicator}
					{hiddenIndicator}
				</g>
			)
		}

		case 'text': {
			const textContent = object.text || ''
			const isEmpty = !yText || (yText.length === 0 && textContent.trim() === '')
			const bulletIconUrl = buildBulletIconUrl(textStyle.listBullet)
			return (
				<g transform={rotationTransform} opacity={objectOpacity} {...commonProps}>
					<Shadowed {...shadowProps}>
						{yText ? (
							<RichTextDisplay
								x={x}
								y={y}
								width={width}
								height={height}
								yText={yText}
								baseStyle={toBaseTextStyle(textStyle)}
								bulletIconUrl={bulletIconUrl}
								isPlaceholder={isEmpty}
							/>
						) : (
							// Fallback for objects without Y.Text (shouldn't happen after migration)
							<foreignObject
								x={x}
								y={y}
								width={width}
								height={height}
								style={{ overflow: 'visible' }}
							>
								<div
									style={{
										color: '#999',
										fontStyle: 'italic',
										fontFamily: textStyle.fontFamily,
										fontSize: textStyle.fontSize
									}}
								>
									{t('Click to add text')}
								</div>
							</foreignObject>
						)}
					</Shadowed>
					{/* Invisible rect for click handling since foreignObject has pointerEvents: none */}
					<rect
						x={x}
						y={y}
						width={width}
						height={height}
						fill="transparent"
						stroke="none"
					/>
					{hoverOverlay}
					{stackedOverlay}
					{instanceIndicator}
					{hiddenIndicator}
				</g>
			)
		}

		case 'image':
			return (
				<g transform={rotationTransform} opacity={objectOpacity} {...commonProps}>
					{gradientDef}
					<Shadowed {...shadowProps}>
						<rect
							x={x}
							y={y}
							width={width}
							height={height}
							{...fillProps}
							stroke="none"
						/>
						<ImageRenderer
							object={object}
							ownerTag={ownerTag}
							token={token}
							scale={scale}
							bounds={{ x, y, width, height }}
						/>
						<rect
							x={x}
							y={y}
							width={width}
							height={height}
							fill="none"
							{...strokeProps}
						/>
					</Shadowed>
					{hoverOverlay}
					{stackedOverlay}
					{instanceIndicator}
					{hiddenIndicator}
				</g>
			)

		case 'document':
			return (
				<g transform={rotationTransform} opacity={objectOpacity} {...commonProps}>
					{/* A filter on a live embed would repaint with it: a card behind casts the shadow */}
					{style.shadow && (
						<Shadowed {...shadowProps}>
							<rect
								x={x}
								y={y}
								width={width}
								height={height}
								fill="var(--col-container-low)"
							/>
						</Shadowed>
					)}
					<SvgViewEmbed
						x={x}
						y={y}
						width={width}
						height={height}
						fileId={object.fileId}
						contentType={object.contentType}
						sourceFileId={sourceFileId || ''}
						appId={object.appId}
						owner={ownerTag}
						access={object.editable && onDocumentEditable ? 'write' : 'read'}
						nav={object.navState || undefined}
						settings={{ sizing: 'box', lastNatural: object.aspectRatio }}
						canInteract={!!activeDocument}
						active={!!activeDocument}
						canEdit={!!onDocumentUseView}
						selected={isSelected}
						onReport={
							onDocumentReport
								? (report) => onDocumentReport(object.id, report)
								: undefined
						}
						actions={{
							...(onDocumentActivate && {
								onActivate: () => onDocumentActivate(object.id as ObjectId),
								onDeactivate: () => onDocumentActivate(null)
							}),
							...(onDocumentUseView && {
								onUseCurrentView: (nav: string) =>
									onDocumentUseView(object.id, nav),
								onChangeView: async () => {
									const nav = await getAppBus().pickEmbedView({
										fileId: object.fileId,
										contentType: object.contentType,
										nav: object.navState,
										sourceFileId
									})
									if (nav !== undefined) onDocumentUseView(object.id, nav)
								}
							}),
							...(onDocumentEditable && {
								editable: !!object.editable,
								onEditableChange: (editable: boolean) =>
									onDocumentEditable(object.id, object.fileId, editable)
							})
						}}
					/>
					{/* Invisible rect for click handling */}
					<rect
						x={x}
						y={y}
						width={width}
						height={height}
						fill="transparent"
						stroke="none"
						pointerEvents={activeDocument ? 'none' : undefined}
					/>
					{activeDocumentOverlay}
					{hoverOverlay}
					{stackedOverlay}
					{instanceIndicator}
					{hiddenIndicator}
				</g>
			)

		case 'qrcode':
			return (
				<g transform={rotationTransform} opacity={objectOpacity} {...commonProps}>
					<Shadowed {...shadowProps}>
						<QRCodeRenderer object={object} bounds={{ x, y, width, height }} />
					</Shadowed>
					{/* Invisible rect for click handling */}
					<rect
						x={x}
						y={y}
						width={width}
						height={height}
						fill="transparent"
						stroke="none"
					/>
					{hoverOverlay}
					{stackedOverlay}
					{instanceIndicator}
					{hiddenIndicator}
				</g>
			)

		case 'pollframe':
			return (
				<g transform={rotationTransform} opacity={objectOpacity} {...commonProps}>
					<Shadowed {...shadowProps}>
						<PollFrameRenderer
							object={object}
							style={style}
							textStyle={textStyle}
							bounds={{ x, y, width, height }}
							voteCount={0}
							isWinner={false}
							hasMyVote={false}
							isInteractive={false}
							isEditMode={true}
						/>
					</Shadowed>
					{hoverOverlay}
					{stackedOverlay}
					{instanceIndicator}
					{hiddenIndicator}
				</g>
			)

		case 'tablegrid':
			return (
				<g transform={rotationTransform} opacity={objectOpacity} {...commonProps}>
					<Shadowed {...shadowProps}>
						<TableGridRenderer
							object={object}
							style={style}
							bounds={{ x, y, width, height }}
						/>
					</Shadowed>
					{/* Invisible rect for click handling */}
					<rect
						x={x}
						y={y}
						width={width}
						height={height}
						fill="transparent"
						stroke="none"
					/>
					{hoverOverlay}
					{stackedOverlay}
					{instanceIndicator}
					{hiddenIndicator}
				</g>
			)

		case 'symbol':
			return (
				<g transform={rotationTransform} opacity={objectOpacity} {...commonProps}>
					{gradientDef}
					<Shadowed {...shadowProps}>
						<SymbolRenderer
							object={object}
							style={style}
							bounds={{ x, y, width, height }}
							gradientId={gradientId}
						/>
					</Shadowed>
					{/* Invisible rect for click handling */}
					<rect
						x={x}
						y={y}
						width={width}
						height={height}
						fill="transparent"
						stroke="none"
					/>
					{hoverOverlay}
					{stackedOverlay}
					{instanceIndicator}
					{hiddenIndicator}
				</g>
			)

		case 'statevar':
			return (
				<g transform={rotationTransform} opacity={objectOpacity} {...commonProps}>
					<Shadowed {...shadowProps}>
						<StateVarRenderer
							object={object}
							textStyle={textStyle}
							bounds={{ x, y, width, height }}
							stateValues={stateValues ?? { userCount: 1 }}
						/>
					</Shadowed>
					{/* Invisible rect for click handling */}
					<rect
						x={x}
						y={y}
						width={width}
						height={height}
						fill="transparent"
						stroke="none"
					/>
					{hoverOverlay}
					{stackedOverlay}
					{instanceIndicator}
					{hiddenIndicator}
				</g>
			)

		case 'unknown': {
			// Placeholder for an object type from a newer client
			return (
				<g transform={rotationTransform} opacity={objectOpacity}>
					<UnsupportedObjectPlaceholder
						x={x}
						y={y}
						width={width}
						height={height}
						label={t('Unsupported object')}
						{...commonProps}
					/>
					{hoverOverlay}
					{stackedOverlay}
					{instanceIndicator}
					{hiddenIndicator}
				</g>
			)
		}

		default:
			// Fallback rectangle for unsupported types
			return (
				<g transform={rotationTransform} opacity={objectOpacity}>
					{gradientDef}
					<Shadowed {...shadowProps}>
						<rect
							x={x}
							y={y}
							width={width}
							height={height}
							{...fillProps}
							{...strokeProps}
							{...commonProps}
						/>
					</Shadowed>
					{hoverOverlay}
					{stackedOverlay}
					{instanceIndicator}
					{hiddenIndicator}
				</g>
			)
	}
}, arePropsEqual)

// vim: ts=4
