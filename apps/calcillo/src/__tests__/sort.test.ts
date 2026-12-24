// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// sortRange: rows move cell entries, axis order stays, moved relative refs re-anchor,
// outside refs stay positional; a concurrent sort and edit converge.

import * as Y from 'yjs'

import { ensureWorkbook, getSheet, getWorkbook, readSheetOrder, resolveStyle } from '../crdt/doc'
import { applyStyle, clearStyle, merge, setCells, sortRange } from '../crdt/mutations'
import { healOnLoad } from '../crdt/repair'
import { formulaToDisplay } from '../engine/codec'
import { initialSelection } from '../grid/selection'
import { tailCtx } from '../io/clipboard'
import type { SheetId } from '../model/ids'
import type { RankRange } from '../model/range'
import { compareValues, sortRows } from '../ui/sort'
import { openSheet } from './helpers'

const REMOTE = 'test:remote'

function setup(doc = new Y.Doc()) {
	ensureWorkbook(doc, 'en')
	const sid = readSheetOrder(doc)[0]
	const sh = getSheet(doc, sid)
	if (!sh) throw new Error('no sheet')
	const row = (r: number) => sh.rowOrder.get(r)
	const col = (c: number) => sh.colOrder.get(c)
	return { doc, sid, sh, row, col }
}

/** A1 text → stored formula on the live doc */
function f(doc: Y.Doc, sid: SheetId, a1: string): { f: string } {
	const r = tailCtx(doc, sid).fromA1(a1)
	if (!r) throw new Error(`bad formula ${a1}`)
	return { f: r }
}

function show(doc: Y.Doc, sid: SheetId, r: number, c: number): unknown {
	const sh = getSheet(doc, sid)
	const input = sh?.cells.get(sh.rowOrder.get(r))?.get(sh.colOrder.get(c))
	if (!input) return null
	if ('f' in input) return formulaToDisplay(input.f, tailCtx(doc, sid).ctx)
	return 'v' in input ? input.v : input
}

function sort(doc: Y.Doc, sid: SheetId, perm: number[]) {
	const tc = tailCtx(doc, sid)
	sortRange(doc, sid, { r0: 0, c0: 0, r1: 2, c1: 1 }, perm, (s, dRow) => tc.shift(s, dRow, 0))
}

describe('sortRange', () => {
	it('keeps the style that shows, also where a column style is overridden', () => {
		const { doc, sid, sh } = setup()
		const all = { r0: 0, c0: 0, r1: Number.POSITIVE_INFINITY, c1: 0 }
		applyStyle(doc, sid, all, { bold: true })
		clearStyle(doc, sid, { r0: 0, c0: 0, r1: 0, c1: 0 })
		sort(doc, sid, [2, 1, 0])
		const { styleReg } = getWorkbook(doc)
		const bold = [0, 1, 2].map((r) =>
			resolveStyle(styleReg, sh, sh.rowOrder.get(r), sh.colOrder.get(0))
		)
		expect(bold).toEqual([{ bold: true }, { bold: true }, {}])
	})

	it('moves rows, re-anchors moved refs, keeps outside refs and axis order', () => {
		const { doc, sid, sh, row, col } = setup()
		const before = sh.rowOrder.toArray()
		setCells(doc, sid, [
			{ row: row(0), col: col(0), input: { v: 3 } },
			{ row: row(1), col: col(0), input: { v: 1 } },
			{ row: row(2), col: col(0), input: { v: 2 } },
			{ row: row(0), col: col(1), input: f(doc, sid, '=A1*10') },
			{ row: row(1), col: col(1), input: f(doc, sid, '=A2*10') },
			{ row: row(2), col: col(1), input: f(doc, sid, '=A3*10') },
			{ row: row(0), col: col(3), input: f(doc, sid, '=A1') }
		])
		sort(doc, sid, [1, 2, 0])
		expect([0, 1, 2].map((r) => show(doc, sid, r, 0))).toEqual([1, 2, 3])
		expect([0, 1, 2].map((r) => show(doc, sid, r, 1))).toEqual(['=A1*10', '=A2*10', '=A3*10'])
		expect(show(doc, sid, 0, 3)).toBe('=A1')
		expect(sh.rowOrder.toArray()).toEqual(before)
	})

	it('converges with a concurrent edit', () => {
		const a = setup()
		const b = { doc: new Y.Doc() }
		Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), REMOTE)
		setCells(a.doc, a.sid, [
			{ row: a.row(0), col: a.col(0), input: { v: 3 } },
			{ row: a.row(1), col: a.col(0), input: { v: 1 } },
			{ row: a.row(2), col: a.col(0), input: { v: 2 } }
		])
		Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), REMOTE)
		sort(a.doc, a.sid, [1, 2, 0])
		setCells(b.doc, a.sid, [{ row: a.row(1), col: a.col(1), input: { v: 'x' } }])
		const ua = Y.encodeStateAsUpdate(a.doc)
		const ub = Y.encodeStateAsUpdate(b.doc)
		Y.applyUpdate(a.doc, ub, REMOTE)
		Y.applyUpdate(b.doc, ua, REMOTE)
		healOnLoad(a.doc)
		healOnLoad(b.doc)
		expect(getSheet(b.doc, a.sid)?.cells.toJSON()).toEqual(
			getSheet(a.doc, a.sid)?.cells.toJSON()
		)
	})
})

describe('sortRows', () => {
	const range = { r0: 0, c0: 0, r1: 3, c1: 1 }
	function sorted(at: RankRange, header: boolean) {
		const { yDoc, s, sheet, put, show } = openSheet()
		for (const [r, v] of ['4', '3', '2', '1'].entries()) put(r, 0, v)
		merge(yDoc, sheet, at)
		const before = Y.encodeStateVector(yDoc)
		const notice = sortRows(s, sheet, initialSelection(sheet), range, [{ col: 0 }], header)
		const written = Buffer.compare(before, Y.encodeStateVector(yDoc)) !== 0
		return { notice, written, values: [0, 1, 2, 3].map((r) => show(r, 0)).join('') }
	}

	it('refuses a range with merged cells, and writes nothing', () => {
		const inside = sorted({ r0: 1, c0: 0, r1: 1, c1: 1 }, false)
		expect(inside).toMatchObject({ written: false, values: '4321' })
		expect(inside.notice?.style).toBe('warning')
		// from the header into the data, and only partly in the range
		expect(sorted({ r0: 0, c0: 0, r1: 1, c1: 0 }, true).notice).toBeDefined()
		expect(sorted({ r0: 2, c0: 1, r1: 2, c1: 4 }, false).notice).toBeDefined()
	})

	it('sorts when only the header or cells outside the range are merged', () => {
		expect(sorted({ r0: 0, c0: 0, r1: 0, c1: 1 }, true)).toEqual({
			notice: undefined,
			written: true,
			values: '4123'
		})
		expect(sorted({ r0: 1, c0: 2, r1: 2, c1: 3 }, false).values).toBe('1234')
	})

	it('refuses while the sheet is calculating, and writes nothing', () => {
		const queue: (() => void)[] = []
		const drain = () => {
			for (let n = 0; n < 50 && queue.length; n++) queue.shift()?.()
		}
		const { yDoc, s, sheet, put, show } = openSheet({
			schedule: (fn) => {
				queue.push(fn)
				return () => {}
			}
		})
		for (const [r, v] of ['=4', '=3', '=2', '=1'].entries()) put(r, 0, v)
		const sortA = () => sortRows(s, sheet, initialSelection(sheet), range, [{ col: 0 }])
		expect(s.calculating()).toBe(true)
		const before = Y.encodeStateVector(yDoc)
		const notice = sortA()
		expect(notice?.style).toBe('warning')
		expect(notice?.message).toContain('still calculating')
		expect(Buffer.compare(before, Y.encodeStateVector(yDoc))).toBe(0)

		drain()
		expect(s.calculating()).toBe(false)
		expect(sortA()).toBeUndefined()
		drain()
		expect([0, 1, 2, 3].map((r) => show(r, 0)).join('')).toBe('1234')
	})
})

describe('compareValues', () => {
	const coll = new Intl.Collator('en', { numeric: true, sensitivity: 'base' })
	it('numbers < text < booleans, blanks last both ways', () => {
		const vals = [null, true, 'b', 2, 'a', 1]
		expect([...vals].sort((x, y) => compareValues(coll, x, y))).toEqual([
			1,
			2,
			'a',
			'b',
			true,
			null
		])
		expect([...vals].sort((x, y) => compareValues(coll, x, y, true))).toEqual([
			true,
			'b',
			'a',
			2,
			1,
			null
		])
	})
})

// vim: ts=4
