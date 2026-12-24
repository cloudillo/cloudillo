// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { applyStyle } from '../crdt/mutations'
import type { RankRange } from '../model/range'
import type { Border } from '../model/style'
import { type BorderMode, borderPatches } from '../ui/BorderMenu'
import { openSheet } from './helpers'

const line: Border = { style: 'thin', color: '#ff0000' }
const INF = Number.POSITIVE_INFINITY
const rect = (r0: number, c0: number, r1: number, c1: number): RankRange => ({ r0, c0, r1, c1 })

/** Each patch as its range and the sides it sets */
const sides = (range: RankRange, mode: BorderMode) =>
	borderPatches(range, mode, line).map(([r, p]) => {
		const borders = p.borders ?? {}
		for (const b of Object.values(borders)) expect(b).toEqual(line)
		return [[r.r0, r.c0, r.r1, r.c1], p.borders && Object.keys(borders).sort().join('')]
	})

const TOP = [[1, 1, 1, 3], 't']
const RIGHT = [[1, 3, 3, 3], 'r']
const BOTTOM = [[3, 1, 3, 3], 'b']
const LEFT = [[1, 1, 3, 1], 'l']
const MODES: [BorderMode, unknown[]][] = [
	['all', [[[1, 1, 3, 3], 'blrt']]],
	['none', [[[1, 1, 3, 3], null]]],
	['t', [TOP]],
	['r', [RIGHT]],
	['b', [BOTTOM]],
	['l', [LEFT]],
	['outer', [TOP, LEFT, BOTTOM, RIGHT]],
	[
		'inner',
		[
			[[1, 1, 2, 3], 'b'],
			[[1, 1, 3, 2], 'r']
		]
	]
]

it.each(MODES)('%s on 3×3 cells, selected in either direction', (mode, want) => {
	expect(sides(rect(1, 1, 3, 3), mode)).toEqual(want)
	expect(sides(rect(3, 3, 1, 1), mode)).toEqual(want)
})

it('inner has only the edges between the cells', () => {
	expect(sides(rect(1, 1, 1, 1), 'inner')).toEqual([])
	expect(sides(rect(1, 1, 1, 3), 'inner')).toEqual([[[1, 1, 1, 2], 'r']])
	expect(sides(rect(1, 1, 3, 1), 'inner')).toEqual([[[1, 1, 2, 1], 'b']])
})

it('whole columns have no bottom edge, whole rows no right one', () => {
	const cols = rect(0, 1, INF, 2)
	expect(sides(cols, 'b')).toEqual([])
	expect(sides(cols, 'r')).toEqual([[[0, 2, INF, 2], 'r']])
	expect(sides(cols, 'outer').map(([, s]) => s)).toEqual(['t', 'l', 'r'])
	const rows = rect(1, 0, 2, INF)
	expect(sides(rows, 'r')).toEqual([])
	expect(sides(rows, 'b')).toEqual([[[2, 0, 2, INF], 'b']])
	expect(sides(rows, 'outer').map(([, s]) => s)).toEqual(['t', 'l', 'b'])
})

it.each([
	['outer', ['lt', 't', '']],
	['inner', ['br', 'br', 'br']]
] as const)('%s, applied: the top left corner, the top edge and the centre', (mode, want) => {
	const { s, yDoc, sheet, ids } = openSheet()
	for (const [r, p] of borderPatches(rect(1, 1, 3, 3), mode, line)) applyStyle(yDoc, sheet, r, p)
	const at = (r: number, c: number) => {
		const { row, col } = ids(r, c)
		return Object.keys(s.display(sheet, row, col).style.borders ?? {})
			.sort()
			.join('')
	}
	expect([at(1, 1), at(1, 2), at(2, 2)]).toEqual(want)
	expect(at(3, 3)).toBe(mode === 'outer' ? 'br' : '')
	expect(at(4, 4)).toBe('')
})

// vim: ts=4
