// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { CodecCtx } from '../engine/codec'
import { hitTest } from '../grid/hit-test'
import { applyNav, isTypedKey, keyAction, tabRelease } from '../grid/keyboard'
import { onBorder } from '../grid/move'
import { rebaseRefs, syncEdit } from '../grid/ref-pointing'
import {
	addRange,
	cycle,
	extendTo,
	focusOf,
	initialSelection,
	makeCurrent,
	move,
	moveTo,
	type Nav,
	page,
	reanchor,
	restoreSelection,
	type Selection,
	selectAll,
	selectCol,
	selectionIds,
	selectRow
} from '../grid/selection'
import { computeView, HEADER_H, HEADER_W } from '../grid/viewport'
import { AxisLayout } from '../layout/geometry'
import { MergeIndex } from '../layout/merges'
import { RankMap } from '../model/axis'
import type { ColId, RowId, SheetId } from '../model/ids'
import type { RankRange } from '../model/range'

const S = 's1' as SheetId

// 10×10; row 3 hidden; merge B6:C7 (r5-6, c1-2); filled cells: column A rows 0-2 and 6
function nav(): Nav {
	const merge: RankRange = { r0: 5, c0: 1, r1: 6, c1: 2 }
	const filled = new Set(['0,0', '1,0', '2,0', '6,0'])
	return {
		rows: 10,
		cols: 10,
		rowHidden: (r) => r === 3,
		colHidden: () => false,
		mergeAt: (r, c) => (r >= 5 && r <= 6 && c >= 1 && c <= 2 ? merge : null),
		isEmpty: (r, c) => !filled.has(`${r},${c}`)
	}
}

describe('selection transitions', () => {
	const n = nav()
	const sel0 = initialSelection(S)

	it('moves, clamps and skips hidden rows', () => {
		expect(move(sel0, n, -1, 0).active).toEqual({ r: 0, c: 0 })
		const s = move(moveTo(sel0, n, 2, 0), n, 1, 0)
		expect(s.active).toEqual({ r: 4, c: 0 })
		expect(s.ranges).toEqual([{ r0: 4, c0: 0, r1: 4, c1: 0 }])
	})

	it('lands on a merge as a whole and leaves by its far edge', () => {
		const s = moveTo(sel0, n, 6, 2)
		expect(s.active).toEqual({ r: 5, c: 1 })
		expect(s.ranges).toEqual([{ r0: 5, c0: 1, r1: 6, c1: 2 }])
		expect(move(s, n, 0, 1).active).toEqual({ r: 5, c: 3 })
		expect(move(s, n, 1, 0).active).toEqual({ r: 7, c: 1 })
	})

	it('extends from the anchor and grows over merges', () => {
		const s = move(move(moveTo(sel0, n, 4, 0), n, 1, 1, true), n, 0, 0, true)
		expect(s.active).toEqual({ r: 4, c: 0 })
		expect(s.ranges).toEqual([{ r0: 4, c0: 0, r1: 6, c1: 2 }])
		const back = extendTo(s, n, 4, 0)
		expect(back.ranges).toEqual([{ r0: 4, c0: 0, r1: 4, c1: 0 }])
		expect(focusOf(extendTo(moveTo(sel0, n, 2, 2), n, 0, 0))).toEqual({ r: 0, c: 0 })
	})

	it('Ctrl+arrow jumps to data edges', () => {
		expect(move(sel0, n, 1, 0, false, true).active).toEqual({ r: 2, c: 0 })
		expect(move(moveTo(sel0, n, 2, 0), n, 1, 0, false, true).active).toEqual({ r: 6, c: 0 })
		expect(move(moveTo(sel0, n, 6, 0), n, 1, 0, false, true).active).toEqual({ r: 9, c: 0 })
		expect(move(sel0, n, 0, 1, false, true).active).toEqual({ r: 0, c: 9 })
	})

	it('pages, adds ranges, selects rows/cols', () => {
		expect(page(sel0, n, 1, 4).active).toEqual({ r: 4, c: 0 })
		const a = addRange(sel0, n, 8, 8)
		expect(a.ranges).toHaveLength(2)
		expect(a.active).toEqual({ r: 8, c: 8 })
		expect(selectRow(sel0, n, 2).ranges).toEqual([{ r0: 2, c0: 0, r1: 2, c1: 9 }])
		const cols = selectCol(selectCol(sel0, n, 1), n, 3, 'extend')
		expect(cols.ranges).toEqual([{ r0: 0, c0: 1, r1: 9, c1: 3 }])
		expect(move(selectRow(sel0, n, 1), n, 1, 0, true).ranges).toEqual([
			{ r0: 1, c0: 0, r1: 2, c1: 9 }
		])
	})

	it('a selected line is active at its first cell that shows', () => {
		const merged = (m: RankRange): Nav => ({
			...n,
			mergeAt: (r, c) => (r >= m.r0 && r <= m.r1 && c >= m.c0 && c <= m.c1 ? m : null)
		})
		// A1:B1
		const col = selectCol(sel0, merged({ r0: 0, c0: 0, r1: 0, c1: 1 }), 1)
		expect(col.active).toEqual({ r: 1, c: 1 })
		expect(col.ranges).toEqual([{ r0: 0, c0: 1, r1: 9, c1: 1 }])
		expect(move(col, n, 0, 1, true).ranges).toEqual([{ r0: 0, c0: 1, r1: 9, c1: 2 }])
		// A1:A2
		const row = selectRow(sel0, merged({ r0: 0, c0: 0, r1: 1, c1: 0 }), 1)
		expect(row.active).toEqual({ r: 1, c: 1 })
		expect(row.anchor).toEqual({ r: 1, c: 0 })
		// a merge starting in the line is not covered; hidden cells are skipped
		expect(selectCol(sel0, merged({ r0: 0, c0: 0, r1: 0, c1: 1 }), 0).active.r).toBe(0)
		expect(selectCol(sel0, { ...n, rowHidden: (r) => r < 2 }, 4).active.r).toBe(2)
		// A:B is one merge: nothing of column B shows
		const all = merged({ r0: 0, c0: 0, r1: 9, c1: 1 })
		expect(selectCol(sel0, all, 1).active).toEqual({ r: 0, c: 0 })
	})

	it('makes another range the current one', () => {
		const [a, b, c] = [2, 6, 8].map((r) => ({ r0: r, c0: 0, r1: r, c1: 9 }))
		const at = { r: 8, c: 3 }
		const sel: Selection = { sheet: S, active: at, anchor: at, ranges: [a, b, c] }
		expect(makeCurrent(sel, 2)).toBe(sel)
		expect(makeCurrent(sel, 0)).toEqual({
			sheet: S,
			active: { r: 2, c: 0 },
			anchor: { r: 2, c: 0 },
			ranges: [b, c, a]
		})
	})
	it('Tab/Enter wrap inside a multi-cell range', () => {
		const s = extendTo(sel0, n, 1, 1) // A1:B2
		const tabs = [1, 2, 3, 4].map((i) => {
			let x = s
			for (let k = 0; k < i; k++) x = cycle(x, n, 0, 1)
			return x.active
		})
		expect(tabs).toEqual([
			{ r: 0, c: 1 },
			{ r: 1, c: 0 },
			{ r: 1, c: 1 },
			{ r: 0, c: 0 }
		])
		expect(cycle(s, n, 1, 0).active).toEqual({ r: 1, c: 0 })
		expect(cycle(s, n, 0, 1).ranges).toEqual(s.ranges)
		expect(cycle(sel0, n, 0, 1).active).toEqual({ r: 0, c: 1 })
	})
})

describe('keyboard', () => {
	const key = (k: string, mods: Partial<KeyboardEvent> = {}) =>
		keyAction({
			key: k,
			shiftKey: false,
			ctrlKey: false,
			metaKey: false,
			altKey: false,
			...mods
		})

	it('maps keys to actions', () => {
		expect(key('ArrowDown', { shiftKey: true })).toEqual({
			type: 'move',
			dr: 1,
			dc: 0,
			extend: true,
			jump: false
		})
		expect(key('z', { metaKey: true })).toEqual({ type: 'undo' })
		expect(key('Z', { ctrlKey: true, shiftKey: true })).toEqual({ type: 'redo' })
		expect(key('y', { ctrlKey: true })).toEqual({ type: 'redo' })
		expect(key('Delete')).toEqual({ type: 'clear' })
		expect(key('Tab', { shiftKey: true })).toEqual({ type: 'cycle', dr: 0, dc: -1 })
		expect(key('x')).toBeNull()
	})

	it('AltGr and Option type a character; shortcuts and menu keys do not', () => {
		const typed = (k: string, mods: string[] = [], mac = false) =>
			isTypedKey(
				{
					key: k,
					ctrlKey: mods.includes('ctrl'),
					altKey: mods.includes('alt'),
					metaKey: mods.includes('meta'),
					getModifierState: () => mods.includes('AltGraph')
				},
				mac
			)
		expect([typed('a'), typed('@', ['ctrl', 'alt']), typed('@', ['AltGraph'])]).toEqual([
			true,
			true,
			true
		])
		expect(typed('@', ['ctrl', 'AltGraph'])).toBe(true)
		expect(typed('@', ['alt'], true)).toBe(true)
		expect([typed('c', ['ctrl']), typed('f', ['alt']), typed('a', ['meta'])]).toEqual([
			false,
			false,
			false
		])
		expect([typed('c', ['ctrl'], true), typed('F2')]).toEqual([false, false])
	})

	it('applies navigation actions', () => {
		const a = key('Home', { ctrlKey: true })
		if (!a) throw new Error('no action')
		expect(
			applyNav(moveTo(initialSelection(S), nav(), 5, 5), a, nav(), 10, 9, 9).active
		).toEqual({ r: 0, c: 0 })
	})
})

describe('hitTest', () => {
	// 4 rows × 3 cols of default size (21 × 100), first row and col frozen, scrolled by one col
	const rows = new RankMap(['r0', 'r1', 'r2', 'r3'] as RowId[])
	const cols = new RankMap(['c0', 'c1', 'c2'] as ColId[])
	const geom = {
		rows: new AxisLayout(rows, new Map(), new Set(), 21),
		cols: new AxisLayout(cols, new Map(), new Set(), 100),
		merges: new MergeIndex([], rows, cols)
	}
	const view = computeView(geom, 1, 1, 100, 0, 600, 200)

	it('finds zones and ranks, frozen aware', () => {
		expect(hitTest(view, 5, 5).zone).toBe('corner')
		expect(hitTest(view, HEADER_W + 50, 5)).toEqual({ zone: 'col-header', r: -1, c: 0 })
		expect(hitTest(view, HEADER_W + 99, 5)).toEqual({ zone: 'col-resize', r: -1, c: 0 })
		// right of the frozen column: scrolled by 100 px, so c2
		expect(hitTest(view, HEADER_W + 150, 5)).toEqual({ zone: 'col-header', r: -1, c: 2 })
		expect(hitTest(view, 5, HEADER_H + 10)).toEqual({ zone: 'row-header', r: 0, c: -1 })
		expect(hitTest(view, HEADER_W + 150, HEADER_H + 30)).toEqual({ zone: 'cell', r: 1, c: 2 })
		const cur = { r0: 1, c0: 2, r1: 1, c1: 2 }
		expect(hitTest(view, HEADER_W + 199, HEADER_H + 41, cur).zone).toBe('fill-handle')
	})

	it('keeps grab tolerances constant on screen when zoomed', () => {
		const colZone = (x: number, zoom: number) =>
			hitTest(view, HEADER_W + x, 5, undefined, { scale: 1 / zoom }).zone
		// the 3 screen px of tolerance are 12 logical px at 25 %, 0.75 at 400 %
		expect(colZone(89, 0.25)).toBe('col-resize')
		expect(colZone(89, 1)).toBe('col-header')
		expect(colZone(98, 1)).toBe('col-resize')
		expect(colZone(98, 4)).toBe('col-header')
	})

	it('leaves the middle of a small row selectable at 25 %', () => {
		const opts = { scale: 4 }
		expect(hitTest(view, 5, HEADER_H + 10, undefined, opts).zone).toBe('row-header')
		expect(hitTest(view, 5, HEADER_H + 19, undefined, opts).zone).toBe('row-resize')
		const cell = { r0: 1, c0: 2, r1: 1, c1: 2 }
		expect(onBorder(view, HEADER_W + 150, HEADER_H + 31, cell, 4)).toBe(false)
		expect(onBorder(view, HEADER_W + 150, HEADER_H + 26, cell, 4)).toBe(true)
		expect(onBorder(view, HEADER_W + 150, HEADER_H + 26, cell)).toBe(false)
	})
})

describe('tabRelease', () => {
	const run = (...keys: string[]) => {
		const release = tabRelease()
		return keys.map((key) => release({ key }))
	}

	it('lets only the Tab right after Escape out', () => {
		expect(run('Tab')).toEqual([false])
		expect(run('Escape', 'Tab', 'Tab')).toEqual([false, true, false])
		expect(run('Escape', 'Shift', 'Tab')).toEqual([false, false, true])
		expect(run('Escape', 'ArrowDown', 'Tab')).toEqual([false, false, false])
	})
})

describe('reanchor', () => {
	const tail = { rows: 5, cols: 3 }
	const ids = (s: string) => new RankMap(s.split(''))
	const cols = ids('ABCD')
	const n: Nav = { ...nav(), rows: 6 + tail.rows, cols: 4 + tail.cols, mergeAt: () => null }
	const sel0 = initialSelection(S)
	const span = (r0: number, r1: number): Selection => extendTo(moveTo(sel0, n, r0, 1), n, r1, 2)
	/** Rows `abcdef` become `to` */
	const rows = (sel: Selection, to: string) =>
		reanchor(sel, { rows: ids('abcdef'), cols }, { rows: ids(to), cols }, tail)

	it('follows an insert and a delete above', () => {
		expect(rows(span(2, 3), 'xyabcdef')).toEqual({
			...sel0,
			active: { r: 4, c: 1 },
			anchor: { r: 4, c: 1 },
			ranges: [{ r0: 4, c0: 1, r1: 5, c1: 2 }]
		})
		expect(rows(span(2, 3), 'bcdef').ranges).toEqual([{ r0: 1, c0: 1, r1: 2, c1: 2 }])
	})

	it('grows with an insert inside, shrinks to the surviving rows', () => {
		expect(rows(span(1, 3), 'abxcdef').ranges[0]).toMatchObject({ r0: 1, r1: 4 })
		expect(rows(span(1, 3), 'acdef')).toMatchObject({
			active: { r: 1, c: 1 },
			anchor: { r: 1, c: 1 },
			ranges: [{ r0: 1, r1: 2 }]
		})
		expect(rows(span(1, 3), 'abcef').ranges[0]).toMatchObject({ r0: 1, r1: 2 })
		// selected upwards: the anchor stays the bottom corner
		expect(rows(span(3, 1), 'abcef').anchor.r).toBe(2)
	})

	it('collapses to one row when every selected row is gone', () => {
		expect(rows(span(1, 3), 'aef')).toMatchObject({
			active: { r: 1 },
			anchor: { r: 1 },
			ranges: [{ r0: 1, r1: 1 }]
		})
		expect(rows(span(4, 5), '').ranges[0]).toMatchObject({ r0: 4, r1: 4 })
	})

	it('keeps whole lines and select-all whole', () => {
		const row = rows(selectRow(sel0, n, 2), 'xabcdef')
		expect(row.ranges).toEqual([{ r0: 3, c0: 0, r1: 3, c1: 6 }])
		const col = selectCol(sel0, n, 1)
		expect(rows(col, 'xabcdef').ranges).toEqual([{ r0: 0, c0: 1, r1: 11, c1: 1 }])
		expect(rows(col, 'ab').ranges).toEqual([{ r0: 0, c0: 1, r1: 6, c1: 1 }])
		expect(rows(selectAll(sel0, n), 'ab').ranges).toEqual([{ r0: 0, c0: 0, r1: 6, c1: 6 }])
		const inserted = { rows: ids('abcdef'), cols: ids('XABCD') }
		const moved = reanchor(col, { rows: ids('abcdef'), cols }, inserted, tail)
		expect(moved.ranges).toEqual([{ r0: 0, c0: 2, r1: 10, c1: 2 }])
	})

	it('shifts ranks in the virtual tail, but not for appended rows', () => {
		expect(rows(span(7, 8), 'xabcdef').ranges[0]).toMatchObject({ r0: 8, r1: 9 })
		expect(rows(span(7, 8), 'abcd').ranges[0]).toMatchObject({ r0: 5, r1: 6 })
		expect(rows(span(7, 8), 'abcdefxy').ranges[0]).toMatchObject({ r0: 7, r1: 8 })
	})
})

describe('restoreSelection', () => {
	const tail = { rows: 5, cols: 3 }
	const ids = (s: string) => new RankMap(s.split(''))
	const cols = ids('ABCD')
	const n: Nav = { ...nav(), rows: 6 + tail.rows, cols: 4 + tail.cols, mergeAt: () => null }
	const sel0 = initialSelection(S)
	const span = (r0: number, r1: number): Selection => extendTo(moveTo(sel0, n, r0, 1), n, r1, 2)
	/** Taken on rows `abcdef`, restored on rows `to` */
	const rows = (sel: Selection, to: string) =>
		restoreSelection(
			sel,
			selectionIds(sel, { rows: ids('abcdef'), cols }, tail),
			{ rows: ids(to), cols },
			tail
		)

	it('gives the same selection on the same axes', () => {
		const inside = cycle(span(1, 3), n, 1, 0)
		const two = addRange(span(1, 3), n, 5, 0)
		for (const sel of [span(1, 3), span(3, 1), span(7, 8), inside, two, selectAll(sel0, n)]) {
			expect(rows(sel, 'abcdef')).toEqual(sel)
		}
	})

	it('follows the lines of every range', () => {
		const sel = addRange(span(1, 3), n, 5, 0)
		expect(rows(sel, 'xyabcdef')).toEqual({
			...sel0,
			active: { r: 7, c: 0 },
			anchor: { r: 7, c: 0 },
			ranges: [
				{ r0: 3, c0: 1, r1: 5, c1: 2 },
				{ r0: 7, c0: 0, r1: 7, c1: 0 }
			]
		})
	})

	it('a full axis goes to its current end', () => {
		const col = selectCol(sel0, n, 1)
		expect(rows(col, 'abcdefxy').ranges).toEqual([{ r0: 0, c0: 1, r1: 12, c1: 1 }])
		expect(rows(col, 'ab').ranges).toEqual([{ r0: 0, c0: 1, r1: 6, c1: 1 }])
	})

	it('shrinks to the surviving rows when a corner is gone', () => {
		expect(rows(span(2, 4), 'xyabdef')).toMatchObject({
			active: { r: 4 },
			anchor: { r: 4 },
			ranges: [{ r0: 4, r1: 5 }]
		})
		expect(rows(span(2, 4), 'xabcdf').ranges[0]).toMatchObject({ r0: 3, r1: 4 })
		// selected upwards: the anchor stays the bottom corner
		expect(rows(span(4, 2), 'xabcdf').anchor.r).toBe(4)
		expect(rows(span(0, 3), 'd').ranges[0]).toMatchObject({ r0: 0, r1: 0 })
	})

	it('agrees with reanchor on the same deletes', () => {
		const before = { rows: ids('abcdef'), cols }
		const inside = cycle(span(1, 3), n, 1, 0)
		const sels = [span(1, 3), span(3, 1), span(2, 4), span(0, 5), inside]
		sels.push(addRange(span(1, 3), n, 5, 0), selectAll(sel0, n), selectCol(sel0, n, 1))
		for (const to of ['bcdef', 'acdef', 'abdef', 'abcef', 'aef', 'xyabdef', 'c', '']) {
			for (const sel of sels) {
				const after = { rows: ids(to), cols }
				expect(rows(sel, to)).toEqual(reanchor(sel, before, after, tail))
			}
		}
	})

	it('collapses to one row when both corners are gone', () => {
		expect(rows(span(1, 3), 'acef')).toMatchObject({
			active: { r: 1 },
			anchor: { r: 1 },
			ranges: [{ r0: 1, r1: 1 }]
		})
	})

	it('a corner in the virtual tail keeps its rank', () => {
		expect(rows(span(7, 8), 'xabcdef').ranges[0]).toMatchObject({ r0: 7, r1: 8 })
		expect(rows(span(4, 8), 'xabcdef').ranges[0]).toMatchObject({ r0: 5, r1: 8 })
	})

	it('clamps to a shorter axis', () => {
		expect(rows(span(9, 10), 'ab')).toMatchObject({
			active: { r: 6 },
			anchor: { r: 6 },
			ranges: [{ r0: 6, r1: 6 }]
		})
	})
})

describe('references of an open edit follow the axes', () => {
	const S2 = 's2' as SheetId
	/** A letter per row; columns likewise, on both sheets */
	const ctx = (rows: string, cols = 'abcde', rows2 = 'abcdefghij'): CodecCtx => {
		const map = (ids: string) => new RankMap(ids.split(''))
		return {
			sheetId: S,
			sheets: new Map([
				[S, 'One'],
				[S2, 'My Sheet']
			]),
			axes: new Map([
				[S, { rows: map(rows) as RankMap<RowId>, cols: map(cols) as RankMap<ColId> }],
				[S2, { rows: map(rows2) as RankMap<RowId>, cols: map('abcde') as RankMap<ColId> }]
			]),
			names: new Map()
		}
	}
	const from = ctx('abcdefghij')
	const above = ctx('Xabcdefghij')

	it.each([
		['insert above', '=SUM(A1:A5)', above, '=SUM(A2:A6)'],
		['keeps $', '=$A$1+A$2+$B3', above, '=$A$2+A$3+$B4'],
		['insert inside', '=SUM(A1:A5)', ctx('abXcdefghij'), '=SUM(A1:A6)'],
		['far end deleted', '=SUM(A1:A5)', ctx('abcdfghij'), '=SUM(A1:A4)'],
		['near end deleted', '=SUM(A2:A5)', ctx('adefghij'), '=SUM(A2:A3)'],
		['reversed ends', '=SUM(A5:A2)', ctx('acdfghij'), '=SUM(A3:A2)'],
		['all deleted', '=SUM(A2:A3)+1', ctx('adefghij'), '=SUM(#REF!)+1'],
		['cell deleted', '=A2+a1', ctx('acdefghij'), '=#REF!+a1'],
		['column inserted', '=A1+C1:D2', ctx('abcdefghij', 'abXcde'), '=A1+D1:E2'],
		['append', '=A10+A12+SUM(A5:A20)', ctx('abcdefghijXYZ'), '=A10+A12+SUM(A5:A20)'],
		['past the end', '=A12', above, '=A13'],
		['trailing rows deleted', '=A12', ctx('abcdefgh'), '=A10'],
		['to the last row', '=SUM(A5:A1048576)', above, '=SUM(A6:A1048576)'],
		[
			'to the last column',
			'=SUM(B2:XFD2)+SUM(B:XFD)',
			ctx('abcdefghij', 'Xabcde'),
			'=SUM(C2:XFD2)+SUM(C:XFD)'
		],
		['whole columns', '=SUM(A:$C)', ctx('abcdefghij', 'Xabcde'), '=SUM(B:$D)'],
		['whole rows', '=SUM($1:3)', above, '=SUM($2:4)'],
		['other sheet untouched', "='My Sheet'!A1", above, "='My Sheet'!A1"],
		[
			'other sheet',
			"=One!A1+'My Sheet'!A1:B2",
			ctx('abcdefghij', 'abcde', 'Xabcdefghij'),
			"=One!A1+'My Sheet'!A2:B3"
		],
		['unknown sheet', '=Nope!A1', above, '=Nope!A1'],
		['string', '="A1 ""A1"" A1"&A1', above, '="A1 ""A1"" A1"&A2'],
		['open string', '=A1&"A1', above, '=A2&"A1'],
		['half typed', '=SUM(A1:A5', above, '=SUM(A2:A6'],
		['half a range', '=SUM(A1:', above, '=SUM(A2:'],
		['inside words', "=LOG10(A1)+xA1+_A1+A1B+'A1", above, "=LOG10(A2)+XA2+_A1+A1B+'A1"],
		['not a formula', 'A1', above, 'A1']
	])('%s', (_name, text, to, want) => {
		expect(rebaseRefs(text, from, to).text).toBe(want)
	})

	it('a deleted sheet is #REF!', () => {
		const to = { ...from, axes: new Map([...from.axes].slice(0, 1)) }
		expect(rebaseRefs("='My Sheet'!A1+A1", from, to).text).toBe('=#REF!+A1')
	})

	it('maps the caret', () => {
		const eight = ctx('Xabcdefghi')
		const { text, at } = rebaseRefs('=A9+B9', ctx('abcdefghi'), eight)
		expect(text).toBe('=A10+B10')
		//                 =  |A  9|  +  B  end
		expect([0, 1, 2, 3, 4, 5, 6].map(at)).toEqual([0, 1, 2, 4, 5, 6, 8])
	})

	it('syncEdit moves text, original, caret and span, or returns the same edit', () => {
		const e = {
			text: '=A9+A1',
			orig: '=A9',
			caret: 6,
			span: { start: 4, end: 6 },
			ctx: ctx('abcdefghi')
		}
		expect(syncEdit(e, { ...e.ctx })).toBe(e)
		const now = ctx('Xabcdefghi')
		expect(syncEdit(e, now)).toEqual({
			text: '=A10+A2',
			orig: '=A10',
			caret: 7,
			span: { start: 5, end: 7 },
			ctx: now
		})
	})
})

// vim: ts=4
