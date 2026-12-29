// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Golden documents: frozen Yjs updates written by a past release must keep loading. Fixtures
 * are never edited; a new release adds its own beside them.
 */

import { checkDocSchema } from '@cloudillo/crdt'
import * as Y from 'yjs'

import {
	createPositionDoc,
	createStepDoc,
	getCameraAt,
	getEntries,
	getObject,
	getOrCreateDocument,
	getSteps,
	resolveObject,
	resolveShapeStyle,
	resolveTextStyle,
	toObjectId,
	updateObjectPosition,
	updateStep
} from '../crdt'
import { PREZILLO_SCHEMA } from '../schema'
import { GOLDEN_1_0, GOLDEN_1_0_FUTURE_SCHEMA } from './golden-doc-1.0.fixture'
import { GOLDEN_1_0_MEDIA } from './golden-doc-1.0-media.fixture'
import { GOLDEN_1_0_STEPS } from './golden-doc-1.0-steps.fixture'

/** Load a base64-encoded Yjs update into a fresh doc */
function docFromBase64Update(b64: string): Y.Doc {
	const yDoc = new Y.Doc()
	Y.applyUpdate(
		yDoc,
		Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
	)
	return yDoc
}

/** Re-encode and load into a fresh doc: what a peer receives */
function cloneDoc(yDoc: Y.Doc): Y.Doc {
	const copy = new Y.Doc()
	Y.applyUpdate(copy, Y.encodeStateAsUpdate(yDoc))
	return copy
}

const KNOWN = toObjectId('known')
const FUTURE = toObjectId('future')

describe('prezillo golden document 1.0', () => {
	it('loads, with the unknown type as a placeholder', () => {
		const doc = getOrCreateDocument(docFromBase64Update(GOLDEN_1_0), false)
		expect(checkDocSchema(doc.m, PREZILLO_SCHEMA)).toBe('rw')
		expect(getObject(doc, KNOWN)?.type).toBe('rect')
		expect(getObject(doc, FUTURE)).toMatchObject({ type: 'unknown', storedType: 'Z' })
	})

	it('keeps unknown keys and types through an edit', () => {
		const yDoc = docFromBase64Update(GOLDEN_1_0)
		const doc = getOrCreateDocument(yDoc, false)
		updateObjectPosition(yDoc, doc, KNOWN, 10, 20)
		updateObjectPosition(yDoc, doc, FUTURE, 30, 40)

		const o = cloneDoc(yDoc).getMap('o')
		expect(o.get('known')).toEqual({ t: 'R', xy: [10, 20], wh: [30, 40], qq: 7 })
		expect(o.get('future')).toEqual({
			t: 'Z',
			xy: [30, 40],
			wh: [50, 60],
			zz: { future: true }
		})
	})

	it('opens a newer-schema document read-only and leaves it untouched', () => {
		const yDoc = docFromBase64Update(GOLDEN_1_0_FUTURE_SCHEMA)
		const before = Y.encodeStateVector(yDoc)
		const doc = getOrCreateDocument(yDoc, true, true)
		expect(checkDocSchema(doc.m, PREZILLO_SCHEMA)).toBe('ro')
		expect(doc.m.get('schema')).toBe(999)
		expect(Y.encodeStateVector(yDoc)).toEqual(before)
	})
})

describe('prezillo golden document 1.0, media and arrows', () => {
	const doc = getOrCreateDocument(docFromBase64Update(GOLDEN_1_0_MEDIA), false)
	const object = (id: string) => resolveObject(doc, toObjectId(id))
	const stored = (id: string) => doc.o.get(toObjectId(id))!
	const shape = (id: string) => resolveShapeStyle(doc, stored(id))

	it('shows the stored values', () => {
		expect(checkDocSchema(doc.m, PREZILLO_SCHEMA)).toBe('rw')
		expect(object('image')).toMatchObject({ crop: [0.1, 0.2, 0.5, 0.6], alt: 'A cat' })
		expect(shape('gradient')).toMatchObject({
			fillGradient: {
				type: 'linear',
				angle: 45,
				stops: [
					{ color: '#ff0000', position: 0 },
					{ color: '#0000ff', position: 1 }
				]
			},
			shadow: { offsetX: 4, offsetY: 4, blur: 8, color: '#000000' },
			strokeDasharray: '8 4'
		})
		for (const id of ['line', 'connector']) {
			expect(object(id)).toMatchObject({
				startArrow: { type: 'triangle' },
				endArrow: { type: 'circle' }
			})
		}
		expect(resolveTextStyle(doc, stored('text')).textDecoration).toBe('underline')
	})

	it('shows none where an instance stores that', () => {
		expect(object('uncropped')).toMatchObject({ fileId: 'f1', crop: undefined, alt: '' })
		expect(shape('plain').fill).toBe('#00ff00')
		expect(shape('plain').fillGradient).toBeUndefined()
		expect(shape('plain').shadow).toBeUndefined()
		expect(shape('plain').strokeDasharray).toBe('')
		for (const id of ['noArrows', 'noConnectorArrows']) {
			expect(object(id)).toMatchObject({ startArrow: undefined, endArrow: undefined })
		}
		const text = resolveTextStyle(doc, stored('plainText'))
		expect(text.textDecoration).toBe('none')
		expect(text.listBullet).toBeFalsy()
	})
})

describe('prezillo golden document 1.0, steps', () => {
	const A = toObjectId('a')
	const B = toObjectId('b')
	const load = () => {
		const yDoc = docFromBase64Update(GOLDEN_1_0_STEPS)
		return { yDoc, doc: getOrCreateDocument(yDoc, false) }
	}

	it('has the steps in order, with their start mode', () => {
		const { doc } = load()
		expect(checkDocSchema(doc.m, PREZILLO_SCHEMA)).toBe('rw')
		expect(getSteps(doc, 'v1').map(({ id, step }) => [id, step.auto, step.w])).toEqual([
			['s1', undefined, undefined],
			['s2', true, 500]
		])
	})

	it('reads the entries, without the one of an unknown kind', () => {
		const { doc } = load()
		expect(getEntries(doc, 's1')).toEqual({
			changes: new Map([
				[
					'b',
					{
						set: { xy: [200, 100], o: null, s: { f: '#ff0000' } },
						...{ p: [10, 20], at: 100, d: 900, cv: 'b' }
					}
				]
			]),
			effects: new Map([['a', [{ key: 's1/a/x1', effect: { e: 'fly', m: 'in', dir: 'l' } }]]])
		})
		const camera = { c: [250, 125], z: 2, r: 10, d: 1200 }
		expect(getEntries(doc, 's2')).toEqual({
			changes: new Map(),
			effects: new Map([
				['a', [{ key: 's2/a/x2', effect: { e: 'fade', m: 'out', at: 200 } }]],
				['b', [{ key: 's2/b/x3', effect: { e: 'zz', n: 2 } }]]
			]),
			camera
		})
		expect([0, 1, 2].map((n) => getCameraAt(doc, 'v1', n))).toEqual([
			undefined,
			undefined,
			camera
		])
	})

	it('shows the objects at each position', () => {
		const { doc } = load()
		expect(resolveObject(doc, A)).toMatchObject({ pinned: true, copiedFrom: ['x', 'y'] })
		const at = [0, 1, 2].map((n) => createPositionDoc(doc, 'v1', n))
		expect(at.map((position) => resolveObject(position, A)?.hidden)).toEqual([
			true,
			false,
			true
		])
		const before = { x: 10, y: 20, width: 30, height: 40, opacity: 0.5 }
		const after = { x: 200, y: 100, width: 30, height: 40, opacity: 1 }
		expect(at.map((position) => resolveObject(position, B))).toEqual(
			[before, after, after].map((pose) => expect.objectContaining(pose))
		)
		expect(
			at.map((position) => {
				const { fill, strokeWidth } = resolveShapeStyle(position, position.o.get(B)!)
				return [fill, strokeWidth]
			})
		).toEqual([
			['#ffffff', 3],
			['#ff0000', 3],
			['#ff0000', 3]
		])
	})

	it('keeps the unknown key and entry through edits at a step', () => {
		const { yDoc, doc } = load()
		updateObjectPosition(yDoc, createStepDoc(doc, 'v1', 's1'), B, 7, 8)
		updateStep(yDoc, doc, 's1', { auto: true })
		const copy = cloneDoc(yDoc)
		expect(copy.getMap('sp').get('s1')).toEqual({ v: 'v1', k: 1, auto: true, zz: 7 })
		expect(copy.getMap('se').get('s1/@sound')).toEqual({ f: 'f1', at: 50 })
		expect(copy.getMap('se').get('s1/b')).toEqual({
			set: { xy: [7, 8], o: null, s: { f: '#ff0000' } },
			...{ p: [10, 20], at: 100, d: 900, cv: 'b' }
		})
	})
})

// vim: ts=4
