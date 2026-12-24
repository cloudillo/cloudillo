// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type Drag, dragOver, endDrag, resizeTo } from '../grid/drag'

const from = { r0: 2, c0: 1, r1: 3, c1: 2 }
const resize = { kind: 'resize', axis: 'col', rank: 4, from: 300, start: 80, size: 80 } as const
const fill = { kind: 'fill', from, to: from } as const
const move = { kind: 'move', from, grab: { r: 1, c: 0 }, to: { r: 2, c: 1 } } as const

describe('endDrag', () => {
	it('writes what changed', () => {
		expect(endDrag(resizeTo(resize, 320, 999), false)).toEqual({
			kind: 'resize',
			axis: 'col',
			rank: 4,
			size: 100
		})
		expect(endDrag(resizeTo({ ...resize, axis: 'row' }, 999, 290), false)).toMatchObject({
			axis: 'row',
			size: 70
		})
		expect(endDrag(dragOver(fill, 6, 1), false)).toEqual({
			kind: 'fill',
			from,
			to: { ...from, r1: 6 }
		})
		expect(endDrag(dragOver(move, 8, 5), false)).toEqual({
			kind: 'move',
			from,
			to: { r: 7, c: 5 }
		})
	})

	it('writes nothing when it ends where it began', () => {
		expect(endDrag(resizeTo(resizeTo(resize, 320, 0), 300, 0), false)).toBeNull()
		expect(endDrag(dragOver(dragOver(fill, 6, 1), 3, 2), false)).toBeNull()
		expect(endDrag(dragOver(dragOver(move, 8, 5), 3, 1), false)).toBeNull()
	})

	it('writes nothing when it is cancelled', () => {
		expect(endDrag(resizeTo(resize, 320, 0), true)).toBeNull()
		expect(endDrag(dragOver(fill, 6, 1), true)).toBeNull()
		expect(endDrag(dragOver(move, 8, 5), true)).toBeNull()
	})

	it('has nothing to write for a selection, a pointed reference or no drag', () => {
		const drags: (Drag | null)[] = [
			{ kind: 'cell' },
			{ kind: 'row' },
			{ kind: 'col' },
			{ kind: 'point', from: { r: 0, c: 0 } },
			null
		]
		for (const d of drags) expect(endDrag(d, false)).toBeNull()
	})
})

// vim: ts=4
