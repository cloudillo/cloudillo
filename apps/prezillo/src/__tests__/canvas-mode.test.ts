// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Cancel of a canvas mode: brings back what the mode writes, and nothing else. */

import * as Y from 'yjs'

import {
	compactBackgroundGradient,
	getOrCreateDocument,
	type StoredObject,
	toObjectId,
	updateObject,
	updateObjectPivot,
	updateObjectShapeStyle,
	type YPrezilloDocument
} from '../crdt'
import { captureMode, restoreCaptured } from '../utils/canvas-mode'

const ID = toObjectId('O1')

const GRADIENT = {
	type: 'linear' as const,
	angle: 45,
	stops: [
		{ color: '#ff0000', position: 0 },
		{ color: '#0000ff', position: 1 }
	]
}

const IMAGE = { t: 'I', xy: [10, 20], wh: [100, 50], fid: 'f1' }

function load(object: object) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	doc.o.set(ID, object as unknown as StoredObject)
	return { yDoc, doc }
}

const cases: [
	'pivot' | 'crop' | 'gradient',
	object,
	(yDoc: Y.Doc, doc: YPrezilloDocument) => void
][] = [
	[
		'pivot',
		{ t: 'R', xy: [10, 20], wh: [100, 50], r: 30 },
		(yDoc, doc) => updateObjectPivot(yDoc, doc, ID, 0, 0)
	],
	[
		'crop',
		IMAGE,
		(yDoc, doc) =>
			updateObject(yDoc, doc, ID, { crop: [0, 0, 0.5, 1], x: 5, y: 5, width: 50, height: 9 })
	],
	[
		'gradient',
		{ t: 'R', xy: [10, 20], wh: [100, 50], s: { f: '#00ff00', sw: 2 } },
		(yDoc, doc) =>
			updateObjectShapeStyle(yDoc, doc, ID, {
				f: '#ff0000',
				fg: compactBackgroundGradient(GRADIENT)
			})
	]
]

describe.each(cases)('cancelling %s', (kind, original, write) => {
	it('restores the object, without the keys it did not have', () => {
		const { yDoc, doc } = load(original)
		const captured = captureMode(kind, doc.o.get(ID)!)
		write(yDoc, doc)
		expect(doc.o.get(ID)).not.toEqual(original)
		expect(restoreCaptured(doc.o.get(ID)!, captured)).toStrictEqual(original)
	})

	it('keeps what a peer changed meanwhile', () => {
		const { yDoc, doc } = load(original)
		const captured = captureMode(kind, doc.o.get(ID)!)
		write(yDoc, doc)
		updateObject(yDoc, doc, ID, { name: 'Peer' })
		expect(restoreCaptured(doc.o.get(ID)!, captured)).toStrictEqual({ ...original, n: 'Peer' })
	})

	it('has nothing to do without a change', () => {
		const { doc } = load(original)
		const stored = doc.o.get(ID)!
		expect(restoreCaptured(stored, captureMode(kind, stored))).toBeUndefined()
	})
})

it('restores the file of a crop with it', () => {
	const own = { ...IMAGE, cp: [0, 0, 0.5, 1] }
	const { doc } = load(own)
	const captured = captureMode('crop', doc.o.get(ID)!)
	const { fid: _fid, cp: _cp, ...reset } = own
	expect(restoreCaptured(reset as unknown as StoredObject, captured)).toEqual(own)
})

// vim: ts=4
