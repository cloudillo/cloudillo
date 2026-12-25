// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as Y from 'yjs'

import { dropRepeats } from '../drop-repeats.js'

describe('dropRepeats', () => {
	it('keeps the first copy of each item', () => {
		const array = new Y.Doc().getArray<string>('a')
		array.push(['a', 'b', 'a', 'c', 'b', 'a'])
		dropRepeats(array)
		expect(array.toArray()).toEqual(['a', 'b', 'c'])
	})

	it('compares by key', () => {
		const array = new Y.Doc().getArray<[number, string]>('a')
		array.push([
			[0, 'x'],
			[1, 'x'],
			[0, 'y']
		])
		dropRepeats(array, (ref) => ref[1])
		expect(array.toArray()).toEqual([
			[0, 'x'],
			[0, 'y']
		])
	})
})

// vim: ts=4
