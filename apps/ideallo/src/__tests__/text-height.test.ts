// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Stickies and labels are as tall as their text, and that height never reaches the document. jsdom
 * has no layout, so the measured block is given one: 10px per character, 20px per row.
 */

import {
	type BaseTextStyle,
	clearTextMeasurements,
	measureRichTextHeight
} from '@cloudillo/canvas-text'
import * as Y from 'yjs'

import {
	getAllObjects,
	getObject,
	getOrCreateDocument,
	toObjectId,
	updateObject
} from '../crdt/index.js'
import type { StoredObject } from '../crdt/stored-types.js'
import { fitTextResize } from '../utils/text-resize.js'

const NOTE = toObjectId('note')
const RECT = toObjectId('rect')

// A plain assignment: the `jest` global is not injected under ESM
let layout = true
let measured = 0
HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
	measured++
	const padding = 2 * (parseFloat(this.style.padding) || 0)
	const inner = parseFloat(this.style.width) - padding
	let height = padding
	for (const line of Array.from(this.children)) {
		height += 20 * Math.ceil(((line.textContent?.length ?? 0) * 10) / inner)
	}
	return { height: layout ? height : 0 } as DOMRect
}

beforeEach(() => {
	layout = true
	measured = 0
	clearTextMeasurements()
})

/** A note 100 wide (68 inside its padding, so 6 characters a row) and 60 high */
function board(text: string, stored: object = {}) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc)
	doc.o.set(NOTE, { t: 'S', xy: [10, 20], wh: [100, 60], ...stored } as StoredObject)
	doc.o.set(RECT, { t: 'R', xy: [0, 0], wh: [100, 60] } as StoredObject)
	doc.r.push([NOTE, RECT])
	doc.txt.set(NOTE, new Y.Text(text))
	doc.txt.set(RECT, new Y.Text(text))
	return { yDoc, doc }
}
const wh = (doc: ReturnType<typeof board>['doc']) => (doc.o.get(NOTE) as { wh: number[] }).wh
const LONG = 'x'.repeat(48)

describe('measureRichTextHeight', () => {
	const style = { fontSize: 16, lineHeight: 1.2 } as BaseTextStyle
	const delta = [{ insert: 'some text' }]

	it('measures the same text once, until the measurements are cleared', () => {
		expect(measureRichTextHeight(delta, 50, style)).toBe(40)
		expect(measureRichTextHeight(delta, 50, style)).toBe(40)
		expect(measured).toBe(1)
		clearTextMeasurements()
		measureRichTextHeight(delta, 50, style)
		expect(measured).toBe(2)
	})

	it('forgets earlier texts when large ones fill the cache', () => {
		const large = (char: string) => [{ insert: char.repeat(5_000_000) }]
		const b = large('b')
		measureRichTextHeight(delta, 50, style)
		measureRichTextHeight(large('a'), 50, style)
		measureRichTextHeight(b, 50, style)
		expect(measured).toBe(3)
		measureRichTextHeight(b, 50, style)
		expect(measured).toBe(3)
		measureRichTextHeight(delta, 50, style)
		expect(measured).toBe(4)
	})

	it('returns 0 without a layout and does not remember it', () => {
		layout = false
		expect(measureRichTextHeight(delta, 50, style)).toBe(0)
		layout = true
		expect(measureRichTextHeight(delta, 50, style)).toBe(40)
	})

	it.each([0, -5, Number.NaN, Number.POSITIVE_INFINITY])('returns 0 for width %s', (width) => {
		expect(measureRichTextHeight(delta, width, style)).toBe(0)
		expect(measured).toBe(0)
	})
})

describe('effective height', () => {
	it('is what the text needs, with the stored height as the minimum', () => {
		// 8 rows and twice the 16px padding
		expect(getObject(board(LONG).doc, NOTE)).toHaveProperty('height', 192)
		expect(getObject(board('x').doc, NOTE)).toHaveProperty('height', 60)
	})

	it('holds for every object read, but not for a shape', () => {
		const { doc } = board(LONG)
		expect(getAllObjects(doc).map((o) => 'height' in o && o.height)).toEqual([192, 60])
	})

	it('replaces a stored height that is not a number', () => {
		const { doc } = board(LONG, { wh: [100, Number.NaN] })
		expect(getObject(doc, NOTE)).toHaveProperty('height', 192)
	})

	it('is not stored by an unrelated update', () => {
		const { yDoc, doc } = board(LONG)
		updateObject(yDoc, doc, NOTE, {
			x: 50,
			style: { ...getObject(doc, NOTE)!.style, opacity: 1 }
		})
		expect(doc.o.get(NOTE)?.xy).toEqual([50, 20])
		expect(wh(doc)).toEqual([100, 60])
	})
})

describe('fitTextResize', () => {
	const from = { x: 10, y: 20, width: 100, height: 192 }
	const resize = (text: string, handle: 'e' | 's' | 'n', to: object, stored?: object) => {
		const { doc } = board(text, stored)
		return fitTextResize(doc, getObject(doc, NOTE), handle, from, { ...from, ...to })
	}

	it('rewraps on a new width and does not store a height', () => {
		// 168 inside the padding: 16 characters a row, 3 rows
		expect(resize(LONG, 'e', { width: 200 })).toEqual({
			shown: { x: 10, y: 20, width: 200, height: 92 },
			patch: { x: 10, y: 20, width: 200 }
		})
	})

	it('never shows less than the stored minimum on a new width', () => {
		expect(resize(LONG, 'e', { width: 200 }, { wh: [100, 150] })?.shown.height).toBe(150)
	})

	it('stores a dragged height, but shows the whole text', () => {
		expect(resize(LONG, 's', { height: 300 })).toEqual({
			shown: { x: 10, y: 20, width: 100, height: 300 },
			patch: { x: 10, y: 20, width: 100, height: 300 }
		})
		expect(resize(LONG, 's', { height: 50 })).toEqual({
			shown: { x: 10, y: 20, width: 100, height: 192 },
			patch: { x: 10, y: 20, width: 100, height: 50 }
		})
	})

	it('keeps the bottom edge under a top handle dragged below the text height', () => {
		expect(resize(LONG, 'n', { y: 162, height: 50 })).toEqual({
			shown: { x: 10, y: 20, width: 100, height: 192 },
			patch: { x: 10, y: 20, width: 100, height: 50 }
		})
	})

	it('leaves other types alone', () => {
		const { doc } = board(LONG)
		expect(fitTextResize(doc, getObject(doc, RECT), 'e', from, from)).toBeNull()
	})
})

// vim: ts=4
