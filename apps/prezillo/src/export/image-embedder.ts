// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Image embedder - fetches images and converts to base64 data URLs
 *
 * This module handles image embedding for PDF export by:
 * 1. Collecting all image objects from the document
 * 2. Fetching images via the Cloudillo API
 * 3. Converting them to base64 data URLs for embedding
 */

import { blobToDataUrl, EXPORT_IMAGE_VARIANT, fetchAsDataUrl, getFileUrl } from '@cloudillo/core'

import { fullImageBounds } from '../components/ImageRenderer'
import type { ImageObject, PrezilloObject, YPrezilloDocument } from '../crdt'

/**
 * Collect all image objects from a document
 */
export function collectImageObjects(doc: YPrezilloDocument): ImageObject[] {
	const images: ImageObject[] = []

	doc.o.forEach((stored, id) => {
		// Check if it's an image type
		if (stored.t === 'I' && 'fid' in stored) {
			const obj = {
				id,
				type: 'image' as const,
				fileId: stored.fid,
				x: stored.xy?.[0] ?? 0,
				y: stored.xy?.[1] ?? 0,
				width: stored.wh?.[0] ?? 100,
				height: stored.wh?.[1] ?? 100
			} as ImageObject

			images.push(obj)
		}
	})

	return images
}

/**
 * Collect image objects from a specific set of objects
 */
export function collectImageObjectsFromArray(objects: PrezilloObject[]): ImageObject[] {
	return objects.filter((obj): obj is ImageObject => obj.type === 'image')
}

/**
 * Pre-load all images and create a cache of base64 data URLs
 *
 * @param images - Array of image objects to pre-load
 * @param ownerTag - Owner tag for constructing image URLs
 * @param onProgress - Optional progress callback
 * @returns Map of fileId to base64 data URL
 */
export async function preloadImages(
	images: ImageObject[],
	ownerTag?: string,
	token?: string,
	onProgress?: (loaded: number, total: number) => void
): Promise<Map<string, string>> {
	const cache = new Map<string, string>()
	const total = images.length
	let loaded = 0

	// Deduplicate by fileId
	const uniqueFileIds = new Set(
		images.map((img) => img.fileId).filter((id): id is string => Boolean(id))
	)

	const promises = Array.from(uniqueFileIds).map(async (fileId) => {
		try {
			// Skip if no ownerTag available
			if (!ownerTag) {
				console.warn(`Cannot load image ${fileId}: no owner tag`)
				return
			}
			const url = getFileUrl(
				ownerTag,
				fileId,
				EXPORT_IMAGE_VARIANT,
				token ? { token } : undefined
			)
			// Skip a fileId `getFileUrl` refuses, as an absent owner tag is skipped
			if (!url) {
				console.warn(`Cannot load image ${fileId}: invalid file id`)
				return
			}
			const dataUrl = await fetchAsDataUrl(url)
			cache.set(fileId, dataUrl)
		} catch (error) {
			console.error(`Failed to load image ${fileId}:`, error)
			// Don't add to cache, will be handled as missing
		}

		loaded++
		onProgress?.(loaded, total)
	})

	await Promise.all(promises)
	return cache
}

const cropKey = ({ fileId, crop }: ImageObject) => `${fileId}#${crop?.join()}`

/**
 * Add the visible part of every cropped image to the cache, so that the cropped-away part does not
 * get into the exported file. If it can't be cut out, the export clips the whole image instead.
 */
export async function cropCachedImages(
	images: ImageObject[],
	cache: Map<string, string>
): Promise<void> {
	if (typeof OffscreenCanvas === 'undefined') return
	// One by one: decoded images are large
	for (const object of images) {
		const source = object.crop && cache.get(object.fileId)
		if (!source || !object.crop || cache.has(cropKey(object))) continue
		try {
			const image = new Image()
			image.src = source
			await image.decode()
			const [x, y, w, h] = object.crop
			const sw = w * image.naturalWidth
			const sh = h * image.naturalHeight
			const width = Math.max(1, Math.round(sw))
			const height = Math.max(1, Math.round(sh))
			const canvas = new OffscreenCanvas(width, height)
			const ctx = canvas.getContext('2d')
			if (!ctx) return
			ctx.drawImage(
				image,
				x * image.naturalWidth,
				y * image.naturalHeight,
				sw,
				sh,
				0,
				0,
				width,
				height
			)
			// Any other type can have transparency
			const type = source.startsWith('data:image/jpeg') ? 'image/jpeg' : 'image/png'
			const blob = await canvas.convertToBlob({ type, quality: 0.92 })
			cache.set(cropKey(object), await blobToDataUrl(blob))
		} catch (err) {
			console.warn(`Cannot cut out the visible part of image ${object.fileId}:`, err)
		}
	}
}

/**
 * Create SVG image element with embedded data URL. A cropped one shows its part from
 * `cropCachedImages`, or else the whole image inside an `<svg>` that clips it.
 */
export function createImageSVGElement(
	object: ImageObject,
	imageCache: Map<string, string>,
	bounds?: { x: number; y: number; width: number; height: number }
): SVGElement | null {
	if (!object.fileId) return null

	const visiblePart = object.crop && imageCache.get(cropKey(object))
	const dataUrl = visiblePart ?? imageCache.get(object.fileId)
	if (!dataUrl) return null

	const x = bounds?.x ?? object.x
	const y = bounds?.y ?? object.y
	const width = bounds?.width ?? object.width
	const height = bounds?.height ?? object.height

	const image = fullImageBounds({ x, y, width, height }, visiblePart ? undefined : object.crop)

	const imageEl = document.createElementNS('http://www.w3.org/2000/svg', 'image')
	imageEl.setAttribute('x', String(image.x))
	imageEl.setAttribute('y', String(image.y))
	imageEl.setAttribute('width', String(image.width))
	imageEl.setAttribute('height', String(image.height))
	imageEl.setAttribute('href', dataUrl)
	imageEl.setAttribute('preserveAspectRatio', object.crop ? 'none' : 'xMidYMid slice')
	if (!object.crop || visiblePart) return imageEl

	const cropEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
	cropEl.setAttribute('x', String(x))
	cropEl.setAttribute('y', String(y))
	cropEl.setAttribute('width', String(width))
	cropEl.setAttribute('height', String(height))
	cropEl.setAttribute('viewBox', `${x} ${y} ${width} ${height}`)
	cropEl.setAttribute('preserveAspectRatio', 'none')
	cropEl.appendChild(imageEl)
	return cropEl
}

/**
 * Generate SVG image string with embedded data URL
 */
export function generateImageSVG(
	object: ImageObject,
	imageCache: Map<string, string>,
	bounds?: { x: number; y: number; width: number; height: number }
): string {
	if (!object.fileId) {
		return generatePlaceholderSVG(bounds ?? object)
	}

	const dataUrl = imageCache.get(object.fileId)
	if (!dataUrl) {
		return generatePlaceholderSVG(bounds ?? object)
	}

	const x = bounds?.x ?? object.x
	const y = bounds?.y ?? object.y
	const width = bounds?.width ?? object.width
	const height = bounds?.height ?? object.height

	const image = fullImageBounds({ x, y, width, height }, object.crop)

	const imageSvg = `<image
		x="${image.x}"
		y="${image.y}"
		width="${image.width}"
		height="${image.height}"
		href="${dataUrl}"
		preserveAspectRatio="${object.crop ? 'none' : 'xMidYMid slice'}"
	/>`
	if (!object.crop) return imageSvg
	return `<svg
		x="${x}"
		y="${y}"
		width="${width}"
		height="${height}"
		viewBox="${x} ${y} ${width} ${height}"
		preserveAspectRatio="none"
	>${imageSvg}</svg>`
}

/**
 * Generate placeholder SVG for missing images
 */
function generatePlaceholderSVG(bounds: {
	x: number
	y: number
	width: number
	height: number
}): string {
	return `<g>
		<rect
			x="${bounds.x}"
			y="${bounds.y}"
			width="${bounds.width}"
			height="${bounds.height}"
			fill="#f0f0f0"
			stroke="#ccc"
			stroke-width="1"
			stroke-dasharray="4 2"
		/>
		<text
			x="${bounds.x + bounds.width / 2}"
			y="${bounds.y + bounds.height / 2}"
			text-anchor="middle"
			dominant-baseline="middle"
			font-size="14"
			fill="#999"
		>Image not found</text>
	</g>`
}

// vim: ts=4
