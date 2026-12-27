// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Blurred, true-shape shadows as images, for the exports that cannot use SVG filters */

import { blobToDataUrl, stripXmlControl } from '@cloudillo/core'
import { inlineSvgFonts } from '@cloudillo/fonts'

import type { Box } from '../components/arrow-markers'
import type { ResolvedShapeStyle } from '../crdt'

const SVG_NS = 'http://www.w3.org/2000/svg'

/** Longest side of a shadow image */
const MAX_RASTER_PX = 4096

interface ShadowRasterOptions {
	/** The drawn object; it is cloned, never attached or changed */
	content: SVGElement | DocumentFragment
	/** Gradients the content refers to */
	defs: SVGDefsElement
	/** What the content and its blur can cover, in slide coordinates, without the shadow offset */
	region: Box
	/**
	 * Extend the region to the measured size of the content. This attaches a copy to the
	 * document, so only for content this app has drawn itself: never for an embed.
	 */
	measure: boolean
	shadow: NonNullable<ResolvedShapeStyle['shadow']>
	/** Opacity of the shadow; it ends up in the pixels, as svg2pdf ignores it on an image */
	opacity: number
}

/** The box of the content together with `region`, which keeps its padding around the content */
function measuredRegion(content: Node, region: Box, blur: number): Box {
	const svg = document.createElementNS(SVG_NS, 'svg')
	svg.setAttribute('style', 'position:absolute;left:0;top:0;width:0;height:0;visibility:hidden')
	const g = document.createElementNS(SVG_NS, 'g')
	g.appendChild(content.cloneNode(true))
	svg.appendChild(g)
	document.body.appendChild(svg)
	try {
		const box = g.getBBox()
		const pad = 1.5 * blur + 2
		const x = Math.min(region.x, box.x - pad)
		const y = Math.min(region.y, box.y - pad)
		return {
			x,
			y,
			width: Math.max(region.x + region.width, box.x + box.width + pad) - x,
			height: Math.max(region.y + region.height, box.y + box.height + pad) - y
		}
	} finally {
		svg.remove()
	}
}

/**
 * The shadow of `content` as a PNG `<image>`, placed with its offset. Null if it cannot be drawn,
 * e.g. without a canvas (jsdom).
 */
export async function rasterizeShadow({
	content,
	defs,
	region,
	measure,
	shadow: { offsetX, offsetY, blur, color },
	opacity
}: ShadowRasterOptions): Promise<SVGImageElement | null> {
	if (typeof OffscreenCanvas === 'undefined') return null
	try {
		const { x, y, width, height } = measure ? measuredRegion(content, region, blur) : region

		const svg = document.createElementNS(SVG_NS, 'svg')
		svg.setAttribute('viewBox', `${x} ${y} ${width} ${height}`)
		svg.setAttribute('width', String(width))
		svg.setAttribute('height', String(height))
		svg.append(defs.cloneNode(true), content.cloneNode(true))
		// An SVG drawn as an image loads no outside fonts
		const source = await inlineSvgFonts(
			stripXmlControl(new XMLSerializer().serializeToString(svg))
		)
		const img = new Image()
		img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`
		await img.decode()

		// A blurred shadow has no detail that needs more pixels
		const scale = Math.min(
			blur > 0 ? Math.min(2, Math.max(0.25, 8 / blur)) : 2,
			MAX_RASTER_PX / Math.max(width, height)
		)
		const w = Math.max(1, Math.round(width * scale))
		const h = Math.max(1, Math.round(height * scale))
		const canvas = new OffscreenCanvas(w, h)
		const ctx = canvas.getContext('2d')
		if (!ctx) return null
		// The content itself is drawn outside the canvas, so that only its shadow lands on it
		ctx.shadowOffsetX = w
		ctx.shadowBlur = blur * scale
		ctx.shadowColor = color
		ctx.globalAlpha = opacity
		ctx.drawImage(img, -w, 0, w, h)
		const href = await blobToDataUrl(await canvas.convertToBlob({ type: 'image/png' }))

		const image = document.createElementNS(SVG_NS, 'image')
		image.setAttribute('x', String(x + offsetX))
		image.setAttribute('y', String(y + offsetY))
		image.setAttribute('width', String(width))
		image.setAttribute('height', String(height))
		image.setAttribute('preserveAspectRatio', 'none')
		image.setAttribute('href', href)
		return image
	} catch (err) {
		console.warn('Cannot draw a shadow as an image:', err)
		return null
	}
}

// vim: ts=4
