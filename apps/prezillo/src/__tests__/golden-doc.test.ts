// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Golden documents: frozen Yjs updates written by a past release must keep loading. Fixtures
 * are never edited; a new release adds its own beside them.
 */

import { checkDocSchema } from '@cloudillo/crdt'
import * as Y from 'yjs'

import {
	getObject,
	getOrCreateDocument,
	resolveObject,
	resolveShapeStyle,
	resolveTextStyle,
	toObjectId,
	updateObjectPosition
} from '../crdt'
import { PREZILLO_SCHEMA } from '../schema'
import { GOLDEN_1_0, GOLDEN_1_0_FUTURE_SCHEMA } from './golden-doc-1.0.fixture'
import { GOLDEN_1_0_MEDIA } from './golden-doc-1.0-media.fixture'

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

// vim: ts=4
