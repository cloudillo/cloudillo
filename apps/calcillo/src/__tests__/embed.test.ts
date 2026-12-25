// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { TFunction } from 'i18next'
import * as Y from 'yjs'

import { getSheet } from '../crdt/doc'
import { addName, deleteRows, insertRows, merge, setHidden } from '../crdt/mutations'
import {
	cellAt,
	commitCell,
	embedEditable,
	firstCell,
	keepExtent,
	refAt,
	stepCell,
	undoEdit
} from '../embed/edit'
import { formatNav, parseNav } from '../embed/nav'
import { buildPickReport, naturalSize, paintedRank, rankOf, resolveEmbedNav } from '../embed/view'
import { DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT } from '../layout/geometry'
import { sheetGeometry } from '../layout/sheet-geometry'
import {
	type ColId,
	END_ROW,
	generateRuleId,
	type NameId,
	type RowId,
	type SheetId,
	START_ROW
} from '../model/ids'
import type { IdRange } from '../model/range'
import { PAST_END } from '../session/validate'
import { openSheet } from './helpers'

const t = ((key: string, o?: Record<string, string>) =>
	key.replace(/\{\{(\w+)\}\}/g, (_, k: string) => o?.[k] ?? '')) as unknown as TFunction

describe('embed nav', () => {
	it('round-trips range and name navs', () => {
		const range = {
			sheet: 'abcdefghijkl' as SheetId,
			r0: 'r00000001' as RowId,
			c0: 'c0001' as ColId,
			r1: 'r00000002' as RowId,
			c1: 'c0002' as ColId
		}
		const nav = formatNav({ sheetId: range.sheet, range })
		expect(nav).toBe('range:abcdefghijkl!r00000001:c0001:r00000002:c0002')
		expect(parseNav(nav)).toEqual({ sheetId: range.sheet, range })
		expect(parseNav('name:nnnnnnnnnnnn')).toEqual({ nameId: 'nnnnnnnnnnnn' })
		expect(formatNav({ nameId: 'nnnnnnnnnnnn' as NameId })).toBe('name:nnnnnnnnnnnn')
	})

	it('rejects malformed navs', () => {
		for (const nav of [
			'',
			'range',
			'name:short',
			'range:abcdefghijkl!r00000001:c0001:r00000002',
			'range:abcdefghijkl!r00000001:c0001:r00000002:c0002:x',
			'range:abcdefghijklr00000001:c0001:r00000002:c0002',
			'cell:abcdefghijkl'
		]) {
			expect(parseNav(nav)).toBeNull()
		}
	})
})

describe('embed view', () => {
	it('resolves a range nav and measures its natural size', () => {
		const { sheet, s, ids } = openSheet()
		const a = ids(1, 1)
		const b = ids(2, 3)
		const nav = formatNav({
			sheetId: sheet,
			range: { sheet, r0: a.row, c0: a.col, r1: b.row, c1: b.col }
		})
		const target = resolveEmbedNav(s, nav)
		expect(target && rankOf(s, target.range)).toEqual({ r0: 1, c0: 1, r1: 2, c1: 3 })
		const geom = sheetGeometry(s, sheet)
		if (!geom || !target) throw new Error('unresolved')
		expect(naturalSize(geom, { r0: 1, c0: 1, r1: 2, c1: 3 })).toEqual({
			w: 3 * DEFAULT_COL_WIDTH,
			h: 2 * DEFAULT_ROW_HEIGHT
		})
	})

	it('paints only the ranks inside the natural size', () => {
		const { yDoc, sheet, s } = openSheet()
		insertRows(yDoc, sheet, 0, 100_000)
		const geom = sheetGeometry(s, sheet)
		if (!geom) throw new Error('no geometry')
		const all = { r0: 10, c0: 0, r1: 99_999, c1: 5 }
		const cut = paintedRank(geom, all, naturalSize(geom, all))
		expect(cut).toMatchObject({ r0: 10, c0: 0, c1: 5 })
		expect(cut.r1).toBeGreaterThan(900)
		expect(cut.r1).toBeLessThan(1000)
		const small = { r0: 3, c0: 1, r1: 8, c1: 4 }
		expect(paintedRank(geom, small, naturalSize(geom, small))).toEqual(small)
	})

	it('measures a sheet with a malformed merge', () => {
		const { yDoc, sheet, s } = openSheet()
		merge(yDoc, sheet, { r0: 0, c0: 0, r1: 1, c1: 1 })
		const raw = getSheet(yDoc, sheet)?.merges as Y.Map<unknown> | undefined
		raw?.set('bad', null)
		expect(sheetGeometry(s, sheet)?.merges.ranges).toEqual([{ r0: 0, c0: 0, r1: 1, c1: 1 }])
	})

	it('defaults to the used range of the first sheet', () => {
		const { s } = openSheet()
		s.commitInput(s.sheetIds()[0] as SheetId, 2, 4, 'x')
		const target = resolveEmbedNav(s, undefined)
		expect(target && rankOf(s, target.range)).toEqual({ r0: 0, c0: 0, r1: 2, c1: 4 })
	})

	it('resolves names, and reports them missing once the whole range is gone', () => {
		const { yDoc, sheet, s, ids } = openSheet()
		const a = ids(0, 0)
		const b = ids(1, 1)
		const nameId = addName(yDoc, 'Total', {
			sheet,
			r0: a.row,
			c0: a.col,
			r1: b.row,
			c1: b.col
		})
		const nav = formatNav({ nameId })
		const target = resolveEmbedNav(s, nav)
		expect(target).toMatchObject({ nameId, name: 'Total' })
		deleteRows(yDoc, sheet, 1, 1)
		const shrunk = resolveEmbedNav(s, nav)
		expect(shrunk && rankOf(s, shrunk.range)).toEqual({ r0: 0, c0: 0, r1: 0, c1: 1 })
		deleteRows(yDoc, sheet, 0, 1)
		expect(resolveEmbedNav(s, nav)).toBeNull()
	})

	it('pick-view reports the selection, by name while it sits on the picked one', () => {
		const { yDoc, sheet, s, ids } = openSheet()
		const a = ids(0, 0)
		const b = ids(1, 1)
		const nameId = addName(yDoc, 'Total', {
			sheet,
			r0: a.row,
			c0: a.col,
			r1: b.row,
			c1: b.col
		})
		const onName = buildPickReport(
			t,
			s,
			{ sheetId: sheet, range: { r0: 0, c0: 0, r1: 1, c1: 1 } },
			nameId
		)
		expect(onName).toMatchObject({
			kind: 'fixed',
			nav: `name:${nameId}`,
			named: true,
			title: 'Total'
		})
		const off = buildPickReport(
			t,
			s,
			{ sheetId: sheet, range: { r0: 0, c0: 0, r1: 2, c1: 1 } },
			nameId
		)
		expect(off?.named).toBe(false)
		expect(off?.nav).toMatch(/^range:/)
		expect(off?.title).toBe('A1:B3')
		// a whole column is open to both ends of the sheet
		const rows = (r0: number) => ({ sheetId: sheet, range: { r0, c0: 0, r1: 5000, c1: 0 } })
		expect(buildPickReport(t, s, rows(0), null)?.nav).toBe(
			`range:${sheet}!${START_ROW}:${a.col}:${END_ROW}:${a.col}`
		)
		// the virtual tail has no ids to start at: nothing to report
		expect(buildPickReport(t, s, rows(100), null)).toBeNull()
	})
})

describe('embed editing', () => {
	/** The embedded range is B2:D4 */
	const RANGE = { r0: 1, c0: 1, r1: 3, c1: 3 }
	function editSetup() {
		const base = openSheet()
		const { sheet, s, ids } = base
		const a = ids(RANGE.r0, RANGE.c0)
		const b = ids(RANGE.r1, RANGE.c1)
		const range: IdRange = { sheet, r0: a.row, c0: a.col, r1: b.row, c1: b.col }
		const cell = (r: number, c: number) => {
			const ref = refAt(s, sheet, { r, c })
			if (!ref) throw new Error('no cell')
			return ref
		}
		const geom = () => {
			const g = sheetGeometry(s, sheet)
			if (!g) throw new Error('no sheet')
			return g
		}
		const value = (r: number, c: number) => s.value(sheet, ids(r, c).row, ids(r, c).col)
		return { ...base, range, cell, geom, value }
	}

	it('moves inside the range only', () => {
		const g = editSetup().geom()
		expect(stepCell(g, RANGE, { r: 1, c: 1 }, 1, 0)).toEqual({ r: 2, c: 1 })
		expect(stepCell(g, RANGE, { r: 1, c: 1 }, -1, 0)).toEqual({ r: 1, c: 1 })
		expect(stepCell(g, RANGE, { r: 1, c: 1 }, 0, -1)).toEqual({ r: 1, c: 1 })
		expect(stepCell(g, RANGE, { r: 3, c: 3 }, 1, 0)).toEqual({ r: 3, c: 3 })
		expect(stepCell(g, RANGE, { r: 3, c: 3 }, 0, 1)).toEqual({ r: 3, c: 3 })
		expect(stepCell(g, RANGE, { r: 2, c: 2 }, 0, 0)).toEqual({ r: 2, c: 2 })
		expect(cellAt(g, RANGE, 0, 1)).toBeNull()
		expect(cellAt(g, RANGE, 4, 1)).toBeNull()
	})

	it('skips hidden and merged-over cells', () => {
		const { yDoc, sheet, ids, geom } = editSetup()
		setHidden(yDoc, sheet, 'row', [ids(1, 0).row], true)
		merge(yDoc, sheet, { r0: 2, c0: 1, r1: 2, c1: 2 })
		const g = geom()
		expect(firstCell(g, RANGE)).toEqual({ r: 2, c: 1 })
		expect(stepCell(g, RANGE, { r: 2, c: 1 }, -1, 0)).toEqual({ r: 2, c: 1 })
		expect(stepCell(g, RANGE, { r: 2, c: 1 }, 0, 1)).toEqual({ r: 2, c: 3 })
		expect(stepCell(g, RANGE, { r: 2, c: 3 }, 0, -1)).toEqual({ r: 2, c: 1 })
		expect(cellAt(g, RANGE, 2, 2)).toEqual({ r: 2, c: 1 })
	})

	it('does not select a merge whose top-left is outside the range', () => {
		const { yDoc, sheet, geom } = editSetup()
		merge(yDoc, sheet, { r0: 0, c0: 1, r1: 1, c1: 1 })
		expect(cellAt(geom(), RANGE, 1, 1)).toBeNull()
		expect(firstCell(geom(), RANGE)).toEqual({ r: 1, c: 2 })
	})

	it('commits, clears and undoes a value in the range', () => {
		const { s, range, cell, value } = editSetup()
		const scope = { editable: true, range }
		const at = cell(1, 1)
		expect(commitCell(s, scope, at, '5')).toEqual({})
		expect(value(1, 1)).toBe(5)
		expect(commitCell(s, scope, at, '')).toEqual({})
		expect(value(1, 1)).toBeNull()
		expect(undoEdit(s, true, 'undo')).toEqual(at)
		expect(value(1, 1)).toBe(5)
		undoEdit(s, true, 'redo')
		expect(value(1, 1)).toBeNull()
	})

	it('writes nothing outside the range or when not editable', () => {
		const { yDoc, s, range, cell, value } = editSetup()
		commitCell(s, { editable: true, range }, cell(1, 1), '5')
		const before = Y.encodeStateVector(yDoc)
		commitCell(s, { editable: true, range }, cell(0, 0), 'x')
		commitCell(s, { editable: true, range }, cell(4, 1), 'x')
		commitCell(s, { editable: false, range }, cell(1, 1), 'x')
		expect(undoEdit(s, false, 'undo')).toBeNull()
		expect(Y.encodeStateVector(yDoc)).toEqual(before)
		expect(value(1, 1)).toBe(5)
	})

	it('is editable only with write access, in view mode, on a current document', () => {
		const on = { access: 'write', viewMode: true, legacy: false }
		expect(embedEditable(on)).toBe(true)
		expect(embedEditable({ ...on, access: 'read' })).toBe(false)
		expect(embedEditable({ ...on, viewMode: false })).toBe(false)
		expect(embedEditable({ ...on, legacy: true })).toBe(false)
	})

	it('checks validation rules', () => {
		const { yDoc, sheet, s, range, cell, value } = editSetup()
		getSheet(yDoc, sheet)?.validations.set(generateRuleId(), {
			ranges: [range],
			type: 'whole',
			op: 'gt',
			f1: '10'
		})
		expect(commitCell(s, { editable: true, range }, cell(1, 1), '5').error).toBeTruthy()
		expect(value(1, 1)).toBeNull()
	})

	it('rejects a formula that would add rows', () => {
		const { sheet, s, range, cell } = editSetup()
		const rows = s.axis(sheet)?.rows.length
		const scope = { editable: true, range }
		expect(commitCell(s, scope, cell(1, 1), '=SUM(F1:F5000)')).toEqual({ error: PAST_END })
		expect(commitCell(s, scope, cell(1, 1), '=SUM(F1:F5)')).toEqual({})
		expect(s.axis(sheet)?.rows.length).toBe(rows)
	})

	it('adds no spare rows for text in the last row', () => {
		const { sheet, s, cell, value } = editSetup()
		const rows = s.axis(sheet)?.rows.length ?? 0
		const { row, col } = cell(rows - 1, 1)
		const range = { sheet, r0: row, c0: col, r1: row, c1: col }
		expect(commitCell(s, { editable: true, range }, cell(rows - 1, 1), 'x')).toEqual({})
		expect(value(rows - 1, 1)).toBe('x')
		expect(s.axis(sheet)?.rows.length).toBe(rows)
	})

	it('keeps the default view when its last cell is cleared', () => {
		const { sheet, s, cell } = editSetup()
		s.commitInput(sheet, 2, 4, 'x')
		const before = resolveEmbedNav(s, undefined)?.range
		if (!before) throw new Error('unresolved')
		commitCell(s, { editable: true, range: before }, cell(2, 4), '')
		const now = resolveEmbedNav(s, undefined)?.range
		if (!now) throw new Error('unresolved')
		expect(rankOf(s, now)).toEqual({ r0: 0, c0: 0, r1: 0, c1: 0 })
		expect(keepExtent(s, now, before)).toEqual(before)
	})
})

// vim: ts=4
