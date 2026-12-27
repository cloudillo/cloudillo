// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Aligning, distributing and transforming several objects, and which of them are left alone */

import * as Y from 'yjs'

import {
	alignObjects,
	distributeObjects,
	getOrCreateDocument,
	type LineObject,
	moveGroup,
	resolveObject,
	rotateEach,
	scaleGroup,
	selectionBox,
	toContainerId,
	toObjectId
} from '../crdt'
import type { StoredContainer, StoredObject } from '../crdt/stored-types'

const A = toObjectId('A')
const B = toObjectId('B')
const C = toObjectId('C')
const PROTO = toObjectId('P1')
const LAYER = toContainerId('L1')

const rect = (x: number, y: number, w: number, h: number, extra: object = {}) => ({
	t: 'R',
	xy: [x, y],
	wh: [w, h],
	...extra
})

function load(objects: Record<string, object>) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	// Set after opening, which detaches an instance whose template is missing, as here
	doc.c.set(LAYER, { t: 'L', xy: [0, 0], k: true } as StoredContainer)
	for (const [id, object] of Object.entries(objects)) {
		doc.o.set(id, object as unknown as StoredObject)
	}
	const xy = (id: string) => doc.o.get(id)?.xy
	return { yDoc, doc, xy }
}

const NONE = { skipped: { template: 0, locked: 0 } }

describe('alignObjects', () => {
	const objects = { A: rect(10, 20, 100, 50), B: rect(200, 100, 40, 30) }

	it.each([
		['left', [10, 20], [10, 100]],
		['center', [75, 20], [105, 100]],
		['right', [140, 20], [200, 100]],
		['top', [10, 20], [200, 20]],
		['middle', [10, 50], [200, 60]],
		['bottom', [10, 80], [200, 100]]
	] as const)('aligns to the %s of the selection box', (edge, a, b) => {
		const { yDoc, doc, xy } = load(objects)
		expect(alignObjects(yDoc, doc, [A, B], edge)).toEqual(NONE)
		expect(xy(A)).toEqual(a)
		expect(xy(B)).toEqual(b)
	})

	it('uses the box around a rotated object', () => {
		// 100 x 20 upright: drawn from x 140 to 160
		const { yDoc, doc, xy } = load({
			A: rect(0, 0, 10, 10),
			B: rect(100, 50, 100, 20, { r: 90 })
		})
		alignObjects(yDoc, doc, [A, B], 'left')
		expect(xy(B)?.[0]).toBeCloseTo(-40)
		expect(xy(B)?.[1]).toBeCloseTo(50)
	})
})

describe('distributeObjects', () => {
	it('makes the gaps equal and leaves the ends', () => {
		const { yDoc, doc, xy } = load({
			A: rect(0, 0, 10, 10),
			B: rect(15, 7, 20, 10),
			C: rect(90, 0, 10, 10)
		})
		expect(distributeObjects(yDoc, doc, [C, A, B], 'h')).toEqual(NONE)
		expect([xy(A), xy(B), xy(C)]).toEqual([
			[0, 0],
			[40, 7],
			[90, 0]
		])
	})

	it('distributes vertically', () => {
		const { yDoc, doc, xy } = load({
			A: rect(0, 0, 10, 10),
			B: rect(5, 12, 10, 20),
			C: rect(0, 90, 10, 10)
		})
		distributeObjects(yDoc, doc, [A, B, C], 'v')
		expect(xy(B)).toEqual([5, 40])
	})

	it('does nothing with two objects', () => {
		const { yDoc, doc, xy } = load({ A: rect(0, 0, 10, 10), B: rect(50, 0, 10, 10) })
		distributeObjects(yDoc, doc, [A, B], 'h')
		expect(xy(B)).toEqual([50, 0])
	})
})

describe('scaleGroup', () => {
	const scale = (objects: Record<string, object>, w: number, h: number) => {
		const loaded = load(objects)
		const ids = Object.keys(objects).map(toObjectId)
		const box = selectionBox(loaded.doc, ids)
		if (!box) throw new Error('no box')
		scaleGroup(loaded.yDoc, loaded.doc, ids, box, w, h)
		return { ...loaded, box: selectionBox(loaded.doc, ids) }
	}

	it('scales positions and sizes, and the points of a line once', () => {
		const pts = [
			[0, 0],
			[100, 50]
		]
		const { doc, xy, box } = scale(
			{ A: rect(10, 10, 50, 50), B: { t: 'L', xy: [110, 60], wh: [100, 50], pts } },
			400,
			50
		)
		expect(box).toEqual({ x: 10, y: 10, width: 400, height: 50 })
		expect(doc.o.get(A)?.wh).toEqual([100, 25])
		expect(xy(B)).toEqual([210, 35])
		expect(doc.o.get(B)?.wh).toEqual([200, 25])
		expect((resolveObject(doc, B) as LineObject).points).toEqual([
			[0, 0],
			[200, 25]
		])
	})

	it('stretches an object at a right angle along its other side', () => {
		const { doc, box } = scale({ A: rect(0, 0, 100, 20, { r: 90 }) }, 40, 100)
		expect(doc.o.get(A)?.wh?.[0]).toBeCloseTo(100)
		expect(doc.o.get(A)?.wh?.[1]).toBeCloseTo(40)
		expect(box?.x).toBeCloseTo(40)
		expect(box?.width).toBeCloseTo(40)
	})

	it('keeps an axis on which the box has no extent', () => {
		const pts = [
			[0, 0],
			[100, 0]
		]
		const { doc } = scale({ A: { t: 'L', xy: [0, 5], wh: [100, 0], pts } }, 50, 10)
		expect(doc.o.get(A)?.wh).toEqual([50, 0])
	})

	it('leaves a growing text box growing when only the width changes', () => {
		const text = { t: 'T', xy: [0, 0], wh: [100, 50], tf: 'G' }
		expect(scale({ A: text }, 200, 50).doc.o.get(A)).toHaveProperty('tf', 'G')
		expect(scale({ A: text }, 100, 80).doc.o.get(A)).not.toHaveProperty('tf', 'G')
	})
})

describe('moveGroup and rotateEach', () => {
	it('moves by the delta and rotates each object in place', () => {
		const { yDoc, doc, xy } = load({ A: rect(0, 0, 10, 10), B: rect(50, 5, 10, 10, { r: 30 }) })
		moveGroup(yDoc, doc, [A, B], 5, -5)
		rotateEach(yDoc, doc, [A, B], -90)
		expect([xy(A), xy(B)]).toEqual([
			[5, -5],
			[55, 0]
		])
		expect([doc.o.get(A)?.r, doc.o.get(B)?.r]).toEqual([270, 270])
	})
})

describe('skipped objects', () => {
	const instance = (extra: object = {}) => ({ t: 'R', proto: PROTO, ...extra })

	it('counts objects locked by themselves or by their layer', () => {
		const { yDoc, doc, xy } = load({
			A: rect(0, 0, 10, 10, { k: true }),
			B: rect(50, 0, 10, 10, { p: LAYER }),
			C: rect(100, 0, 10, 10)
		})
		const result = alignObjects(yDoc, doc, [A, B, C], 'left')
		expect(result.skipped).toEqual({ template: 0, locked: 2 })
		// The locked ones still count towards the box
		expect([xy(A), xy(B), xy(C)]).toEqual([
			[0, 0],
			[50, 0],
			[0, 0]
		])
	})

	it('counts template-locked objects, and those also locked only as locked', () => {
		const { yDoc, doc } = load({
			P1: rect(30, 30, 10, 10),
			A: instance(),
			B: instance({ k: true }),
			C: rect(0, 0, 10, 10)
		})
		const ids = [A, B, C]
		const skipped = { template: 1, locked: 1 }
		expect(moveGroup(yDoc, doc, ids, 5, 5).skipped).toEqual(skipped)
		expect(distributeObjects(yDoc, doc, ids, 'h').skipped).toEqual(skipped)
		expect(rotateEach(yDoc, doc, ids, 45).skipped).toEqual(skipped)
		const box = { x: 0, y: 0, width: 40, height: 40 }
		expect(scaleGroup(yDoc, doc, ids, box, 80, 80).skipped).toEqual(skipped)
		// Nothing was unlocked
		expect(doc.o.get(A)).toEqual(instance())
		expect(doc.o.get(B)).toEqual(instance({ k: true }))
	})

	it('scales an instance only if both its position and its size are its own', () => {
		const { yDoc, doc } = load({
			P1: rect(0, 0, 10, 10),
			A: instance({ xy: [0, 0] }),
			B: instance({ xy: [0, 0], wh: [10, 10] })
		})
		const box = { x: 0, y: 0, width: 10, height: 10 }
		const result = scaleGroup(yDoc, doc, [A, B], box, 20, 20)
		expect(result.skipped).toEqual({ template: 1, locked: 0 })
		expect(doc.o.get(B)?.wh).toEqual([20, 20])
	})
})

// vim: ts=4
