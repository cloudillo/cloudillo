// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * A text box that grows is as tall as its text on screen, while the document keeps the stored
 * height. jsdom has no layout, so every measured text is 200px high here.
 */

import { clearTextMeasurements } from '@cloudillo/canvas-text'
import * as Y from 'yjs'

import { collectClipboard, pasteClipboard } from '../clipboard'
import {
	detachInstance,
	getAbsoluteBounds,
	getAbsoluteBoundsStored,
	getOrCreateDocument,
	getTemplatePrototypeObjects,
	resizeObject,
	resolveObject,
	type StoredObject,
	toObjectId,
	toTemplateId,
	toViewId,
	updateObject
} from '../crdt'

const VIEW = toViewId('V1')
const TPL = toTemplateId('TPL1')
const BOX = toObjectId('T1')
const PROTO = toObjectId('P1')
const INST = toObjectId('I1')

// A plain assignment: the `jest` global is not injected under ESM
HTMLElement.prototype.getBoundingClientRect = () => ({ height: 200 }) as DOMRect

beforeEach(() => clearTextMeasurements())

function slide({ box = {}, proto = {}, inst = {} }: Record<string, object> = {}) {
	const yDoc = new Y.Doc()
	yDoc.getMap('v').set(VIEW, { name: 'A', width: 1920, height: 1080, tpl: TPL })
	yDoc.getArray<string>('vo').push([VIEW])
	yDoc.getMap('tpl').set(TPL, { n: 'Template', w: 1920, h: 1080 })
	yDoc.getMap('tpo').set(TPL, Y.Array.from([PROTO]))
	const doc = getOrCreateDocument(yDoc, true)
	const text = { t: 'T', xy: [10, 20], wh: [300, 60] }
	doc.o.set(BOX, { ...text, vi: VIEW, ...box } as unknown as StoredObject)
	doc.o.set(PROTO, { ...text, ...proto } as unknown as StoredObject)
	doc.o.set(INST, { t: 'T', vi: VIEW, proto: PROTO, ...inst } as unknown as StoredObject)
	doc.rt.set(BOX, new Y.Text('Hello'))
	doc.rt.set(PROTO, new Y.Text('Template'))
	doc.r.push([BOX, INST].map((id) => [0, id]))
	const height = (id = BOX) => resolveObject(doc, id)?.height
	return { yDoc, doc, height }
}

describe('text fit', () => {
	it('grows only with the code for it; an unknown one stays stored', () => {
		expect(slide().height()).toBe(60)
		expect(slide({ box: { tf: 'F' } }).height()).toBe(60)
		expect(slide({ box: { tf: 'G' } }).height()).toBe(200)
		expect(slide({ box: { tf: 'G', wh: [300, 500] } }).height()).toBe(500)

		const { yDoc, doc, height } = slide({ box: { tf: 'S' } })
		expect(height()).toBe(60)
		expect(resolveObject(doc, BOX)).toHaveProperty('textFit', 'fixed')
		updateObject(yDoc, doc, BOX, { x: 50 })
		expect(doc.o.get(BOX)).toMatchObject({ xy: [50, 20], tf: 'S' })
	})

	it('is inherited from the prototype, and an instance can override it', () => {
		expect(slide({ proto: { tf: 'G' } }).height(INST)).toBe(200)
		expect(slide({ inst: { tf: 'G' } }).height(INST)).toBe(200)

		const { yDoc, doc, height } = slide({ proto: { tf: 'G' } })
		expect(getTemplatePrototypeObjects(doc, TPL)[0].height).toBe(200)
		updateObject(yDoc, doc, INST, { textFit: 'fixed' })
		expect(doc.o.get(INST)).toHaveProperty('tf', 'F')
		expect(height(INST)).toBe(60)
	})

	it('gives bounds as shown, and stored bounds on request', () => {
		const { doc, height } = slide({ box: { tf: 'G' }, proto: { tf: 'G' } })
		for (const id of [BOX, INST]) {
			expect(getAbsoluteBounds(doc, id)?.height).toBe(height(id))
			expect(getAbsoluteBoundsStored(doc, doc.o.get(id)!)?.height).toBe(60)
		}
	})
})

describe('writes keep the stored height', () => {
	it('of a box that is updated, or detached from its template', () => {
		const { yDoc, doc, height } = slide({ box: { tf: 'G' }, proto: { tf: 'G' } })
		resizeObject(yDoc, doc, BOX, { x: 0, width: 400 })
		expect(doc.o.get(BOX)).toMatchObject({ wh: [400, 60], tf: 'G' })
		detachInstance(yDoc, doc, INST)
		expect(doc.o.get(INST)).toMatchObject({ wh: [300, 60], tf: 'G' })
		expect(height(INST)).toBe(200)
	})

	it('of a copied box, whose bounds are as shown', () => {
		const { yDoc, doc, height } = slide({ box: { tf: 'G' } })
		const payload = collectClipboard(doc, [BOX])!
		expect(payload.bounds.height).toBe(200)
		const [id] = pasteClipboard(yDoc, doc, payload, 0, 0, VIEW)
		expect(doc.o.get(id)).toMatchObject({ wh: [300, 60], tf: 'G' })
		expect(height(id)).toBe(200)
	})
})

describe('a height set by hand', () => {
	it('makes a growing box fixed', () => {
		const { yDoc, doc, height } = slide({ box: { tf: 'G' }, proto: { tf: 'G' } })
		resizeObject(yDoc, doc, BOX, { height: 80 })
		expect(doc.o.get(BOX)?.wh).toEqual([300, 80])
		expect(doc.o.get(BOX)).not.toHaveProperty('tf')
		expect(height()).toBe(80)
		resizeObject(yDoc, doc, INST, { height: 80 })
		expect(doc.o.get(INST)).toMatchObject({ wh: [300, 80], tf: 'F' })
	})

	it('writes no mode to other objects', () => {
		const { yDoc, doc } = slide({ box: { t: 'R' } })
		resizeObject(yDoc, doc, BOX, { height: 80 })
		expect(doc.o.get(BOX)).toEqual({ t: 'R', vi: VIEW, xy: [10, 20], wh: [300, 80] })
	})
})

// vim: ts=4
