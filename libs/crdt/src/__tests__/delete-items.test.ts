// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as Y from 'yjs'

import { deleteItems } from '../delete-items.js'

it('deletes every match, asking with the original indexes', () => {
	const array = new Y.Doc().getArray<string>('a')
	array.push(['a', 'b', 'a', 'a', 'c'])
	const asked: number[] = []
	deleteItems(array, (item, i) => {
		asked.push(i)
		return item === 'a'
	})
	expect(asked).toEqual([0, 1, 2, 3, 4])
	expect(array.toArray()).toEqual(['b', 'c'])
})

// vim: ts=4
