// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as Y from 'yjs'

import { ensureWorkbook, getSheet, readMerges, readSheetOrder } from '../crdt/doc'
import { deleteRows, merge as mergeRange, unmerge } from '../crdt/mutations'
import { validMerges } from '../crdt/repair'
import { MergeIndex } from '../layout/merges'
import { RankMap } from '../model/axis'
import { type ColId, cellKey, type RowId } from '../model/ids'
import { intersectRanges, type RankRange } from '../model/range'
import type { MergeInfo } from '../model/records'

const rows = new RankMap(Array.from({ length: 10_000 }, (_, i) => `r${i}` as RowId))
const cols = new RankMap(Array.from({ length: 10 }, (_, i) => `c${i}` as ColId))
const merge = (r0: number, c0: number, r1: number, c1: number) => ({
	startRow: `r${r0}` as RowId,
	startCol: `c${c0}` as ColId,
	endRow: `r${r1}` as RowId,
	endCol: `c${c1}` as ColId
})

describe('MergeIndex', () => {
	const idx = new MergeIndex(
		[
			merge(60, 1, 70, 2), // crosses the 64-row block boundary
			merge(5, 5, 9000, 5), // tall: spans more than 64 blocks
			merge(200, 3, 201, 3),
			{ ...merge(300, 0, 301, 0), endRow: 'gone' as RowId }
		],
		rows,
		cols
	)

	test('finds merges across block boundaries', () => {
		expect(idx.mergeAt(63, 1)).toEqual({ r0: 60, c0: 1, r1: 70, c1: 2 })
		expect(idx.mergeAt(64, 2)).toEqual({ r0: 60, c0: 1, r1: 70, c1: 2 })
		expect(idx.mergeAt(71, 1)).toBeNull()
		expect(idx.mergeAt(65, 3)).toBeNull()
	})

	test('tall merges', () => {
		expect(idx.mergeAt(4500, 5)).toEqual({ r0: 5, c0: 5, r1: 9000, c1: 5 })
		expect(idx.mergeAt(9001, 5)).toBeNull()
	})

	test('isCovered skips the top-left cell', () => {
		expect(idx.isCovered(200, 3)).toBe(false)
		expect(idx.isCovered(201, 3)).toBe(true)
		expect(idx.isCovered(202, 3)).toBe(false)
	})

	test('drops merges with a vanished end id', () => {
		expect(idx.ranges).toHaveLength(3)
		expect(idx.mergeAt(300, 0)).toBeNull()
	})

	test('of overlapping merges the first top-left key wins, whatever the insertion order', () => {
		const cases = [
			// [winner, loser]; keys sort as strings: r10 before r2
			[merge(10, 1, 14, 2), merge(2, 0, 12, 1)],
			// a tall one against a normal one, both ways
			[merge(5, 0, 9000, 0), merge(60, 0, 61, 1)],
			[merge(40, 0, 41, 1), merge(5, 0, 9000, 0)]
		]
		for (const [winner, loser] of cases) {
			const [want] = new MergeIndex([winner], rows, cols).ranges
			expect(want).toBeDefined()
			expect(new MergeIndex([winner, loser], rows, cols).ranges).toEqual([want])
			expect(new MergeIndex([loser, winner], rows, cols).ranges).toEqual([want])
		}
	})
})

/** A sheet with nothing but these merges, keyed by their top-left cells */
function sheetOf(merges: MergeInfo[]) {
	const doc = new Y.Doc()
	ensureWorkbook(doc, 'en')
	const sheet = getSheet(doc, readSheetOrder(doc)[0])
	if (!sheet) throw new Error('no sheet')
	doc.transact(() => {
		for (const m of merges) sheet.merges.set(cellKey(m.startRow, m.startCol), m)
	})
	return sheet
}

describe('validMerges', () => {
	const wide = new RankMap(Array.from({ length: 40 }, (_, i) => `c${i}` as ColId))

	it('keeps what comparing every pair keeps, and so does MergeIndex', () => {
		let seed = 1
		const rnd = (n: number) => {
			seed = (seed * 48271) % 2147483647
			return seed % n
		}
		for (let round = 0; round < 20; round++) {
			const all = Array.from({ length: 150 }, (_, i) => {
				const r0 = rnd(300)
				const c0 = rnd(38)
				// a tall one now and then, and inverted and 1×1 ones
				const r1 = i % 40 ? r0 + rnd(12) - 1 : r0 + 5000
				return merge(Math.max(r0, 1), c0, Math.max(r1, 0), c0 + rnd(3))
			})
			const sheet = sheetOf(all)
			const want = new Map<string, RankRange>()
			for (const key of Array.from(sheet.merges.keys()).sort()) {
				const m = sheet.merges.get(key) as MergeInfo
				const r = {
					r0: rows.rankOf(m.startRow),
					c0: wide.rankOf(m.startCol),
					r1: rows.rankOf(m.endRow),
					c1: wide.rankOf(m.endCol)
				}
				if (r.r1 < r.r0 || (r.r0 === r.r1 && r.c0 === r.c1)) continue
				if (![...want.values()].some((k) => intersectRanges(k, r))) want.set(key, r)
			}
			const byKey = (m: Map<string, RankRange>) => [...m].sort(([a], [b]) => (a < b ? -1 : 1))
			expect(byKey(validMerges(sheet, rows, wide))).toEqual(byKey(want))
			const { ranges } = new MergeIndex(sheet.merges.values(), rows, wide)
			expect(ranges).toEqual([...want.values()])
		}
	})

	it('takes many merges in few rows', () => {
		const many = new RankMap(Array.from({ length: 10_000 }, (_, i) => `c${i}` as ColId))
		const all = Array.from({ length: 50_000 }, (_, i) => {
			const c = (i % 5000) * 2
			const r = Math.floor(i / 5000)
			return merge(r, c, r, c + 1)
		})
		expect(validMerges(sheetOf(all), rows, many).size).toBe(50_000)
	})

	it('drops tall merges past the limit, the same ones in any order', () => {
		const lots = new RankMap(Array.from({ length: 1100 }, (_, i) => `c${i}` as ColId))
		const all = Array.from({ length: 1100 }, (_, i) => merge(0, i, 9000, i))
		const kept = validMerges(sheetOf(all), rows, lots)
		expect(kept.size).toBe(1000)
		const reversed = validMerges(sheetOf([...all].reverse()), rows, lots)
		expect([...reversed.keys()].sort()).toEqual([...kept.keys()].sort())
	})
})

it('skips malformed stored merges', () => {
	const doc = new Y.Doc()
	ensureWorkbook(doc, 'en')
	const sid = readSheetOrder(doc)[0]
	const sheet = getSheet(doc, sid)
	if (!sheet) throw new Error('no sheet')
	mergeRange(doc, sid, { r0: 1, c0: 1, r1: 3, c1: 2 })
	const raw = sheet.merges as Y.Map<unknown>
	const good = readMerges(sheet)
	expect(good).toHaveLength(1)
	const bad = { null: null, text: 'x', number: 5, partial: { startRow: 'r' } }
	const addBad = () => {
		for (const [k, v] of Object.entries(bad)) raw.set(k, v)
	}
	addBad()
	expect(readMerges(sheet)).toEqual(good)
	// each of these reads every merge
	expect(() => mergeRange(doc, sid, { r0: 6, c0: 0, r1: 7, c1: 1 })).not.toThrow()
	expect(() => unmerge(doc, sid, { r0: 6, c0: 0, r1: 7, c1: 1 })).not.toThrow()
	expect(() => deleteRows(doc, sid, 1, 1)).not.toThrow()
	expect(readMerges(sheet)).toHaveLength(1)
	expect(raw.size).toBe(1) // the repair after a delete removes them
})

// vim: ts=4
