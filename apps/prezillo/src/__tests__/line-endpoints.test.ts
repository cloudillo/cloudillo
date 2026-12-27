// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Geometry of the line endpoint handles: the end that is not dragged stays where it shows. */

import {
	lineBetween,
	rotatedLineEnds,
	snapToAngle
} from '../components/handles/LineEndpointHandles'
import type { LineObject } from '../crdt'

const box = { x: 100, y: 50, width: 200, height: 80 }

function line(fields: Partial<LineObject>) {
	return {
		type: 'line',
		rotation: 0,
		pivotX: 0.5,
		pivotY: 0.5,
		points: [
			[0, 80],
			[200, 0]
		],
		...fields
	} as LineObject
}

it('turns the ends around the pivot', () => {
	const [from, to] = rotatedLineEnds(line({ rotation: 90, pivotX: 0, pivotY: 0 }), box)
	expect(from.x).toBeCloseTo(20)
	expect(from.y).toBeCloseTo(50)
	expect(to.x).toBeCloseTo(100)
	expect(to.y).toBeCloseTo(250)
})

it.each([0, 1] as const)('keeps the other end of a rotated line when end %i moves', (index) => {
	const ends = rotatedLineEnds(line({ rotation: 37, pivotX: 0.2 }), box)
	const fixed = ends[1 - index]
	const moved = { x: ends[index].x - 260, y: ends[index].y + 90 }
	const { points, ...newBox } = lineBetween(index === 0 ? [moved, fixed] : [fixed, moved])

	const shown = rotatedLineEnds(line({ points, pivotX: 0.2 }), newBox)
	expect(shown[1 - index].x).toBeCloseTo(fixed.x)
	expect(shown[1 - index].y).toBeCloseTo(fixed.y)
	expect(shown[index].x).toBeCloseTo(moved.x)
	expect(shown[index].y).toBeCloseTo(moved.y)
})

it('snaps to 15 degrees and keeps the length', () => {
	const origin = { x: 10, y: 20 }
	const level = snapToAngle(origin, { x: 110, y: 25 })
	expect(level.x).toBeCloseTo(10 + Math.hypot(100, 5))
	expect(level.y).toBeCloseTo(20)

	const steep = snapToAngle(origin, { x: 10 - 50, y: 20 - 48 })
	expect(Math.atan2(steep.y - 20, steep.x - 10)).toBeCloseTo((-135 * Math.PI) / 180)
})

// vim: ts=4
