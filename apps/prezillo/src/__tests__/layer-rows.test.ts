// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The layer panel and the canvas agree on the order when concurrent moves listed an id twice. */

import * as Y from 'yjs'

import { getLayerRows, getObjectsInViewInZOrder, getOrCreateDocument, toViewId } from '../crdt'
import type { ChildRef, StoredContainer, StoredObject } from '../crdt/stored-types'

function setup() {
	const doc = getOrCreateDocument(new Y.Doc(), false)
	doc.v.set('V', { name: 'Slide', width: 1920, height: 1080 } as never)
	doc.vo.push(['V'])
	for (const id of ['a', 'b', 'c']) {
		doc.o.set(id, { t: 'R', vi: 'V', xy: [0, 0], wh: [10, 10] } as unknown as StoredObject)
	}
	doc.c.set('L', { t: 'L', n: 'Layer', xy: [0, 0] } as StoredContainer)
	doc.ch.set(
		'L',
		Y.Array.from<ChildRef>([
			[0, 'b'],
			[0, 'a'],
			[0, 'b']
		])
	)
	doc.r.push([
		[0, 'a'],
		[1, 'L'],
		[0, 'c'],
		[0, 'b']
	])
	return doc
}

it('counts only the first copy of an id, in one list or in two', () => {
	const doc = setup()
	expect([...getLayerRows(doc)]).toEqual([
		[
			'',
			[
				[0, 'c'],
				[1, 'L'],
				[0, 'a']
			]
		],
		['L', [[0, 'b']]]
	])
	const canvas = getObjectsInViewInZOrder(doc, toViewId('V')).map((obj) => obj.id)
	expect(canvas).toEqual(['a', 'b', 'c'])
})

it('leaves the objects of a hidden layer off the canvas but in the panel', () => {
	const doc = setup()
	doc.c.set('L', { t: 'L', n: 'Layer', xy: [0, 0], v: false } as StoredContainer)
	doc.r.delete(3, 1)
	expect(getLayerRows(doc).get('L')).toEqual([[0, 'b']])
	const canvas = getObjectsInViewInZOrder(doc, toViewId('V')).map((obj) => obj.id)
	expect(canvas).toEqual(['a', 'c'])
})

// vim: ts=4
