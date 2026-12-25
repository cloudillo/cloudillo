// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Two people editing one board: what each peer's document looks like after they sync */

import * as Y from 'yjs'

import { getOrCreateDocument } from '../crdt/document.js'
import { type ObjectId, toObjectId } from '../crdt/ids.js'
import {
	bringToFront,
	duplicateObject,
	getAllObjects,
	getObject,
	translateObject
} from '../crdt/object-ops.js'
import type { PolygonObject } from '../crdt/runtime-types.js'
import type { StoredObject, YIdealloDocument } from '../crdt/stored-types.js'

interface Peer {
	yDoc: Y.Doc
	doc: YIdealloDocument
}

const [A, B, C, D] = ['A', 'B', 'C', 'D'].map(toObjectId)
const POLY = toObjectId('poly')
const TRIANGLE = [5, 0, 10, 10, 0, 10]

function makePeer(): Peer {
	const yDoc = new Y.Doc()
	return { yDoc, doc: getOrCreateDocument(yDoc) }
}

function sync(a: Peer, b: Peer) {
	Y.applyUpdate(b.yDoc, Y.encodeStateAsUpdate(a.yDoc))
	Y.applyUpdate(a.yDoc, Y.encodeStateAsUpdate(b.yDoc))
}

/** Two peers holding the same document, seeded by the first */
function pair(seed: (doc: YIdealloDocument) => void): [Peer, Peer] {
	const first = makePeer()
	seed(first.doc)
	const yDoc = new Y.Doc()
	const second = { yDoc, doc: getOrCreateDocument(yDoc, false) }
	sync(first, second)
	return [first, second]
}

function addBoxes(doc: YIdealloDocument, order: ObjectId[]) {
	for (const id of new Set(order)) {
		doc.o.set(id, { t: 'R', xy: [0, 0], wh: [10, 10] } as StoredObject)
	}
	doc.r.push(order)
}

function addPolygon(doc: YIdealloDocument) {
	doc.o.set(POLY, { t: 'P', xy: [0, 0] } as StoredObject)
	doc.r.push([POLY])
	const geo = new Y.Array<number>()
	geo.push(TRIANGLE)
	doc.geo.set(POLY, geo)
}

const movePolygon = ({ yDoc, doc }: Peer, dx: number, dy: number) =>
	translateObject(yDoc, doc, POLY, getObject(doc, POLY) as PolygonObject, dx, dy)

describe('z-order', () => {
	it('reads an id once after a concurrent reorder, and the next reorder heals it', () => {
		const [p, q] = pair((doc) => addBoxes(doc, [A, B, C]))
		bringToFront(p.yDoc, p.doc, A)
		bringToFront(q.yDoc, q.doc, A)
		sync(p, q)

		// Both inserts survive the merge
		expect(p.doc.r.toArray().filter((id) => id === A)).toHaveLength(2)
		for (const { doc } of [p, q]) {
			expect(
				getAllObjects(doc)
					.map((o) => o.id)
					.sort()
			).toEqual([A, B, C])
		}

		bringToFront(p.yDoc, p.doc, B)
		sync(p, q)
		expect(p.doc.r.toArray()).toEqual([C, A, B])
		expect(q.doc.r.toArray()).toEqual([C, A, B])
	})

	it('heals every repeated id before it takes the target index', () => {
		const { yDoc, doc } = makePeer()
		addBoxes(doc, [A, A, B, C, D])
		bringToFront(yDoc, doc, B)
		expect(doc.r.toArray()).toEqual([A, C, D, B])
	})
})

describe('polygon geometry', () => {
	it('keeps the vertex count when two peers move the same polygon', () => {
		const [p, q] = pair(addPolygon)
		movePolygon(p, 100, 0)
		movePolygon(q, 0, 100)
		sync(p, q)

		const points = p.doc.geo.get(POLY)?.toArray()
		expect(q.doc.geo.get(POLY)?.toArray()).toEqual(points)
		// One of the two moves wins whole
		expect([
			[105, 0, 110, 10, 100, 10],
			[5, 100, 10, 110, 0, 110]
		]).toContainEqual(points)
	})

	it('restores the points when a move is undone', () => {
		const { yDoc, doc } = makePeer()
		addPolygon(doc)
		const undo = new Y.UndoManager([doc.o, doc.geo], {
			trackedOrigins: new Set([yDoc.clientID])
		})
		movePolygon({ yDoc, doc }, 100, 50)
		expect(doc.geo.get(POLY)?.toArray()).toEqual([105, 50, 110, 60, 100, 60])
		undo.undo()
		expect(doc.geo.get(POLY)?.toArray()).toEqual(TRIANGLE)
	})
})

describe('duplicateObject', () => {
	it('keeps the text formatting', () => {
		const { yDoc, doc } = makePeer()
		addBoxes(doc, [A])
		const text = new Y.Text()
		doc.txt.set(A, text)
		text.insert(0, 'plain ')
		text.insert(6, 'bold', { bold: true })

		const id = duplicateObject(yDoc, doc, A) as ObjectId
		expect(doc.txt.get(id)?.toDelta()).toEqual([
			{ insert: 'plain ' },
			{ insert: 'bold', attributes: { bold: true } }
		])
	})
})

// vim: ts=4
