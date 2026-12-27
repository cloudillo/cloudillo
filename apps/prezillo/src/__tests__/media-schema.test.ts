// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * An object's own gradient fill, and the crop and alt text of an image: conversion, resolution on
 * template instances, clearing and detaching.
 */

import JSZip from 'jszip'
import PptxGenJS from 'pptxgenjs'
import * as Y from 'yjs'

import { sliceCrop } from '../components/handles/CropHandles'
import { fullImageBounds } from '../components/ImageRenderer'
import {
	compactObject,
	detachInstance,
	expandObject,
	getOrCreateDocument,
	getTemplate,
	type ImageObject,
	resolveObject,
	resolveShapeStyle,
	toObjectId,
	toTemplateId,
	updateObject
} from '../crdt'
import type { StoredObject, StoredTemplate } from '../crdt/stored-types'
import { addObjectToSlide } from '../export/pptx-shape-mapper'
import { srcRectToCrop } from '../import/types'

const PROTO = toObjectId('P1')
const INST = toObjectId('I1')

/** A template object and its instance, which stores only `own` */
function load(proto: object, own: object = {}) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	const base = { xy: [0, 0], wh: [100, 50], ...proto } as unknown as StoredObject
	// Set after opening, which detaches an instance whose template is missing, as here
	doc.o.set(PROTO, base)
	doc.o.set(INST, { t: base.t, proto: PROTO, ...own } as unknown as StoredObject)
	return {
		yDoc,
		doc,
		image: () => resolveObject(doc, INST) as ImageObject,
		style: () => resolveShapeStyle(doc, doc.o.get(INST)!)
	}
}

const roundTrip = (stored: object) =>
	compactObject(expandObject('o1', stored as unknown as StoredObject))

const PLAIN_IMAGE = { t: 'I', xy: [0, 0], wh: [100, 50], fid: 'f1' }
const IMAGE = { ...PLAIN_IMAGE, cp: [0.1, 0.2, 0.5, 0.6], alt: 'A cat' }
const FG = {
	gt: 'l',
	ga: 45,
	gs: [
		['#ff0000', 0],
		['#0000ff', 1]
	]
}
const GRADIENT = {
	type: 'linear',
	angle: 45,
	stops: [
		{ color: '#ff0000', position: 0 },
		{ color: '#0000ff', position: 1 }
	]
}
const RECT = { t: 'R', xy: [0, 0], wh: [100, 50], s: { f: '#ff0000', fg: FG } }

describe('crop geometry', () => {
	it('starts from what an uncropped image shows', () => {
		expect(sliceCrop({ width: 400, height: 200 }, { width: 100, height: 100 })).toEqual([
			0.25, 0, 0.5, 1
		])
	})

	it('places the whole image so that its crop fills the box', () => {
		const box = { x: 10, y: 20, width: 100, height: 100 }
		expect(fullImageBounds(box, [0.25, 0, 0.5, 1])).toEqual({
			x: -40,
			y: 20,
			width: 200,
			height: 100
		})
	})
})

describe('round trip', () => {
	it('keeps crop, alt text and own gradient', () => {
		expect(roundTrip(IMAGE)).toEqual(IMAGE)
		expect(roundTrip(RECT)).toEqual(RECT)
	})

	it('adds nothing to an object stored without them', () => {
		const image = roundTrip(PLAIN_IMAGE)
		expect(image).toEqual(PLAIN_IMAGE)
		expect(image).not.toHaveProperty('cp')
		expect(image).not.toHaveProperty('alt')
		const rect = roundTrip({ ...RECT, s: { f: '#00ff00' } })
		expect(rect.s).toStrictEqual({ f: '#00ff00' })
	})
})

describe('own gradient', () => {
	it('wins over the fill, with its first stop as the color', () => {
		const { style } = load({ t: 'R', s: { f: '#00ff00' } }, { s: { f: '#ff0000', fg: FG } })
		expect(style()).toMatchObject({ fill: '#ff0000', fillGradient: GRADIENT })
	})

	it('gives way to a fill set by an older client, which keeps the gradient', () => {
		const s = { f: '#00ff00', fg: FG }
		const { doc, style } = load({ ...RECT, s }, { s })
		expect(style().fill).toBe('#00ff00')
		expect(style().fillGradient).toBeUndefined()
		expect(expandObject('o1', doc.o.get(PROTO)!).style).toEqual({ fill: '#00ff00' })
	})

	it('is inherited, until the instance has its own plain fill', () => {
		expect(load(RECT).style().fillGradient).toEqual(GRADIENT)
		const { style } = load(RECT, { s: { f: '#00ff00' } })
		expect(style().fill).toBe('#00ff00')
		expect(style().fillGradient).toBeUndefined()
	})

	it('does not come back when an instance with a plain fill is detached', () => {
		const { yDoc, doc, style } = load(RECT, { s: { f: '#00ff00' } })
		detachInstance(yDoc, doc, INST)
		expect(doc.o.get(INST)?.s).toEqual({ f: '#00ff00' })
		expect(style().fillGradient).toBeUndefined()
		// The template keeps its own
		expect(doc.o.get(PROTO)?.s).toEqual(RECT.s)
	})

	it('stays when an instance without its own fill is detached', () => {
		const { yDoc, doc, style } = load(RECT, { s: { sw: 3 } })
		detachInstance(yDoc, doc, INST)
		expect(style()).toMatchObject({ strokeWidth: 3, fillGradient: GRADIENT })
	})

	it('is replaced by a new plain fill', () => {
		const { yDoc, doc } = load(RECT)
		updateObject(yDoc, doc, PROTO, { style: { fill: '#00ff00' } })
		expect(doc.o.get(PROTO)?.s).toEqual({ f: '#00ff00' })
	})
})

describe('image instance', () => {
	it('inherits file, crop and alt text', () => {
		expect(load(IMAGE).image()).toMatchObject({
			fileId: 'f1',
			crop: IMAGE.cp,
			alt: 'A cat'
		})
	})

	it('shows its own file, crop and alt text', () => {
		const own = { fid: 'f2', cp: [0, 0, 0.5, 0.5], alt: 'A dog' }
		expect(load(IMAGE, own).image()).toMatchObject({
			fileId: 'f2',
			crop: own.cp,
			alt: 'A dog'
		})
	})

	it('is uncropped with a null crop', () => {
		expect(load(IMAGE, { cp: null }).image().crop).toBeUndefined()
	})
})

describe('malformed values', () => {
	const LINE = { t: 'L', xy: [0, 0], wh: [100, 50], sa: ['T'] }
	const plain = (stored: object) => expandObject('o1', stored as unknown as StoredObject)

	it.each([[['X']], [['constructor']]])('reads the arrow %j as none', (sa) => {
		expect(plain({ ...LINE, sa })).toHaveProperty('startArrow', undefined)
		const { doc } = load(LINE, { sa })
		expect(resolveObject(doc, INST)).toHaveProperty('startArrow', undefined)
	})

	it.each([[1], [['a', 0, 1, 1]], [[0, 0, 0, 1]], [[0, 0, 1, -1]]])(
		'reads the crop %j as none',
		(cp) => {
			expect(plain({ ...PLAIN_IMAGE, cp })).toHaveProperty('crop', undefined)
			expect(load(IMAGE, { cp }).image().crop).toBeUndefined()
		}
	)

	it('reads an alt text that is no text as none', () => {
		expect(plain({ ...PLAIN_IMAGE, alt: 5 })).toHaveProperty('alt', undefined)
		expect(load(IMAGE, { alt: 5 }).image().alt).toBeUndefined()
	})

	it('skips the damaged stops of a gradient', () => {
		const s = { f: '#f00', fg: { gt: 'l', gs: [['#f00', 0], null] } }
		const stops = [{ color: '#f00', position: 0 }]
		expect(plain({ ...RECT, s }).style?.fillGradient?.stops).toEqual(stops)
		expect(load(RECT, { s }).style().fillGradient?.stops).toEqual(stops)
	})

	it.each([5, 'red', { 0: ['#f00', 0] }])('reads a gradient with the stops %j as none', (gs) => {
		const s = { f: '#f00', fg: { gt: 'l', gs } }
		expect(plain({ ...RECT, s })).toHaveProperty('style', { fill: '#f00' })
		expect(load(RECT, { s }).style().fillGradient).toBeUndefined()
	})

	it('skips them in the background of a template too', () => {
		const { doc } = load(RECT)
		const id = toTemplateId('T1')
		const bg = { gt: 'l', gs: [null, ['#f00', 0]] }
		doc.tpl.set(id, { n: 'T', w: 100, h: 50, bg } as unknown as StoredTemplate)
		expect(getTemplate(doc, id)?.backgroundGradient?.stops).toEqual([
			{ color: '#f00', position: 0 }
		])
	})

	it('reads a null shadow as none', () => {
		const s = { sh: null }
		expect(load({ ...RECT, s: { sh: [4, 4, 0, '#000000'] } }, { s }).style().shadow).toBe(
			undefined
		)
		expect(plain({ ...RECT, s })).toHaveProperty('style', {})
	})
})

describe('clearing', () => {
	it('stores an explicit none on an instance', () => {
		const { yDoc, doc, image } = load(IMAGE)
		updateObject(yDoc, doc, INST, { crop: undefined, alt: '' })
		expect(doc.o.get(INST)).toMatchObject({ cp: null, alt: '' })
		expect(image().crop).toBeUndefined()
		expect(image().alt).toBe('')
	})

	it('deletes the keys on a plain object', () => {
		const { yDoc, doc } = load(IMAGE)
		updateObject(yDoc, doc, PROTO, { crop: undefined, alt: '' })
		expect(doc.o.get(PROTO)).toEqual(PLAIN_IMAGE)
	})
})

describe('PPTX', () => {
	it('reads the crop of a picture from its insets', () => {
		expect(srcRectToCrop({ '@_l': '10000', '@_t': '20000', '@_r': '40000' })).toEqual([
			0.1, 0.2, 0.5, 0.8
		])
		expect(srcRectToCrop({ '@_l': '-5000', '@_b': '50000' })).toEqual([0, 0, 1, 0.5])
	})

	it('reads no crop when nothing or everything is cropped away', () => {
		expect(srcRectToCrop(undefined)).toBeUndefined()
		expect(srcRectToCrop({ '@_l': '0', '@_r': '-1' })).toBeUndefined()
		expect(srcRectToCrop({ '@_l': '60000', '@_r': '40000' })).toBeUndefined()
	})

	/** The slide XML of an exported object, an image by default */
	async function slideXml(own: object, proto: object = PLAIN_IMAGE): Promise<string> {
		const { doc } = load(proto, own)
		const pptx = new PptxGenJS()
		addObjectToSlide(pptx.addSlide(), resolveObject(doc, INST)!, {
			doc,
			imageCache: new Map([['f1', 'data:image/png;base64,AAAA']]),
			qrCache: new Map()
		})
		const zip = await JSZip.loadAsync(
			(await pptx.write({ outputType: 'arraybuffer' })) as ArrayBuffer
		)
		return zip.file('ppt/slides/slide1.xml')!.async('string')
	}

	it('writes crop and alt text, also when the whole image is over 100 inches', async () => {
		const xml = await slideXml({ wh: [1920, 960], cp: [0.3, 0.2, 0.1, 0.5], alt: 'A cat' })
		expect(xml).toContain('<a:srcRect l="30000" r="60000" t="20000" b="30000"/>')
		expect(xml).toContain('<a:ext cx="18288000" cy="9144000"/>')
		expect(xml).toContain('descr="A cat"')
	})

	it('writes no control characters in an alt text', async () => {
		expect(await slideXml({ alt: 'A\u000bcat' })).toContain('descr="A cat"')
	})

	it.each([
		['right and down', [0, 0], [100, 50], ''],
		['left', [100, 0], [0, 0], ' flipH="1"'],
		['up', [0, 50], [100, 0], ' flipV="1"'],
		['left and up', [100, 50], [0, 0], ' flipH="1" flipV="1"']
	])('keeps the arrow at the end of a line going %s', async (_name, from, to, flip) => {
		const line = { t: 'L', xy: [0, 0], wh: [100, 50], pts: [from, to], ea: ['T'] }
		const xml = await slideXml({}, line)
		expect(xml).toContain(`<a:xfrm${flip}>`)
		expect(xml).toContain('<a:tailEnd type="triangle"/>')
		expect(xml).not.toContain('a:headEnd')
	})

	it('writes no crop for an uncropped image', async () => {
		expect(await slideXml({})).not.toContain('a:srcRect')
	})

	it('writes the shadow of an image', async () => {
		expect(await slideXml({})).not.toContain('outerShdw')
		expect(await slideXml({ s: { sh: [4, 4, 8, '#000000'] } })).toContain('<a:outerShdw')
	})
})
