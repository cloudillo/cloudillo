// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * PDF Export - generates PDF from Prezillo presentations
 *
 * Uses svg2pdf.js + jsPDF to convert SVG slides to vector PDF.
 * Handles the conversion of foreignObject elements (text, QR codes)
 * to native SVG elements before PDF conversion.
 */

import type { BaseTextStyle, DeltaOp } from '@cloudillo/canvas-text'
import { clearTextMeasurements, createRichTextSVGElement } from '@cloudillo/canvas-text'
import type { Gradient } from '@cloudillo/canvas-tools'
import { createLinearGradientDef, createRadialGradientDef } from '@cloudillo/canvas-tools'
import {
	docBaseName,
	type EmbedRenderContext,
	embedLabel,
	embedPlaceholderSvg,
	nestSvg,
	parseSvg,
	type RenderEmbedOutcome,
	renderEmbedMap,
	sanitizeFilename,
	sanitizeSvg,
	stripXmlControl
} from '@cloudillo/core'
import {
	collectSvgFonts,
	type FontFaceRef,
	loadFontFaces,
	registerPdfFonts,
	resolveFontFamily
} from '@cloudillo/fonts'
import { jsPDF } from 'jspdf'
import { svg2pdf } from 'svg2pdf.js'

import {
	type ArrowMarker,
	layoutArrows,
	lineEnds,
	SHADOW_OPACITY,
	shadowRegion
} from '../components/arrow-markers'
import { calculateGridPositions } from '../components/TableGridRenderer'
import type {
	DocumentObject,
	ImageObject,
	PollFrameObject,
	PrezilloObject,
	QrCodeObject,
	RectObject,
	ResolvedShapeStyle,
	SymbolObject,
	TableGridObject,
	TextObject,
	ViewNode,
	YPrezilloDocument
} from '../crdt'
import {
	DEFAULT_SHAPE_STYLE,
	DEFAULT_TEXT_STYLE,
	resolveRichText,
	resolveShapeStyle,
	resolveTextStyle
} from '../crdt'
import { getBulletIcon, migrateBullet } from '../data/bullet-icons'
import { getSymbolById } from '../data/symbol-library'
import { buildFillProps, buildStrokeProps, calculateRotationTransform } from '../utils'
import {
	collectImageObjectsFromArray,
	createImageSVGElement,
	cropCachedImages,
	preloadImages
} from './image-embedder'
import { createQRCodeSVGElements } from './qr-renderer'
import { rasterizeShadow } from './shadow-raster'
import { createSVGTextElement } from './text-converter'
import type { PDFExportOptions, RenderContext } from './types'
import { getViewObjects } from './view-objects'

// Default slide dimensions (1920x1080 for 16:9)
const DEFAULT_WIDTH = 1920
const DEFAULT_HEIGHT = 1080

// PDF points per pixel (72 DPI)
const _POINTS_PER_PIXEL = 72 / 96

/** `RenderContext` plus the pre-rendered document embeds, keyed by object id */
export interface SlideRenderContext extends RenderContext {
	embeds?: Map<string, RenderEmbedOutcome>
}

export interface PDFExportRenderOptions extends PDFExportOptions {
	/** Without it every embed is a placeholder */
	embeds?: EmbedRenderContext
	signal?: AbortSignal
}

/**
 * Render every document embed among `objects` headlessly (no caching: each export asks
 * again). Failures stay in the map as `{ ok: false }` and print as placeholders.
 */
export function prerenderEmbeds(
	objects: PrezilloObject[],
	ctx: EmbedRenderContext
): Promise<Map<string, RenderEmbedOutcome>> {
	return renderEmbedMap(
		objects.filter((o): o is DocumentObject => o.type === 'document'),
		ctx
	)
}

/**
 * Convert percentage string to decimal (e.g., "50%" -> "0.5")
 * svg2pdf.js doesn't fully support percentage values for gradients
 */
function percentToDecimal(value: string): string {
	if (value.endsWith('%')) {
		return String(parseFloat(value) / 100)
	}
	return value
}

/**
 * Create gradient definition element
 * Note: Uses decimal values (0-1) instead of percentages for svg2pdf.js compatibility
 */
function createGradientDef(id: string, gradient: Gradient): SVGElement | null {
	if (gradient.type === 'linear' && gradient.stops) {
		const def = createLinearGradientDef(gradient.angle ?? 180, gradient.stops)
		const el = document.createElementNS('http://www.w3.org/2000/svg', 'linearGradient')
		el.setAttribute('id', id)
		// Convert percentages to decimals for svg2pdf.js compatibility
		el.setAttribute('x1', percentToDecimal(def.x1))
		el.setAttribute('y1', percentToDecimal(def.y1))
		el.setAttribute('x2', percentToDecimal(def.x2))
		el.setAttribute('y2', percentToDecimal(def.y2))

		for (const stop of def.stops) {
			const stopEl = document.createElementNS('http://www.w3.org/2000/svg', 'stop')
			stopEl.setAttribute('offset', percentToDecimal(stop.offset))
			stopEl.setAttribute('stop-color', stop.stopColor)
			el.appendChild(stopEl)
		}
		return el
	}

	if (gradient.type === 'radial' && gradient.stops) {
		const def = createRadialGradientDef(
			gradient.centerX ?? 0.5,
			gradient.centerY ?? 0.5,
			gradient.stops
		)
		const el = document.createElementNS('http://www.w3.org/2000/svg', 'radialGradient')
		el.setAttribute('id', id)
		// Convert percentages to decimals for svg2pdf.js compatibility
		el.setAttribute('cx', percentToDecimal(def.cx))
		el.setAttribute('cy', percentToDecimal(def.cy))
		el.setAttribute('r', percentToDecimal(def.r))

		for (const stop of def.stops) {
			const stopEl = document.createElementNS('http://www.w3.org/2000/svg', 'stop')
			stopEl.setAttribute('offset', percentToDecimal(stop.offset))
			stopEl.setAttribute('stop-color', stop.stopColor)
			el.appendChild(stopEl)
		}
		return el
	}

	return null
}

/**
 * Render a single object to SVG elements
 */
async function renderObjectToSVG(
	object: PrezilloObject,
	context: SlideRenderContext,
	defs: SVGDefsElement
): Promise<SVGElement | null> {
	const storedObj = context.doc.o.get(object.id)
	const style = storedObj ? resolveShapeStyle(context.doc, storedObj) : DEFAULT_SHAPE_STYLE
	const textStyle = storedObj ? resolveTextStyle(context.doc, storedObj) : DEFAULT_TEXT_STYLE

	// Build common props
	const strokeProps = buildStrokeProps(style)
	const gradientId = style.fillGradient ? `grad-${object.id}` : null
	const fillProps = buildFillProps(style, gradientId)

	// Add gradient definition if needed
	if (gradientId && style.fillGradient) {
		const gradDef = createGradientDef(gradientId, style.fillGradient)
		if (gradDef) defs.appendChild(gradDef)
	}

	// Calculate rotation transform
	const rotationTransform = calculateRotationTransform(object)
	const objectOpacity = object.opacity !== 1 ? object.opacity : undefined

	// Create wrapper group
	const g = document.createElementNS('http://www.w3.org/2000/svg', 'g')
	if (rotationTransform) g.setAttribute('transform', rotationTransform)
	if (objectOpacity !== undefined) g.setAttribute('opacity', String(objectOpacity))

	let content: SVGElement | DocumentFragment | null = null

	switch (object.type) {
		case 'rect': {
			const rectObj = object as RectObject
			const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
			rect.setAttribute('x', String(object.x))
			rect.setAttribute('y', String(object.y))
			rect.setAttribute('width', String(object.width))
			rect.setAttribute('height', String(object.height))
			if (rectObj.cornerRadius) {
				rect.setAttribute('rx', String(rectObj.cornerRadius))
			}
			applyStyleProps(rect, fillProps, strokeProps)
			content = rect
			break
		}

		case 'ellipse': {
			const ellipse = document.createElementNS('http://www.w3.org/2000/svg', 'ellipse')
			ellipse.setAttribute('cx', String(object.x + object.width / 2))
			ellipse.setAttribute('cy', String(object.y + object.height / 2))
			ellipse.setAttribute('rx', String(object.width / 2))
			ellipse.setAttribute('ry', String(object.height / 2))
			applyStyleProps(ellipse, fillProps, strokeProps)
			content = ellipse
			break
		}

		case 'line':
		case 'connector': {
			const [from, to] = lineEnds(object)
			const { startArrow, endArrow } = object
			const layout = layoutArrows(from, to, startArrow, endArrow, style.strokeWidth)
			const line = document.createElementNS('http://www.w3.org/2000/svg', 'line')
			line.setAttribute('x1', String(layout.from[0]))
			line.setAttribute('y1', String(layout.from[1]))
			line.setAttribute('x2', String(layout.to[0]))
			line.setAttribute('y2', String(layout.to[1]))
			applyStyleProps(line, {}, strokeProps)

			// Plain paths, not markers: `sanitizeSvg` drops markers from an embedded slide
			const angle = (Math.atan2(to[1] - from[1], to[0] - from[0]) * 180) / Math.PI
			content = document.createElementNS('http://www.w3.org/2000/svg', 'g')
			content.appendChild(line)
			if (layout.start) {
				content.appendChild(createArrowPath(layout.start, from, angle + 180, style))
			}
			if (layout.end) content.appendChild(createArrowPath(layout.end, to, angle, style))
			break
		}

		case 'text': {
			// Try rich text from Y.Text first, fall back to plain text
			const yText = resolveRichText(context.doc, object.id)
			const pdfFontFamily = resolveFontFamily(textStyle.fontFamily || 'Lato')

			if (yText && yText.length > 0) {
				const delta = yText.toDelta() as DeltaOp[]
				const baseStyle: BaseTextStyle = {
					fontFamily: pdfFontFamily,
					fontSize: textStyle.fontSize,
					fontWeight: textStyle.fontWeight,
					fontItalic: textStyle.fontItalic,
					textDecoration: textStyle.textDecoration,
					fill: textStyle.fill,
					textAlign: textStyle.textAlign,
					verticalAlign: textStyle.verticalAlign,
					lineHeight: textStyle.lineHeight,
					letterSpacing: textStyle.letterSpacing,
					listBullet: textStyle.listBullet
				}
				content = createRichTextSVGElement(
					delta,
					{
						x: object.x,
						y: object.y,
						width: object.width,
						height: object.height
					},
					baseStyle,
					getBulletIcon(migrateBullet(textStyle.listBullet) ?? '')
				)
			} else {
				// Fallback to plain text (legacy)
				const textObj = object as TextObject
				const textContent = textObj.text || ''
				if (textContent.trim() === '') return null

				const pdfTextStyle = {
					...textStyle,
					fontFamily: pdfFontFamily
				}

				content = createSVGTextElement(
					textContent,
					{
						x: object.x,
						y: object.y,
						width: object.width,
						height: object.height
					},
					pdfTextStyle
				)
			}
			break
		}

		case 'image': {
			const imageObj = object as ImageObject
			content = createImageSVGElement(imageObj, context.imageCache)
			break
		}

		case 'qrcode': {
			const qrObj = object as QrCodeObject
			content = await createQRCodeSVGElements(qrObj, {
				x: object.x,
				y: object.y,
				width: object.width,
				height: object.height
			})
			break
		}

		case 'pollframe': {
			// Render pollframe as a simple rect with label
			const pollObj = object as PollFrameObject
			const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
			rect.setAttribute('x', String(object.x))
			rect.setAttribute('y', String(object.y))
			rect.setAttribute('width', String(object.width))
			rect.setAttribute('height', String(object.height))
			applyStyleProps(rect, fillProps, strokeProps)

			const fragment = document.createDocumentFragment()
			fragment.appendChild(rect)

			// Add label if present
			if (pollObj.label) {
				const pdfLabelStyle = {
					...textStyle,
					fontFamily: resolveFontFamily(textStyle.fontFamily || 'Lato'),
					textAlign: 'center' as const,
					verticalAlign: 'middle' as const
				}
				const labelEl = createSVGTextElement(
					pollObj.label,
					{
						x: object.x,
						y: object.y,
						width: object.width,
						height: object.height
					},
					pdfLabelStyle
				)
				if (labelEl) fragment.appendChild(labelEl)
			}

			content = fragment
			break
		}

		case 'tablegrid': {
			// Render table grid as SVG lines
			const gridObj = object as TableGridObject
			const { cols, rows, columnWidths, rowHeights } = gridObj

			// Calculate column and row positions
			const colPositions = calculateGridPositions(cols, columnWidths, object.width)
			const rowPositions = calculateGridPositions(rows, rowHeights, object.height)

			// Use stroke style for grid lines (default to light gray)
			const strokeColor = style.stroke || '#e5e7eb'
			const strokeWidth = style.strokeWidth || 1
			const strokeOpacity = style.strokeOpacity ?? 1

			// Use fill style for background (default to none/transparent)
			const fillColor = style.fill || 'none'
			const fillOpacity = style.fillOpacity ?? 1

			const fragment = document.createDocumentFragment()

			// Outer border rect with fill
			const borderRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
			borderRect.setAttribute('x', String(object.x))
			borderRect.setAttribute('y', String(object.y))
			borderRect.setAttribute('width', String(object.width))
			borderRect.setAttribute('height', String(object.height))
			borderRect.setAttribute('fill', fillColor)
			if (fillOpacity !== 1) {
				borderRect.setAttribute('fill-opacity', String(fillOpacity))
			}
			borderRect.setAttribute('stroke', strokeColor)
			borderRect.setAttribute('stroke-width', String(strokeWidth))
			if (strokeOpacity !== 1) {
				borderRect.setAttribute('stroke-opacity', String(strokeOpacity))
			}
			fragment.appendChild(borderRect)

			// Vertical lines (column dividers) - skip first and last
			for (let i = 1; i < colPositions.length - 1; i++) {
				const xPos = colPositions[i]
				const line = document.createElementNS('http://www.w3.org/2000/svg', 'line')
				line.setAttribute('x1', String(object.x + xPos))
				line.setAttribute('y1', String(object.y))
				line.setAttribute('x2', String(object.x + xPos))
				line.setAttribute('y2', String(object.y + object.height))
				line.setAttribute('stroke', strokeColor)
				line.setAttribute('stroke-width', String(strokeWidth))
				if (strokeOpacity !== 1) {
					line.setAttribute('stroke-opacity', String(strokeOpacity))
				}
				fragment.appendChild(line)
			}

			// Horizontal lines (row dividers) - skip first and last
			for (let i = 1; i < rowPositions.length - 1; i++) {
				const yPos = rowPositions[i]
				const line = document.createElementNS('http://www.w3.org/2000/svg', 'line')
				line.setAttribute('x1', String(object.x))
				line.setAttribute('y1', String(object.y + yPos))
				line.setAttribute('x2', String(object.x + object.width))
				line.setAttribute('y2', String(object.y + yPos))
				line.setAttribute('stroke', strokeColor)
				line.setAttribute('stroke-width', String(strokeWidth))
				if (strokeOpacity !== 1) {
					line.setAttribute('stroke-opacity', String(strokeOpacity))
				}
				fragment.appendChild(line)
			}

			content = fragment
			break
		}

		case 'symbol': {
			const symbolObj = object as SymbolObject
			const symbol = getSymbolById(symbolObj.symbolId)

			if (!symbol) {
				// Fallback: render placeholder rect if symbol not found
				const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
				rect.setAttribute('x', String(object.x))
				rect.setAttribute('y', String(object.y))
				rect.setAttribute('width', String(object.width))
				rect.setAttribute('height', String(object.height))
				rect.setAttribute('fill', '#cccccc')
				rect.setAttribute('stroke', '#999999')
				rect.setAttribute('stroke-width', '1')
				rect.setAttribute('stroke-dasharray', '4 2')
				content = rect
				break
			}

			const [vbX, vbY, vbWidth, vbHeight] = symbol.viewBox

			// Calculate transform to fit symbol in bounds while preserving aspect ratio
			const symbolAspect = vbWidth / vbHeight
			const boundsAspect = object.width / object.height

			let scaleX: number
			let scaleY: number
			let offsetX = 0
			let offsetY = 0

			if (symbolAspect > boundsAspect) {
				// Symbol is wider - fit to width, center vertically
				scaleX = object.width / vbWidth
				scaleY = scaleX
				offsetY = (object.height - vbHeight * scaleY) / 2
			} else {
				// Symbol is taller - fit to height, center horizontally
				scaleY = object.height / vbHeight
				scaleX = scaleY
				offsetX = (object.width - vbWidth * scaleX) / 2
			}

			// Build fill value - use gradient if provided, otherwise use solid fill
			const fillValue = gradientId
				? `url(#${gradientId})`
				: fillProps.fill === 'none'
					? 'none'
					: fillProps.fill

			// Create group with transform
			const symbolG = document.createElementNS('http://www.w3.org/2000/svg', 'g')
			const translateX = object.x + offsetX - vbX * scaleX
			const translateY = object.y + offsetY - vbY * scaleY
			symbolG.setAttribute(
				'transform',
				`translate(${translateX}, ${translateY}) scale(${scaleX}, ${scaleY})`
			)

			// Create path element
			const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
			path.setAttribute('d', symbol.pathData)
			path.setAttribute('fill', fillValue || '#333333')
			if (style.fillOpacity !== undefined && style.fillOpacity !== 1) {
				path.setAttribute('fill-opacity', String(style.fillOpacity))
			}

			// Apply stroke (adjusted for scaling)
			if (style.stroke && style.stroke !== 'none') {
				path.setAttribute('stroke', style.stroke)
				path.setAttribute('stroke-width', String((style.strokeWidth || 1) / scaleX))
				if (style.strokeOpacity !== undefined && style.strokeOpacity !== 1) {
					path.setAttribute('stroke-opacity', String(style.strokeOpacity))
				}
				if (style.strokeDasharray) {
					path.setAttribute('stroke-dasharray', style.strokeDasharray)
				}
				if (style.strokeLinecap) {
					path.setAttribute('stroke-linecap', style.strokeLinecap)
				}
				if (style.strokeLinejoin) {
					path.setAttribute('stroke-linejoin', style.strokeLinejoin)
				}
			}

			symbolG.appendChild(path)
			content = symbolG
			break
		}

		case 'document': {
			const rendered = context.embeds?.get(object.id)
			// Already sanitized by renderEmbed; re-run as defense in depth before it joins this frame's
			// document (the slide tree itself is never attached, svg2pdf walks it detached)
			const page = rendered?.ok ? sanitizeSvg(rendered.pages[0]) : null
			const el = page ? nestSvg(page, object) : null
			if (el) {
				content = document.importNode(el, true)
				break
			}
			// No render (none asked, failed, or not render-capable) - placeholder
			const { app, ref } = embedLabel(object, context.ownerTag)
			const card = parseSvg(
				`<svg xmlns="http://www.w3.org/2000/svg">${embedPlaceholderSvg(object, app, ref)}</svg>`
			)
			const fragment = document.createDocumentFragment()
			for (const child of Array.from(card?.childNodes ?? [])) {
				fragment.appendChild(document.importNode(child, true))
			}
			content = fragment
			break
		}

		default: {
			// Fallback rectangle
			const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
			rect.setAttribute('x', String(object.x))
			rect.setAttribute('y', String(object.y))
			rect.setAttribute('width', String(object.width))
			rect.setAttribute('height', String(object.height))
			applyStyleProps(rect, fillProps, strokeProps)
			content = rect
		}
	}

	if (!content) return null
	if (!style.shadow) {
		g.appendChild(content)
		return g
	}

	// The shadow and the object sit side by side in `g`, each with its full opacity: svg2pdf does
	// not multiply nested opacities, the inner one replaces the outer
	g.removeAttribute('opacity')
	const shadow = await createShadow(object, content, style, style.shadow, defs)
	const body = document.createElementNS('http://www.w3.org/2000/svg', 'g')
	if (objectOpacity !== undefined) body.setAttribute('opacity', String(objectOpacity))
	body.appendChild(content)
	g.append(shadow, body)
	return g
}

/**
 * The shadow of the drawn `content`, to be put behind it. svg2pdf.js has no filters, so a blurred
 * shadow is an image, and so is one of content without a single paint to recolour. The others, and
 * those that cannot be drawn as an image, are an offset copy without blur.
 */
async function createShadow(
	object: PrezilloObject,
	content: SVGElement | DocumentFragment,
	style: ResolvedShapeStyle,
	shadow: NonNullable<ResolvedShapeStyle['shadow']>,
	defs: SVGDefsElement
): Promise<SVGElement> {
	const opacity = SHADOW_OPACITY * object.opacity
	const copy = createShadowCopy(object, content, shadow.color)
	if (shadow.blur > 0 || object.type === 'image' || object.type === 'qrcode') {
		const image = await rasterizeShadow({
			// An embedded document casts the shadow of its box, as on the canvas
			content: object.type === 'document' ? copy : content,
			defs,
			region: shadowRegion(object, style),
			measure: object.type === 'text',
			shadow,
			opacity
		})
		if (image) return image
	}
	copy.setAttribute('transform', `translate(${shadow.offsetX}, ${shadow.offsetY})`)
	copy.setAttribute('opacity', String(opacity))
	return copy
}

/** The object in a single colour */
function createShadowCopy(
	object: PrezilloObject,
	content: SVGElement | DocumentFragment,
	color: string
): SVGGElement {
	const copy = document.createElementNS('http://www.w3.org/2000/svg', 'g')
	// These have no single paint to recolour: the shadow of their box
	if (object.type === 'image' || object.type === 'document' || object.type === 'qrcode') {
		const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
		rect.setAttribute('x', String(object.x))
		rect.setAttribute('y', String(object.y))
		rect.setAttribute('width', String(object.width))
		rect.setAttribute('height', String(object.height))
		rect.setAttribute('fill', color)
		copy.appendChild(rect)
		return copy
	}
	copy.appendChild(content.cloneNode(true))
	for (const el of copy.querySelectorAll('[fill], [stroke]')) {
		for (const attr of ['fill', 'stroke']) {
			const paint = el.getAttribute(attr)
			if (paint && paint !== 'none' && paint !== 'transparent') el.setAttribute(attr, color)
		}
	}
	return copy
}

/** One arrowhead with its tip at an end of the line. `angle` is in degrees, towards the tip */
function createArrowPath(
	{ d, filled }: ArrowMarker,
	[x, y]: [number, number],
	angle: number,
	style: ResolvedShapeStyle
): SVGPathElement {
	const path = document.createElementNS('http://www.w3.org/2000/svg', 'path')
	path.setAttribute('d', d)
	path.setAttribute(
		'transform',
		`translate(${x}, ${y}) rotate(${angle}) scale(${style.strokeWidth})`
	)
	path.setAttribute('fill', filled ? style.stroke : 'none')
	path.setAttribute('stroke', style.stroke)
	path.setAttribute('stroke-width', '1')
	path.setAttribute('stroke-linecap', 'round')
	path.setAttribute('stroke-linejoin', 'round')
	if (style.strokeOpacity !== 1) {
		// Not `opacity`: in svg2pdf that replaces the opacity of the groups around it
		path.setAttribute('stroke-opacity', String(style.strokeOpacity))
		path.setAttribute('fill-opacity', String(style.strokeOpacity))
	}
	return path
}

/**
 * Apply fill and stroke props to an SVG element. The props have React's camelCase names, the
 * attributes need the SVG ones (`strokeWidth` -> `stroke-width`).
 */
function applyStyleProps(
	el: SVGElement,
	fillProps: Record<string, unknown>,
	strokeProps: Record<string, unknown>
): void {
	for (const [key, value] of Object.entries({ ...fillProps, ...strokeProps })) {
		if (value !== undefined) {
			el.setAttribute(
				key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`),
				String(value)
			)
		}
	}
}

/**
 * Render a slide/view to an SVG element
 */
export async function renderSlideToSVG(
	view: ViewNode,
	objects: PrezilloObject[],
	context: SlideRenderContext
): Promise<SVGSVGElement> {
	const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
	svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg')
	// Use 0,0 as origin - objects are already transformed to absolute positions
	// view.x/y is the slide position in the editor, not the content origin
	svg.setAttribute('viewBox', `0 0 ${view.width} ${view.height}`)
	svg.setAttribute('width', String(view.width))
	svg.setAttribute('height', String(view.height))

	// Create defs element for gradients
	const defs = document.createElementNS('http://www.w3.org/2000/svg', 'defs')
	svg.appendChild(defs)

	// Render background at origin (0,0)
	const bgRect = document.createElementNS('http://www.w3.org/2000/svg', 'rect')
	bgRect.setAttribute('x', '0')
	bgRect.setAttribute('y', '0')
	bgRect.setAttribute('width', String(view.width))
	bgRect.setAttribute('height', String(view.height))

	// Handle background gradient
	const gradient = view.backgroundGradient
	const hasGradient = gradient && gradient.type !== 'solid' && (gradient.stops?.length ?? 0) >= 2

	if (hasGradient && gradient?.stops) {
		const gradientId = `bg-grad-${view.id}`
		const gradDef = createGradientDef(gradientId, gradient as Gradient)
		if (gradDef) {
			defs.appendChild(gradDef)
			bgRect.setAttribute('fill', `url(#${gradientId})`)
		}
	} else {
		bgRect.setAttribute('fill', view.backgroundColor || '#ffffff')
	}

	svg.appendChild(bgRect)

	// Render objects (already properly filtered by getViewObjects)
	for (const object of objects) {
		const el = await renderObjectToSVG(object, context, defs)
		if (el) svg.appendChild(el)
	}

	return svg
}

/** Objects of a view that are drawn (visible and not presentation-hidden) */
function visibleViewObjects(doc: YPrezilloDocument, view: ViewNode): PrezilloObject[] {
	return getViewObjects(doc, view).filter((obj) => obj.visible && !obj.hidden)
}

/**
 * One view as a serialized SVG string: the render source's answer to `embed:render.req`.
 * Images are inlined with this document's own token; embeds render nested.
 */
export async function renderViewSvg(
	doc: YPrezilloDocument,
	view: ViewNode,
	/** deadline: epoch ms to stop waiting for fonts by */
	opts: { ownerTag?: string; token?: string; embeds?: EmbedRenderContext; deadline?: number }
): Promise<string> {
	let objects = visibleViewObjects(doc, view)
	const imageObjects = collectImageObjectsFromArray(objects)
	const imageCache = await preloadImages(imageObjects, opts.ownerTag, opts.token)
	await cropCachedImages(imageObjects, imageCache)
	const embeds = opts.embeds ? await prerenderEmbeds(objects, opts.embeds) : undefined
	const render = () =>
		renderSlideToSVG(view, objects, { doc, ownerTag: opts.ownerTag, imageCache, embeds })
	let svg = await render()
	// Text is laid out with whatever font is loaded: redo it once the slide's faces are in
	const wait = Math.min(3000, (opts.deadline ?? Number.POSITIVE_INFINITY) - Date.now())
	if (wait > 0 && (await loadFontFaces(collectSvgFonts(svg), wait))) {
		clearTextMeasurements()
		objects = visibleViewObjects(doc, view)
		svg = await render()
	}
	// XMLSerializer writes control characters as is, which the host's parse rejects
	return stripXmlControl(new XMLSerializer().serializeToString(svg))
}

/**
 * Export presentation to PDF
 */
export async function exportToPDF(
	doc: YPrezilloDocument,
	views: ViewNode[],
	options: PDFExportRenderOptions = {}
): Promise<void> {
	const { filename, ownerTag, token, onProgress, signal } = options

	if (views.length === 0) {
		throw new Error('No slides to export')
	}

	// Get document name
	const docName = docBaseName() || (doc.m.get('name') as string) || 'presentation'
	const safeName = sanitizeFilename(docName)
	const finalFilename = filename || `${safeName}.pdf`

	onProgress?.(0)

	// Collect all objects from all views
	const allObjects: PrezilloObject[] = []
	for (const view of views) {
		const viewObjects = getViewObjects(doc, view)
		allObjects.push(...viewObjects)
	}

	// Render document embeds up front (the app shows "Preparing embeds n of m")
	const embeds = options.embeds
		? await prerenderEmbeds(
				allObjects.filter((obj) => obj.visible && !obj.hidden),
				{ ...options.embeds, signal }
			)
		: undefined
	signal?.throwIfAborted()

	// Pre-load images
	const imageObjects = collectImageObjectsFromArray(allObjects)
	const imageCache = await preloadImages(imageObjects, ownerTag, token, (loaded, total) => {
		// Image loading is 0-30% of progress
		onProgress?.(Math.round((loaded / total) * 30))
	})
	await cropCachedImages(imageObjects, imageCache)

	signal?.throwIfAborted()

	const context: SlideRenderContext = {
		doc,
		ownerTag,
		imageCache,
		embeds
	}

	// Get first slide dimensions for PDF page size
	const firstView = views[0]
	const pageWidth = firstView.width || DEFAULT_WIDTH
	const pageHeight = firstView.height || DEFAULT_HEIGHT

	// Create PDF with custom page size (in mm)
	// Convert pixels to mm (assuming 96 DPI screen)
	const mmPerPixel = 25.4 / 96
	const pdfWidth = pageWidth * mmPerPixel
	const pdfHeight = pageHeight * mmPerPixel

	const pdf = new jsPDF({
		orientation: pdfWidth > pdfHeight ? 'landscape' : 'portrait',
		unit: 'mm',
		format: [pdfWidth, pdfHeight]
	})

	// svg2pdf asks for no compression, and jsPDF then stores the raw pixels of every transparent PNG
	const addImage = pdf.addImage.bind(pdf) as (...args: unknown[]) => jsPDF
	pdf.addImage = (...args: unknown[]) => {
		args[7] ??= 'FAST' // (data, format, x, y, width, height, alias, compression)
		return addImage(...args)
	}

	// Set display mode to single page (not book/spread layout)
	pdf.setDisplayMode('fullwidth', 'single', null)

	// Also set PageLayout directly in the PDF catalog
	const pdfInternal = pdf.internal as unknown as {
		events: { subscribe(event: string, cb: () => void): void }
		out(str: string): void
	}
	if (pdfInternal.events) {
		pdfInternal.events.subscribe('putCatalog', () => {
			pdfInternal.out('/PageLayout /SinglePage')
		})
	}

	// Render every slide first, so one pass finds the fonts they use, nested embeds included.
	// All slide SVGs are held in memory at once; stream per slide again if that matters
	const slides: SVGSVGElement[] = []
	for (const view of views) {
		signal?.throwIfAborted()
		slides.push(await renderSlideToSVG(view, visibleViewObjects(doc, view), context))
	}

	// Lato regular + bold always, as the fallback family
	const faces = new Map<string, FontFaceRef>()
	for (const face of [
		{ family: 'Lato', weight: 'normal', style: 'normal' } as const,
		{ family: 'Lato', weight: 'bold', style: 'normal' } as const,
		...slides.flatMap((svg) => collectSvgFonts(svg))
	]) {
		faces.set(`${face.family}|${face.weight}|${face.style}`, face)
	}
	// Slides were laid out with whatever font was loaded: redo them once their faces are in
	if (await loadFontFaces([...faces.values()])) {
		clearTextMeasurements()
		for (let i = 0; i < views.length; i++) {
			signal?.throwIfAborted()
			slides[i] = await renderSlideToSVG(views[i], visibleViewObjects(doc, views[i]), context)
		}
	}
	await registerPdfFonts(pdf, faces.values(), (loaded, total) => {
		// Font loading is 30-40% of progress
		onProgress?.(30 + Math.round((loaded / total) * 10))
	})

	// Convert each slide
	for (let i = 0; i < views.length; i++) {
		signal?.throwIfAborted()
		const view = views[i]

		// Calculate this view's dimensions in mm
		const vWidth = view.width || DEFAULT_WIDTH
		const vHeight = view.height || DEFAULT_HEIGHT
		const vPdfWidth = vWidth * mmPerPixel
		const vPdfHeight = vHeight * mmPerPixel

		// Add new page for subsequent slides
		if (i > 0) {
			pdf.addPage([vPdfWidth, vPdfHeight], vPdfWidth > vPdfHeight ? 'landscape' : 'portrait')
		}

		// Convert SVG to PDF using THIS view's dimensions
		await svg2pdf(slides[i], pdf, {
			x: 0,
			y: 0,
			width: vPdfWidth,
			height: vPdfHeight
		})

		// Update progress (40-100% for slide rendering)
		onProgress?.(40 + Math.round(((i + 1) / views.length) * 60))
	}

	// Save PDF
	signal?.throwIfAborted()
	pdf.save(finalFilename)
	onProgress?.(100)
}

/**
 * Download PDF export (convenience wrapper)
 */
export async function downloadPDF(
	doc: YPrezilloDocument,
	views: ViewNode[],
	ownerTag?: string,
	token?: string,
	options: Omit<PDFExportRenderOptions, 'ownerTag' | 'token'> = {}
): Promise<void> {
	await exportToPDF(doc, views, { ...options, ownerTag, token })
}

// vim: ts=4
