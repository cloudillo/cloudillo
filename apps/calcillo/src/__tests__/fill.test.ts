// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getSheet } from '../crdt/doc'
import { merge, setHyperlink } from '../crdt/mutations'
import { applyFill, type FillSeed, fillDownEnd, fillTarget, planFill } from '../grid/fill'
import type { Selection } from '../grid/selection'
import type { CellInput } from '../model/cell'
import { cellKey } from '../model/ids'
import type { RankRange } from '../model/range'
import { openSheet } from './helpers'

const src: RankRange = { r0: 0, c0: 0, r1: 1, c1: 0 }

describe('fillTarget', () => {
	it('extends along the dominant axis only', () => {
		expect(fillTarget(src, 5, 1)).toEqual({ r0: 0, c0: 0, r1: 5, c1: 0 })
		expect(fillTarget(src, 0, 4)).toEqual({ r0: 0, c0: 0, r1: 1, c1: 4 })
		expect(fillTarget(src, 1, 0)).toBe(src)
	})
})

describe('planFill', () => {
	const grid =
		(cells: Record<string, CellInput>) =>
		(r: number, c: number): FillSeed => ({
			input: cells[`${r}:${c}`]
		})

	it('continues a linear series from 2+ numeric seeds', () => {
		const p = planFill(src, { ...src, r1: 4 }, grid({ '0:0': { v: 1 }, '1:0': { v: 3 } }))
		expect(p?.at).toEqual({ r: 2, c: 0 })
		expect(p?.cells.map((l) => l[0]?.input)).toEqual([{ v: 5 }, { v: 7 }, { v: 9 }])
	})

	it('keeps the precision of the step, not of the seeds', () => {
		const run = (...seeds: number[]) => {
			const from = { r0: 0, c0: 0, r1: seeds.length - 1, c1: 0 }
			const cells = Object.fromEntries(seeds.map((v, r) => [`${r}:0`, { v }]))
			const p = planFill(from, { ...from, r1: from.r1 + 4 }, grid(cells))
			return p?.cells.map(([o]) => (o.input as { v: number }).v)
		}
		expect(run(1, 3, 4)).toEqual([5.5, 7, 8.5, 10])
		expect(run(0.2, 0.3)).toEqual([0.4, 0.5, 0.6, 0.7])
		expect(run(0.3, 0.2)).toEqual([0.1, 0, -0.1, -0.2])
		expect(run(1e-9, 2e-9)?.[0]).toBe(3e-9)
		expect(run(1e20, 2e20)?.[0]).toBe(3e20)
	})

	it('keeps the date type of a date series', () => {
		const p = planFill(
			src,
			{ ...src, r1: 2 },
			grid({ '0:0': { v: 45000, t: 'd' }, '1:0': { v: 45001, t: 'd' } })
		)
		expect(p?.cells.map((l) => l[0]?.input)).toEqual([{ v: 45002, t: 'd' }])
	})

	it('runs the series backwards when filling up', () => {
		const s = { r0: 2, c0: 0, r1: 3, c1: 0 }
		const p = planFill(s, { ...s, r0: 0 }, grid({ '2:0': { v: 0.2 }, '3:0': { v: 0.3 } }))
		expect(p?.cells.map((l) => l[0]?.input)).toEqual([{ v: 0 }, { v: 0.1 }])
	})

	it('repeats text and single seeds, formulas carry their offset', () => {
		const p = planFill(src, { ...src, r1: 4 }, grid({ '0:0': { v: 'a' }, '1:0': { f: '=x' } }))
		expect(p?.cells.map((l) => l[0])).toEqual([
			{ input: { v: 'a' }, style: null, link: null, dr: 2, dc: 0 },
			{ input: { f: '=x' }, style: null, link: null, dr: 2, dc: 0 },
			{ input: { v: 'a' }, style: null, link: null, dr: 4, dc: 0 }
		])
		const one = planFill(cellR(0, 0), { r0: 0, c0: 0, r1: 0, c1: 2 }, grid({ '0:0': { v: 4 } }))
		expect(one?.cells[0]?.map((o) => o.input)).toEqual([{ v: 4 }, { v: 4 }])
	})
})

function cellR(r: number, c: number): RankRange {
	return { r0: r, c0: c, r1: r, c1: c }
}

describe('fillDownEnd', () => {
	it('follows the adjacent data column, left first', () => {
		const filled = new Set(['0:0', '1:0', '2:0', '3:0', '0:2', '1:2'])
		const isEmpty = (r: number, c: number) => !filled.has(`${r}:${c}`)
		expect(fillDownEnd(cellR(0, 1), isEmpty, 100)).toBe(3)
		expect(fillDownEnd(cellR(0, 3), isEmpty, 100)).toBe(1)
		expect(fillDownEnd(cellR(0, 5), isEmpty, 100)).toBeNull()
		expect(fillDownEnd(cellR(0, 3), () => false, 10)).toBe(9)
	})
})

describe('applyFill', () => {
	it('repeats the links of the seeds, and replaces those and the merges of the target', () => {
		const { yDoc, s, sheet, ids, put, show } = openSheet()
		const sh = getSheet(yDoc, sheet)
		const link = (r: number, c: number) => {
			const { row, col } = ids(r, c)
			return sh?.hyperlinks.get(cellKey(row, col))
		}
		const setLink = (r: number, c: number, url: string) => {
			const { row, col } = ids(r, c)
			setHyperlink(yDoc, sheet, row, col, { url })
		}
		put(0, 0, 'plain')
		put(0, 1, 'linked')
		setLink(0, 1, 'https://a.example/')
		setLink(1, 0, 'https://old.example/')
		merge(yDoc, sheet, { r0: 2, c0: 0, r1: 2, c1: 1 })
		expect(sh?.merges.size).toBe(1)
		const from = { r0: 0, c0: 0, r1: 0, c1: 1 }
		const sel: Selection = {
			sheet,
			active: { r: 0, c: 0 },
			ranges: [from],
			anchor: { r: 0, c: 0 }
		}
		applyFill(s, sheet, sel, from, { ...from, r1: 2 })
		expect(sh?.merges.size).toBe(0)
		expect([show(2, 0), show(2, 1)]).toEqual(['plain', 'linked'])
		expect([link(1, 0), link(2, 0)]).toEqual([undefined, undefined])
		expect([link(1, 1), link(2, 1)]).toEqual(Array(2).fill({ url: 'https://a.example/' }))
	})
})

// vim: ts=4
