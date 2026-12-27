// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The PDF gets only the visible part of a cropped image, or a clipped one if it can't be cut out. */

import type { ImageObject } from '../crdt'
import { createImageSVGElement, cropCachedImages } from '../export/image-embedder'

const FULL = 'data:image/jpeg;base64,RlVMTA=='
const IMAGE = {
	type: 'image',
	fileId: 'f1',
	x: 10,
	y: 20,
	width: 100,
	height: 50,
	crop: [0.25, 0, 0.5, 1]
} as unknown as ImageObject

const globals = globalThis as unknown as Record<string, unknown>
const { OffscreenCanvas: realCanvas, Image: realImage } = globals
let drawn: unknown[][]

beforeEach(() => {
	drawn = []
	globals.Image = class {
		src = ''
		naturalWidth = 400
		naturalHeight = 100
		async decode() {}
	}
	globals.OffscreenCanvas = class {
		getContext = () => ({
			drawImage: (_image: unknown, ...args: unknown[]) => drawn.push(args)
		})
		convertToBlob = async ({ type }: { type: string }) => new Blob(['PART'], { type })
	}
})

afterEach(() => {
	globals.OffscreenCanvas = realCanvas
	globals.Image = realImage
})

it('embeds only the visible part', async () => {
	const cache = new Map([['f1', FULL]])
	await cropCachedImages([IMAGE, IMAGE], cache)
	expect(drawn).toEqual([[100, 0, 200, 100, 0, 0, 200, 100]])

	const el = createImageSVGElement(IMAGE, cache)!
	expect(el.tagName).toBe('image')
	expect(el.getAttribute('href')).toBe('data:image/jpeg;base64,UEFSVA==')
	expect(['x', 'y', 'width', 'height'].map((name) => el.getAttribute(name))).toEqual([
		'10',
		'20',
		'100',
		'50'
	])
	expect(el.outerHTML).not.toContain(FULL)
})

it('leaves an uncropped image alone', async () => {
	const cache = new Map([['f1', FULL]])
	const image = { ...IMAGE, crop: undefined }
	await cropCachedImages([image], cache)
	expect(drawn).toEqual([])
	expect(createImageSVGElement(image, cache)?.getAttribute('href')).toBe(FULL)
})

it('clips the whole image if there is no canvas', async () => {
	globals.OffscreenCanvas = undefined
	const cache = new Map([['f1', FULL]])
	await cropCachedImages([IMAGE], cache)
	expect(createImageSVGElement(IMAGE, cache)?.tagName).toBe('svg')
})

// vim: ts=4
