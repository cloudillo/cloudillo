// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** What dragging the image, an edge or a corner in crop mode changes. */

import { initResizeState, type ResizeHandle, rotatePoint } from 'react-svg-canvas'

import { panCrop, resizeCrop } from '../components/handles/CropHandles'
import type { Crop } from '../components/ImageRenderer'

const BOX = { x: 100, y: 100, width: 200, height: 100 }
/** The whole image is 400 x 200: 100 to the left and right of the box, 50 above and below */
const CROP: Crop = [0.25, 0.25, 0.5, 0.5]
const CENTER = { x: 0.5, y: 0.5 }

function resize(handle: ResizeHandle, x: number, y: number, keepAspect = false, rotation = 0) {
	const state = initResizeState({ x: 0, y: 0 }, handle, BOX, CENTER, rotation)
	const { crop, bounds } = resizeCrop(state, CROP, { x, y }, keepAspect)
	if (!bounds) throw new Error('an edge changes the bounds')
	return { crop, bounds }
}

function expectCrop(actual: Crop, expected: Crop) {
	for (const [i, value] of expected.entries()) expect(actual[i]).toBeCloseTo(value)
}

describe('panCrop', () => {
	it('moves the crop against the drag', () => {
		expectCrop(panCrop(CROP, BOX, { x: 40, y: -20 }), [0.15, 0.35, 0.5, 0.5])
	})

	it('stops at both ends of the image', () => {
		expectCrop(panCrop(CROP, BOX, { x: 999, y: 999 }), [0, 0, 0.5, 0.5])
		expectCrop(panCrop(CROP, BOX, { x: -999, y: -999 }), [0.5, 0.5, 0.5, 0.5])
	})
})

describe('resizeCrop', () => {
	it('changes only the width with the right edge, and keeps the scale of the image', () => {
		const { crop, bounds } = resize('e', 50, 30)
		expect(bounds).toEqual({ ...BOX, width: 250 })
		expectCrop(crop, [0.25, 0.25, 0.625, 0.5])
		expect(crop[2] / bounds.width).toBeCloseTo(CROP[2] / BOX.width)
	})

	it('stops at the edges of the image', () => {
		const right = resize('e', 999, 0)
		expect(right.crop[0] + right.crop[2]).toBeCloseTo(1)
		expect(right.bounds.width).toBeCloseTo(300)

		const corner = resize('nw', -999, -999)
		expectCrop(corner.crop, [0, 0, 0.75, 0.75])
		expect(corner.bounds.x).toBeCloseTo(0)
		expect(corner.bounds.y).toBeCloseTo(50)
	})

	it('keeps the aspect of the box with Shift, also at the edge of the image', () => {
		for (const distance of [20, 999]) {
			const { crop, bounds } = resize('se', distance, 0, true)
			expect(bounds.width).toBeGreaterThan(BOX.width)
			expect(bounds.width / bounds.height).toBeCloseTo(2)
			expect(crop[0] + crop[2]).toBeLessThanOrEqual(1 + 1e-9)
			expect(crop[1] + crop[3]).toBeLessThanOrEqual(1 + 1e-9)
		}
	})

	it('keeps the opposite edge in place on screen when rotated', () => {
		const leftEdge = ({ x, y, width, height }: typeof BOX) =>
			rotatePoint({ x, y: y + height / 2 }, { x: x + width / 2, y: y + height / 2 }, 90)
		// Turned by 90°, the right edge is at the bottom
		const { bounds } = resize('e', 0, 50, false, 90)
		expect(bounds.width).toBeCloseTo(250)
		expect(leftEdge(bounds).x).toBeCloseTo(leftEdge(BOX).x)
		expect(leftEdge(bounds).y).toBeCloseTo(leftEdge(BOX).y)
	})
})

// vim: ts=4
