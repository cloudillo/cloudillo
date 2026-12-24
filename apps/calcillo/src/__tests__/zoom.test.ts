// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { clampZoom, MAX_ZOOM, MIN_ZOOM, nextZoom, ZOOM_STEPS, zoomScroll } from '../grid/zoom'

describe('zoom levels', () => {
	it('clamps to the range', () => {
		expect(clampZoom(0.01)).toBe(MIN_ZOOM)
		expect(clampZoom(9)).toBe(MAX_ZOOM)
		expect(clampZoom(1.37)).toBe(1.37)
	})

	it('steps through the levels and stops at the ends', () => {
		expect(nextZoom(1, 1)).toBe(1.1)
		expect(nextZoom(1, -1)).toBe(0.9)
		expect(nextZoom(1.37, 1)).toBe(1.5)
		expect(nextZoom(1.37, -1)).toBe(1.25)
		expect(nextZoom(MAX_ZOOM, 1)).toBe(MAX_ZOOM)
		expect(nextZoom(MIN_ZOOM, -1)).toBe(MIN_ZOOM)
		expect(ZOOM_STEPS[0]).toBe(MIN_ZOOM)
		expect(ZOOM_STEPS[ZOOM_STEPS.length - 1]).toBe(MAX_ZOOM)
	})
})

describe('zoomScroll', () => {
	const HEADER = 46
	const FROZEN = 100
	/** Logical sheet px under host CSS px `at` in the scrolled band */
	const sheetAt = (scroll: number, at: number, zoom: number) => (at + scroll) / zoom - HEADER

	it('keeps the sheet point under the anchor still', () => {
		for (const [from, to] of [
			[1, 2],
			[2, 0.9],
			[0.5, 4]
		]) {
			const next = zoomScroll(3000, 700, HEADER, FROZEN, from, to)
			expect(sheetAt(next, 700, to)).toBeCloseTo(sheetAt(3000, 700, from))
		}
	})

	it('keeps the logical scroll for an anchor in the header or a frozen pane', () => {
		expect(zoomScroll(300, 20, HEADER, FROZEN, 1, 2)).toBe(600)
		// the frozen pane ends at (46 + 100) × 2 = 292 CSS px
		expect(zoomScroll(300, 291, HEADER, FROZEN, 2, 1)).toBe(150)
		expect(zoomScroll(300, 292, HEADER, FROZEN, 2, 1)).toBe(4)
	})

	it('never scrolls before the start', () => {
		expect(zoomScroll(0, 400, HEADER, 0, 1, 0.5)).toBe(0)
	})
})

// vim: ts=4
