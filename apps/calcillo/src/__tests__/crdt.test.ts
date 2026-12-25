// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as Y from 'yjs'

import {
	ensureWorkbook,
	getSheet,
	getWorkbook,
	readCodecCtx,
	readSheetAxis,
	readSheetOrder,
	resolveStyle,
	type Sheet
} from '../crdt/doc'
import {
	addSheet,
	applyStyle,
	clearCells,
	clearStyle,
	deleteCols,
	deleteRows,
	deleteSheet,
	deleteValidation,
	duplicateSheet,
	insertRows,
	merge,
	moveRange,
	moveSheet,
	renameSheet,
	setCells,
	setColWidth,
	setFrozen,
	setHidden,
	setRowHeight,
	setValidation
} from '../crdt/mutations'
import { type ChangeSet, observeWorkbook } from '../crdt/observe'
import { REPAIR_ORIGIN, USER_ORIGIN } from '../crdt/origins'
import { healOnLoad, mergeRankRange } from '../crdt/repair'
import { createUndo } from '../crdt/undo'
import { formulaFromInput, formulaToDisplay } from '../engine/codec'
import { formatRangeA1 } from '../model/a1'
import type { CellInput } from '../model/cell'
import {
	type ColId,
	cellKey,
	generateColIds,
	generateNameId,
	generateRowIds,
	generateRuleId,
	type RowId,
	type SheetId,
	toSheetId
} from '../model/ids'
import { type IdRange, idRangeToRank } from '../model/range'
import type { CondFormatRule, MergeInfo, ValidationRule } from '../model/records'

const INF = Number.POSITIVE_INFINITY

function sheetOf(doc: Y.Doc, sid: SheetId): Sheet {
	const s = getSheet(doc, sid)
	if (!s) throw new Error(`no sheet ${sid}`)
	return s
}

function setup() {
	const doc = new Y.Doc()
	ensureWorkbook(doc, 'en')
	const sid = readSheetOrder(doc)[0]
	const sheet = sheetOf(doc, sid)
	const row = (r: number) => sheet.rowOrder.get(r)
	const col = (c: number) => sheet.colOrder.get(c)
	const cell = (r: number, c: number) => sheet.cells.get(row(r))?.get(col(c))
	return { doc, sid, sheet, row, col, cell }
}

function merges(sheet: Sheet): Record<string, MergeInfo> {
	return sheet.merges.toJSON() as Record<string, MergeInfo>
}

function idRange(sid: SheetId, r0: RowId, c0: ColId, r1: RowId, c1: ColId): IdRange {
	return { sheet: sid, r0, c0, r1, c1 }
}

function updatesOf(doc: Y.Doc, fn: () => void): number {
	let n = 0
	const on = () => {
		n++
	}
	doc.on('update', on)
	fn()
	doc.off('update', on)
	return n
}

describe('ensureWorkbook', () => {
	it('creates one 100×26 sheet once, with a row map per row', () => {
		const { doc, sheet } = setup()
		expect(sheet.rowOrder.length).toBe(100)
		expect(sheet.colOrder.length).toBe(26)
		expect(sheet.cells.size).toBe(100)
		expect(getWorkbook(doc).meta.get('locale')).toBe('en')
		expect(sheet.name.toString()).toBe('Sheet1')
		ensureWorkbook(doc, 'hu')
		expect(readSheetOrder(doc)).toHaveLength(1)
	})
})

describe('mutations', () => {
	it('setCells writes, deletes and extends the axes', () => {
		const { doc, sid, sheet, row, col, cell } = setup()
		setCells(doc, sid, [
			{ row: row(0), col: col(0), input: { v: 1 } },
			{ row: row(1), col: col(1), input: { f: '1+1' } }
		])
		expect(cell(0, 0)).toEqual({ v: 1 })
		expect(cell(1, 1)).toEqual({ f: '1+1' })
		setCells(doc, sid, [{ row: row(0), col: col(0), input: null }])
		expect(cell(0, 0)).toBeUndefined()

		const [r] = generateRowIds(1)
		const [c] = generateColIds(1)
		setCells(doc, sid, [{ row: r, col: c, input: { v: 'x' } }], {
			extend: { rows: [r], cols: [c] }
		})
		expect(sheet.rowOrder.get(100)).toBe(r)
		expect(sheet.colOrder.get(26)).toBe(c)
		expect(cell(100, 26)).toEqual({ v: 'x' })
	})

	it('clearCells clears whole rows and leaves the rest', () => {
		const { doc, sid, row, col, cell } = setup()
		setCells(doc, sid, [
			{ row: row(0), col: col(0), input: { v: 1 } },
			{ row: row(0), col: col(5), input: { v: 2 } },
			{ row: row(1), col: col(0), input: { v: 3 } }
		])
		clearCells(doc, sid, { r0: 0, c0: 0, r1: 0, c1: INF })
		expect(cell(0, 0)).toBeUndefined()
		expect(cell(0, 5)).toBeUndefined()
		expect(cell(1, 0)).toEqual({ v: 3 })
	})

	it('applyStyle uses the registry, line styles patch existing cell styles', () => {
		const { doc, sid, sheet, row, col } = setup()
		const { styleReg } = getWorkbook(doc)
		applyStyle(doc, sid, { r0: 0, c0: 0, r1: 1, c1: 1 }, { bold: true })
		expect(sheet.styles.size).toBe(4)
		expect(styleReg.size).toBe(1)
		expect(resolveStyle(styleReg, sheet, row(1), col(1))).toEqual({ bold: true })

		applyStyle(doc, sid, { r0: 0, c0: 0, r1: 0, c1: INF }, { fill: '#f00' })
		expect(sheet.rowStyles.has(row(0))).toBe(true)
		expect(resolveStyle(styleReg, sheet, row(0), col(0))).toEqual({ bold: true, fill: '#f00' })
		expect(resolveStyle(styleReg, sheet, row(0), col(9))).toEqual({ fill: '#f00' })
		expect(resolveStyle(styleReg, sheet, row(1), col(0))).toEqual({ bold: true })

		// a default cell style under a row style needs a pointer to shadow it
		clearStyle(doc, sid, { r0: 0, c0: 0, r1: 0, c1: 0 })
		expect(resolveStyle(styleReg, sheet, row(0), col(0))).toEqual({})
		clearStyle(doc, sid, { r0: 1, c0: 0, r1: 1, c1: 0 })
		expect(sheet.styles.has(cellKey(row(1), col(0)))).toBe(false)
	})

	it('insertRows inside a merge expands it and adds row maps', () => {
		const { doc, sid, sheet } = setup()
		merge(doc, sid, { r0: 1, c0: 0, r1: 3, c1: 1 })
		const ids = insertRows(doc, sid, 2, 2)
		expect(ids).toHaveLength(2)
		for (const id of ids) expect(sheet.cells.get(id)?.size).toBe(0)
		const { rows, cols } = readSheetAxis(sheet)
		const [m] = Object.values(merges(sheet))
		expect(mergeRankRange(m, rows, cols)).toEqual({ r0: 1, c0: 0, r1: 5, c1: 1 })
		expect(insertRows(doc, sid, 500, 1)).toEqual([])
	})

	it('merge replaces intersecting merges and ignores 1×1', () => {
		const { doc, sid, sheet, row, col } = setup()
		merge(doc, sid, { r0: 0, c0: 0, r1: 1, c1: 1 })
		merge(doc, sid, { r0: 1, c0: 1, r1: 2, c1: 2 })
		expect(Object.keys(merges(sheet))).toEqual([cellKey(row(1), col(1))])
		merge(doc, sid, { r0: 5, c0: 5, r1: 5, c1: 5 })
		expect(sheet.merges.size).toBe(1)
	})

	it('adds, moves, renames, duplicates and deletes sheets', () => {
		const { doc, sid, row, col } = setup()
		setCells(doc, sid, [{ row: row(0), col: col(0), input: { v: 7 } }])
		const s2 = addSheet(doc, 'Two')
		expect(readSheetOrder(doc)).toEqual([sid, s2])
		moveSheet(doc, s2, 0)
		expect(readSheetOrder(doc)).toEqual([s2, sid])
		moveSheet(doc, s2, 1)
		expect(readSheetOrder(doc)).toEqual([sid, s2])
		renameSheet(doc, s2, 'Zwei')
		expect(sheetOf(doc, s2).name.toString()).toBe('Zwei')

		const copy = duplicateSheet(doc, sid, 'Copy') as SheetId
		expect(readSheetOrder(doc)).toEqual([sid, copy, s2])
		const c = sheetOf(doc, copy)
		expect(c.rowOrder.toArray()).toEqual(sheetOf(doc, sid).rowOrder.toArray())
		expect(c.cells.get(row(0))?.get(col(0))).toEqual({ v: 7 })

		deleteSheet(doc, copy)
		deleteSheet(doc, s2)
		expect(readSheetOrder(doc)).toEqual([sid])
		deleteSheet(doc, sid) // the last sheet stays
		expect(readSheetOrder(doc)).toEqual([sid])
	})

	it('points what names the source sheet to its duplicate', () => {
		const { doc, sid, sheet, row, col } = setup()
		const third = addSheet(doc, 'Third')
		const stored = (text: string, on = sid) => {
			const r = formulaFromInput(text, readCodecCtx(doc, on))
			if ('error' in r) throw new Error(r.error)
			return r.f
		}
		const at = { row: row(1), col: col(1) }
		setCells(doc, sid, [
			{ ...at, input: { f: stored('=Sheet1!A1+SUM(Sheet1!A1:A2)+Third!A1+A1') } }
		])
		setCells(doc, third, [
			{
				row: sheetOf(doc, third).rowOrder.get(0),
				col: sheetOf(doc, third).colOrder.get(0),
				input: { f: stored('=Sheet1!A1', third) }
			}
		])
		const ranges = [idRange(sid, row(0), col(0), row(1), col(0))]
		sheet.condFormats.push([
			{ id: generateRuleId(), ranges, kind: 'formula', f: stored('Sheet1!A1>1'), patch: {} }
		])
		const vid = generateRuleId()
		setValidation(doc, sid, vid, { ranges, type: 'whole', op: 'gt', f1: stored('Sheet1!A1') })
		// malformed, as any peer can write
		sheet.cells.get(row(2))?.set(col(0), null as never)
		sheet.cells.get(row(2))?.set(col(1), { f: 5 } as never)

		const copy = duplicateSheet(doc, sid, 'Copy') as SheetId
		const c = sheetOf(doc, copy)
		const text = (f: unknown) => formulaToDisplay(String(f), readCodecCtx(doc, copy))
		const cellF = (s: Sheet) =>
			(s.cells.get(at.row)?.get(at.col) as { f?: string } | undefined)?.f
		expect(text(cellF(c))).toBe('=Copy!A1+SUM(Copy!A1:A2)+Third!A1+A1')
		expect(text(cellF(sheet))).toBe('=Sheet1!A1+SUM(Sheet1!A1:A2)+Third!A1+A1')
		const [other] = Object.values(sheetOf(doc, third).cells.toJSON()).flatMap((r) =>
			Object.values(r as Record<string, { f: string }>)
		)
		expect(text(other?.f)).toBe('=Sheet1!A1')
		const [cf] = c.condFormats.toArray() as { f?: string }[]
		expect(text(cf?.f)).toBe('Copy!A1>1')
		expect(text(c.validations.get(vid)?.f1)).toBe('Copy!A1')
		expect(c.cells.get(row(2))?.get(col(1))).toEqual({ f: 5 })
	})

	it('leaves malformed rules out of a duplicate', () => {
		const { doc, sid, sheet, row, col } = setup()
		const ranges = [{ sheet: sid, r0: row(0), c0: col(0), r1: row(0), c1: col(0) }]
		const good = { id: generateRuleId(), ranges, kind: 'formula', f: '1', patch: {} }
		sheet.condFormats.push([null, { id: 'x', kind: 'formula', f: '1' }, good] as never[])
		sheet.validations.set(generateRuleId(), null as never)
		sheet.validations.set(generateRuleId(), { type: 'list' } as never)
		const vid = setValidation(doc, sid, undefined, { ranges, type: 'list', f1: '"a"' })
		const c = sheetOf(doc, duplicateSheet(doc, sid, 'Copy') as SheetId)
		expect(c.condFormats.toArray()).toMatchObject([{ kind: 'formula', f: '1' }])
		expect([...c.validations.keys()]).toEqual([vid])
	})
})

describe('repair after deleteRows/deleteCols (§8)', () => {
	it('deletes per-cell and per-row entries of deleted rows', () => {
		const { doc, sid, sheet, row, col } = setup()
		const r1 = row(1)
		setCells(doc, sid, [{ row: r1, col: col(0), input: { v: 1 } }])
		applyStyle(doc, sid, { r0: 1, c0: 0, r1: 1, c1: 0 }, { bold: true })
		applyStyle(doc, sid, { r0: 1, c0: 0, r1: 1, c1: INF }, { italic: true })
		sheet.hyperlinks.set(cellKey(r1, col(0)), { url: 'https://x.y' })
		setRowHeight(doc, sid, [r1], 40)
		setHidden(doc, sid, 'row', [r1], true)
		deleteRows(doc, sid, 1, 1)
		expect(sheet.cells.has(r1)).toBe(false)
		expect(sheet.styles.size).toBe(0)
		expect(sheet.rowStyles.size).toBe(0)
		expect(sheet.hyperlinks.size).toBe(0)
		expect(sheet.rowHeights.size).toBe(0)
		expect(sheet.hiddenRows.size).toBe(0)
	})

	it('deleteCols deletes column entries', () => {
		const { doc, sid, sheet, row, col } = setup()
		const c2 = col(2)
		setCells(doc, sid, [{ row: row(0), col: c2, input: { v: 1 } }])
		setColWidth(doc, sid, [c2], 200)
		setHidden(doc, sid, 'col', [c2], true)
		deleteCols(doc, sid, 2, 1)
		expect(sheet.cells.get(row(0))?.has(c2)).toBe(false)
		expect(sheet.colWidths.size).toBe(0)
		expect(sheet.hiddenCols.size).toBe(0)
		expect(sheet.colOrder.length).toBe(25)
	})

	it('shrinks a merge whose end row is deleted, in place', () => {
		const { doc, sid, sheet, row, col } = setup()
		merge(doc, sid, { r0: 1, c0: 0, r1: 3, c1: 1 })
		const key = cellKey(row(1), col(0))
		const r2 = row(2)
		deleteRows(doc, sid, 3, 1)
		expect(merges(sheet)).toEqual({
			[key]: { startRow: row(1), endRow: r2, startCol: col(0), endCol: col(1) }
		})
	})

	it('re-keys a merge whose top-left row is deleted', () => {
		const { doc, sid, sheet, row, col } = setup()
		merge(doc, sid, { r0: 1, c0: 0, r1: 3, c1: 1 })
		const r2 = row(2)
		const r3 = row(3)
		deleteRows(doc, sid, 1, 1)
		expect(merges(sheet)).toEqual({
			[cellKey(r2, col(0))]: { startRow: r2, endRow: r3, startCol: col(0), endCol: col(1) }
		})
	})

	it('drops a merge left 1×1, keeps one with only interior rows deleted', () => {
		const { doc, sid, sheet } = setup()
		merge(doc, sid, { r0: 1, c0: 0, r1: 2, c1: 0 })
		deleteRows(doc, sid, 2, 1)
		expect(sheet.merges.size).toBe(0)

		merge(doc, sid, { r0: 1, c0: 0, r1: 3, c1: 1 })
		const before = merges(sheet)
		deleteRows(doc, sid, 2, 1)
		expect(merges(sheet)).toEqual(before)
		const { rows, cols } = readSheetAxis(sheet)
		const [m] = Object.values(merges(sheet))
		expect(mergeRankRange(m, rows, cols)).toEqual({ r0: 1, c0: 0, r1: 2, c1: 1 })
	})

	it('deleteCols shrinks, re-keys, keeps or drops a merge the same way', () => {
		const { doc, sid, sheet, row, col } = setup()
		merge(doc, sid, { r0: 0, c0: 1, r1: 1, c1: 4 })
		const [c1, c2, c3] = [col(1), col(2), col(3)]
		const span = { startRow: row(0), endRow: row(1) }

		deleteCols(doc, sid, 4, 1) // last
		const shrunk = { [cellKey(row(0), c1)]: { ...span, startCol: c1, endCol: c3 } }
		expect(merges(sheet)).toEqual(shrunk)

		deleteCols(doc, sid, 2, 1) // interior
		expect(merges(sheet)).toEqual(shrunk)
		const { rows, cols } = readSheetAxis(sheet)
		const [m] = Object.values(merges(sheet))
		expect(mergeRankRange(m, rows, cols)).toEqual({ r0: 0, c0: 1, r1: 1, c1: 2 })
		expect(cols.rankOf(c2)).toBe(-1)

		deleteCols(doc, sid, 1, 1) // first
		expect(merges(sheet)).toEqual({
			[cellKey(row(0), c3)]: { ...span, startCol: c3, endCol: c3 }
		})
	})

	it('moves frozen to the nearest surviving earlier id, or unfreezes', () => {
		const { doc, sid, sheet, row, col } = setup()
		const r1 = row(1)
		setFrozen(doc, sid, { rowId: row(3), colId: col(0) })
		deleteRows(doc, sid, 2, 2)
		expect(sheet.frozen.get('rowId')).toBe(r1)
		deleteCols(doc, sid, 0, 1)
		expect(sheet.frozen.has('colId')).toBe(false)
	})

	it('shrinks rules whose range end is deleted, drops those deleted whole', () => {
		const { doc, sid, sheet, row, col } = setup()
		const range = (r0: number, r1: number) => idRange(sid, row(r0), col(0), row(r1), col(0))
		const cf = (...ranges: IdRange[]): CondFormatRule => ({
			id: generateRuleId(),
			ranges,
			kind: 'formula',
			f: 'TRUE',
			patch: { bold: true }
		})
		const rules = [
			cf(range(1, 5)),
			cf(range(5, 6)),
			cf(range(6, 6)),
			cf(range(6, 6), range(8, 9))
		]
		const list = (...ranges: IdRange[]): ValidationRule => ({
			ranges,
			type: 'custom',
			f1: 'TRUE'
		})
		const r5 = row(5)
		const r7 = row(7)
		doc.transact(() => {
			sheet.condFormats.push(rules)
			sheet.validations.set('start', list(range(6, 9)))
			sheet.validations.set('dead', list(range(6, 6)))
		})
		const [a, b, , d] = rules
		const end = row(9)
		deleteRows(doc, sid, 6, 1)
		expect(sheet.condFormats.toArray()).toEqual([
			a,
			{ ...b, ranges: [{ ...b.ranges[0], r1: r5 }] },
			{ ...d, ranges: [d.ranges[1]] }
		])
		expect(sheet.validations.toJSON()).toEqual({
			start: list({ ...range(0, 0), r0: r7, r1: end })
		})
		const before = sheet.condFormats.toArray()
		deleteRows(doc, sid, 3, 1) // interior
		expect(sheet.condFormats.toArray()).toEqual(before)
	})
})

describe('healOnLoad (§8 sweep)', () => {
	it('deletes duplicate and dangling sheetOrder entries', () => {
		const { doc, sid } = setup()
		const s2 = addSheet(doc, 'Two')
		getWorkbook(doc).sheetOrder.push([sid, toSheetId('missingsheet'), s2])
		healOnLoad(doc)
		expect(getWorkbook(doc).sheetOrder.toArray()).toEqual([sid, s2])
	})

	/** Two writers each give the same new document its first sheet, then sync */
	function racedPair(fill?: (doc: Y.Doc, sid: SheetId) => void) {
		const a = new Y.Doc()
		const b = new Y.Doc()
		ensureWorkbook(a, 'en')
		ensureWorkbook(b, 'en')
		for (const d of [a, b]) {
			const sid = readSheetOrder(d)[0]
			fill?.(d, sid)
		}
		Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
		return [a, b]
	}

	it('drops a blank duplicate first sheet, the same one on every peer', () => {
		const [a, b] = racedPair()
		expect(readSheetOrder(a)).toHaveLength(2)
		for (const d of [a, b]) healOnLoad(d)
		expect(readSheetOrder(a)).toHaveLength(2) // the local copy may be stale
		for (const d of [a, b]) healOnLoad(d, { dropBlank: true })
		const order = readSheetOrder(a)
		expect(order).toHaveLength(1)
		expect(readSheetOrder(b)).toEqual(order)
		expect(getWorkbook(a).sheets.size).toBe(1)
		expect(getSheet(a, order[0])?.name.toString()).toBe('Sheet1')
	})

	it('keeps the duplicate that has content, and both when both have', () => {
		const put = (doc: Y.Doc, sid: SheetId) => {
			const ax = readSheetAxis(sheetOf(doc, sid))
			setCells(doc, sid, [
				{ row: ax.rows.idAt(0) as RowId, col: ax.cols.idAt(0) as ColId, input: { v: 1 } }
			])
		}
		const [a] = racedPair(put)
		healOnLoad(a, { dropBlank: true })
		expect(readSheetOrder(a)).toHaveLength(2)

		let filled: SheetId | undefined
		const [c, d] = racedPair((doc, sid) => {
			if (!filled) {
				filled = sid
				put(doc, sid)
			}
		})
		healOnLoad(c, { dropBlank: true })
		healOnLoad(d, { dropBlank: true })
		expect(readSheetOrder(c)).toEqual([filled])
		expect(readSheetOrder(d)).toEqual([filled])
	})

	it.each<[string, (doc: Y.Doc, sid: SheetId, sh: Sheet) => void]>([
		[
			'a hyperlink',
			(_d, _s, sh) =>
				sh.hyperlinks.set(cellKey(sh.rowOrder.get(0), sh.colOrder.get(0)), { url: 'x:' })
		],
		['a size', (_d, _s, sh) => sh.rowHeights.set(sh.rowOrder.get(0), 50)],
		[
			'a named range',
			(d, sid, sh) => {
				const [r, c] = [sh.rowOrder.get(0), sh.colOrder.get(0)]
				const n = { sheetId: sid, r0: r, c0: c, r1: r, c1: c, name: 'N' }
				getWorkbook(d).names.set(generateNameId(), n)
			}
		]
	])('keeps a duplicate that only has %s', (_, fill) => {
		const [a] = racedPair((doc, sid) => fill(doc, sid, sheetOf(doc, sid)))
		healOnLoad(a, { dropBlank: true })
		expect(readSheetOrder(a)).toHaveLength(2)
	})

	it('drops rules with an expression or a text that is no string', () => {
		const { doc, sid, sheet, row, col } = setup()
		const ranges = [idRange(sid, row(0), col(0), row(1), col(0))]
		const good = { ranges, type: 'whole', f1: '1', error: { style: 'stop' } } as ValidationRule
		const bad = [{ f1: 5 }, { f2: null }, { error: { style: 'stop', text: 5 } }]
		doc.transact(() => {
			sheet.validations.set('good' as never, good)
			for (const [i, b] of bad.entries()) {
				sheet.validations.set(`bad${i}` as never, { ...good, ...b } as never)
			}
			sheet.condFormats.push([
				{ id: 'cf', ranges, kind: 'value', op: 'gt', a: 5, patch: {} } as never
			])
		})
		healOnLoad(doc)
		expect([...sheet.validations.keys()]).toEqual(['good'])
		expect(sheet.condFormats.length).toBe(0)
	})

	it('drops dangling entries, bad merges and the later of two overlapping merges', () => {
		const { doc, sheet, row, col } = setup()
		const [deadRow] = generateRowIds(1)
		const [deadCol] = generateColIds(1)
		const r = (i: number) => row(i)
		const c = (i: number) => col(i)
		const m = (r0: number, c0: number, r1: number, c1: number): MergeInfo => ({
			startRow: r(r0),
			startCol: c(c0),
			endRow: r(r1),
			endCol: c(c1)
		})
		const a = cellKey(r(1), c(1))
		const b = cellKey(r(2), c(2))
		const [first] = [a, b].sort()
		doc.transact(() => {
			sheet.cells.set(deadRow, new Y.Map<CellInput>([[c(0), { v: 1 }]]))
			sheet.cells.get(r(0))?.set(deadCol, { v: 2 })
			sheet.styles.set(cellKey(r(0), deadCol), 'x' as never)
			sheet.rowHeights.set(deadRow, 30)
			sheet.colWidths.set(deadCol, 30)
			sheet.frozen.set('rowId', deadRow)
			sheet.merges.set(a, m(1, 1, 2, 2))
			sheet.merges.set(b, m(2, 2, 3, 3)) // overlaps a
			sheet.merges.set(cellKey(r(10), c(0)), m(12, 0, 10, 1)) // mis-keyed (and inverted)
			sheet.merges.set(cellKey(r(20), c(0)), m(20, 0, 20, 0)) // 1×1
			sheet.merges.set(cellKey(r(30), c(0)), m(32, 0, 30, 1)) // inverted
			sheet.merges.set(cellKey(r(40), c(0)), { ...m(40, 0, 41, 1), endRow: deadRow })
		})
		healOnLoad(doc)
		expect(sheet.cells.has(deadRow)).toBe(false)
		expect(sheet.cells.get(r(0))?.has(deadCol)).toBe(false)
		expect(sheet.styles.size).toBe(0)
		expect(sheet.rowHeights.size).toBe(0)
		expect(sheet.colWidths.size).toBe(0)
		expect(sheet.frozen.size).toBe(0)
		expect(Object.keys(merges(sheet))).toEqual([first])
	})

	it('drops malformed cells and the second copy of a rule', () => {
		const { doc, sid, sheet, row, col, cell } = setup()
		const bad = [5, null, { f: 5 }, { rt: [null] }, {}, { v: null }, { v: 1, f: 2 }]
		const rule: CondFormatRule = {
			id: generateRuleId(),
			ranges: [idRange(sid, row(0), col(0), row(1), col(0))],
			kind: 'formula',
			f: 'TRUE',
			patch: {}
		}
		doc.transact(() => {
			const cells = sheet.cells.get(row(0)) as unknown as Y.Map<unknown>
			bad.forEach((v, c) => {
				cells.set(col(c), v)
			})
			cells.set(col(10), { v: 'ok' })
			cells.set(col(11), { rt: [{ insert: 'x' }] })
			sheet.condFormats.push([rule, { ...rule, stopIfTrue: true }])
		})
		healOnLoad(doc)
		expect(sheet.cells.get(row(0))?.size).toBe(2)
		expect(cell(0, 10)).toEqual({ v: 'ok' })
		expect(sheet.condFormats.toArray()).toEqual([rule])
	})

	it('does not join copies of a rule whose sheet ids only look alike', () => {
		const { doc, sheet, row, col } = setup()
		const on = (id: string) => idRange(toSheetId(id), row(0), col(0), 'dead' as RowId, col(0))
		const rule = { id: generateRuleId(), kind: 'formula', f: 'TRUE', patch: {} } as const
		sheet.condFormats.push([
			{ ...rule, ranges: [on('a'), on('b')] },
			{ ...rule, ranges: [on('a,b')] }
		])
		healOnLoad(doc)
		expect(sheet.condFormats.length).toBe(0)
	})
})

describe('data validation', () => {
	function rules() {
		const { doc, sid, sheet, row, col } = setup()
		const ranges = (...spans: [r0: number, c0: number, r1: number, c1: number][]) =>
			spans.map(([r0, c0, r1, c1]) => idRange(sid, row(r0), col(c0), row(r1), col(c1)))
		const token = (text: string) => {
			const r = formulaFromInput(text, readCodecCtx(doc, sid))
			if ('error' in r) throw new Error(r.error)
			return r.f
		}
		/** Every rule as `ranges: f1` in A1 */
		const shown = () =>
			[...sheet.validations.values()].map((v) => {
				const ax = readSheetAxis(sheet)
				const at = v.ranges.map((r) => {
					const rank = idRangeToRank(r, ax.rows, ax.cols)
					return rank ? formatRangeA1(rank) : '#REF!'
				})
				return `${at.join(' ')}: ${formulaToDisplay(v.f1 ?? '', readCodecCtx(doc, sid))}`
			})
		return { doc, sid, sheet, ranges, token, shown }
	}

	it('a saved rule takes over its cells, and references of the others stay relative', () => {
		const { doc, sid, ranges, token, shown } = rules()
		const undo = createUndo(doc)
		// A1:A10 must not exceed B1 on the first row, B2 on the second, …
		const a = setValidation(doc, sid, undefined, {
			ranges: ranges([0, 0, 9, 0]),
			type: 'whole',
			op: 'le',
			f1: token('B1')
		})
		setValidation(doc, sid, undefined, {
			ranges: ranges([4, 2, 4, 2]),
			type: 'list',
			f1: '"x"'
		})
		expect(shown()).toEqual(['A1:A10: B1', 'C5: "x"'])

		let id = a
		const updates = updatesOf(doc, () => {
			undo.edit({ sheetId: sid, selection: null }, () => {
				// the first two rows of `a`, and all of the list
				id = setValidation(doc, sid, undefined, {
					ranges: ranges([0, 0, 1, 0], [4, 2, 4, 3]),
					type: 'decimal',
					op: 'gt',
					f1: '0'
				})
			})
		})
		expect(updates).toBe(1)
		expect(id).not.toBe(a)
		expect(shown()).toEqual(['A3:A10: B3', 'A1:A2 C5:D5: 0'])
		undo.undo()
		expect(shown().sort()).toEqual(['A1:A10: B1', 'C5: "x"'])
		undo.destroy()
	})

	it('saves over the rule itself, and deletes it', () => {
		const { doc, sid, ranges, shown } = rules()
		const def = { type: 'whole', op: 'gt', f1: '1' } as const
		const id = setValidation(doc, sid, undefined, { ...def, ranges: ranges([0, 0, 3, 0]) })
		const next = { ...def, f1: '2', ranges: ranges([1, 0, 5, 0]) }
		expect(setValidation(doc, sid, id, next)).toBe(id)
		expect(shown()).toEqual(['A2:A6: 2'])
		deleteValidation(doc, sid, id)
		expect(shown()).toEqual([])
	})
})

describe('undo', () => {
	it('undoes a structural edit together with its merge repair', () => {
		const { doc, sid, sheet, row, col, cell } = setup()
		const undo = createUndo(doc)
		const r1 = row(1)
		merge(doc, sid, { r0: 1, c0: 0, r1: 3, c1: 1 })
		setCells(doc, sid, [{ row: r1, col: col(0), input: { v: 'top' } }])
		const before = merges(sheet)
		const order = sheet.rowOrder.toArray()

		undo.edit({ sheetId: sid, selection: null }, () => deleteRows(doc, sid, 1, 1))
		expect(Object.keys(merges(sheet))).toEqual([cellKey(row(1), col(0))])
		undo.undo()
		expect(merges(sheet)).toEqual(before)
		expect(sheet.rowOrder.toArray()).toEqual(order)
		expect(cell(1, 0)).toEqual({ v: 'top' })

		undo.redo()
		expect(sheet.rowOrder.length).toBe(99)
		expect(Object.keys(merges(sheet))).toEqual([cellKey(row(1), col(0))])
		undo.destroy()
	})

	it('tracks only USER_ORIGIN: repair, init and remote edits are not undoable', () => {
		const { doc, sid, row, col, cell } = setup()
		const undo = createUndo(doc)
		doc.transact(
			() => setCells(doc, sid, [{ row: row(0), col: col(0), input: { v: 1 } }]),
			REPAIR_ORIGIN
		)
		expect(undo.canUndo()).toBe(false)

		const remote = new Y.Doc()
		Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc))
		setCells(remote, sid, [{ row: row(1), col: col(0), input: { v: 2 } }])
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(remote), 'remote')
		expect(cell(1, 0)).toEqual({ v: 2 })
		expect(undo.canUndo()).toBe(false)
		undo.destroy()
	})

	it.each(['row', 'col'] as const)(
		'keeps the appended tail, where a peer may have typed (%s)',
		(axis) => {
			const { doc, sid, sheet } = setup()
			const undo = createUndo(doc)
			const peer = new Y.Doc()
			const sync = () => {
				Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(peer)), 'remote')
				Y.applyUpdate(doc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(doc)), 'remote')
			}
			const order = (d: Y.Doc) => {
				const sh = sheetOf(d, sid)
				return (axis === 'row' ? sh.rowOrder : sh.colOrder) as unknown as Y.Array<string>
			}
			const len = order(doc).length
			const at = (d: Y.Doc, i: number) => {
				const sh = sheetOf(d, sid)
				return axis === 'row'
					? { row: sh.rowOrder.get(i), col: sh.colOrder.get(0) }
					: { row: sh.rowOrder.get(0), col: sh.colOrder.get(i) }
			}
			const read = (d: Y.Doc, i: number) => {
				const { row, col } = at(d, i)
				return sheetOf(d, sid).cells.get(row)?.get(col)
			}

			sync()
			const rows = axis === 'row' ? generateRowIds(5) : []
			const cols = axis === 'col' ? generateColIds(5) : []
			const [r0, c0] = [sheet.rowOrder.get(0), sheet.colOrder.get(0)]
			const target = { row: rows[4] ?? r0, col: cols[4] ?? c0 }
			setCells(doc, sid, [{ ...target, input: { v: 'A' } }], { extend: { rows, cols } })
			sync()
			setCells(peer, sid, [{ ...at(peer, len + 2), input: { v: 'B' } }])
			// two rows followed B: the peer added spare ones
			const spares = axis === 'row' ? 48 : 0
			sync()
			undo.undo()
			sync()
			for (const d of [doc, peer]) {
				expect(order(d).length).toBe(len + 5 + spares)
				expect(read(d, len + 2)).toEqual({ v: 'B' })
				expect(read(d, len + 4)).toBeUndefined()
			}
			undo.redo()
			sync()
			expect(read(peer, len + 4)).toEqual({ v: 'A' })

			// deleting an appended line is still undone and redone
			if (axis === 'row') deleteRows(doc, sid, len + 4, 1)
			else deleteCols(doc, sid, len + 4, 1)
			undo.undo()
			expect(read(doc, len + 4)).toEqual({ v: 'A' })
			undo.redo()
			expect(order(doc).length).toBe(len + 4 + spares)
			undo.destroy()
		}
	)

	it('undoing an explicit insert removes the rows', () => {
		const { doc, sid, sheet } = setup()
		const undo = createUndo(doc)
		insertRows(doc, sid, 100, 2)
		undo.undo()
		expect(sheet.rowOrder.length).toBe(100)
		expect(sheet.cells.size).toBe(100)
		undo.destroy()
	})

	it('does not delete styleReg entries', () => {
		const { doc, sid, sheet } = setup()
		const undo = createUndo(doc)
		applyStyle(doc, sid, { r0: 0, c0: 0, r1: 0, c1: 0 }, { bold: true })
		undo.undo()
		expect(sheet.styles.size).toBe(0)
		expect(getWorkbook(doc).styleReg.size).toBe(1)
		undo.destroy()
	})

	it('carries stack-item meta through undo and redo', () => {
		const { doc, sid, row, col } = setup()
		const undo = createUndo<string>(doc)
		let changes = 0
		const off = undo.onStackChange(() => {
			changes++
		})
		const meta = { sheetId: sid, selection: 'A1' }
		undo.edit(meta, () => setCells(doc, sid, [{ row: row(0), col: col(0), input: { v: 1 } }]))
		expect(undo.undo()).toEqual(meta)
		expect(undo.canRedo()).toBe(true)
		expect(undo.redo()).toEqual(meta)
		expect(undo.undo()).toEqual(meta)
		expect(undo.redo()).toEqual(meta)
		expect(changes).toBeGreaterThan(0)
		off()
		expect(undo.redo()).toBeNull()
		undo.destroy()
	})
})

describe('observeWorkbook', () => {
	function record(doc: Y.Doc) {
		const log: { cs: ChangeSet; origin: unknown; local: boolean }[] = []
		const off = observeWorkbook(doc, (cs, origin, local) => {
			log.push({ cs, origin, local })
		})
		return { log, off }
	}

	it('reports cell, style and axis changes of local edits', () => {
		const { doc, sid, row, col } = setup()
		const { log, off } = record(doc)
		setCells(doc, sid, [{ row: row(0), col: col(1), input: { v: 1 } }])
		expect(log).toHaveLength(1)
		expect(log[0].origin).toBe(USER_ORIGIN)
		expect(log[0].local).toBe(true)
		const s = log[0].cs.sheets.get(sid)
		expect([...(s?.cells ?? [])]).toEqual([cellKey(row(0), col(1))])
		expect(s?.axis).toEqual({ rows: false, cols: false })

		applyStyle(doc, sid, { r0: 0, c0: 0, r1: 0, c1: 0 }, { bold: true })
		expect([...(log[1].cs.sheets.get(sid)?.styles ?? [])]).toEqual([cellKey(row(0), col(0))])
		expect(log[1].cs.workbook.styles).toBe(true)

		deleteRows(doc, sid, 5, 1)
		expect(log[2].cs.sheets.get(sid)?.axis.rows).toBe(true)

		merge(doc, sid, { r0: 0, c0: 0, r1: 1, c1: 1 })
		expect(log[3].cs.sheets.get(sid)?.ranges).toBe(true)

		renameSheet(doc, sid, 'X')
		expect(log[4].cs.sheets.get(sid)?.meta).toBe(true)

		const s2 = addSheet(doc, 'Two')
		expect(log[5].cs.workbook.order).toBe(true)
		expect(log[5].cs.sheets.get(s2)?.meta).toBe(true)

		off()
		setCells(doc, sid, [{ row: row(0), col: col(1), input: { v: 2 } }])
		expect(log).toHaveLength(6)
	})

	it('flags remote transactions as not local', () => {
		const { doc, sid, row, col } = setup()
		const remote = new Y.Doc()
		Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc))
		const { log } = record(remote)
		const sv = Y.encodeStateVector(remote)
		setCells(doc, sid, [{ row: row(2), col: col(2), input: { v: 1 } }])
		Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc, sv), 'remote')
		expect(log).toHaveLength(1)
		expect(log[0].local).toBe(false)
		expect(log[0].origin).toBe('remote')
		expect([...(log[0].cs.sheets.get(sid)?.cells ?? [])]).toEqual([cellKey(row(2), col(2))])
	})

	it('reports a column width as sizes, not axis', () => {
		const { doc, sid, col } = setup()
		const { log } = record(doc)
		setColWidth(doc, sid, [col(1)], 120)
		const s = log[0].cs.sheets.get(sid)
		expect(s?.sizes).toBe(true)
		expect(s?.axis).toEqual({ rows: false, cols: false })
	})

	it('names the rows that came and went, for a peer and on undo too', () => {
		const { doc, sid, sheet, row, col } = setup()
		const remote = new Y.Doc()
		Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc))
		const undo = createUndo(doc)
		const own = record(doc).log
		const peer = record(remote).log
		const last = (log: typeof own) => log[log.length - 1].cs.sheets.get(sid)?.rows
		const step = (fn: () => void) => {
			fn()
			Y.applyUpdate(remote, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(remote)))
			expect(last(peer)).toEqual(last(own))
			return last(own)
		}
		const none = new Set<RowId>()

		// out of the middle of one Yjs item
		const gone = new Set([row(5), row(6)])
		expect(step(() => deleteRows(doc, sid, 5, 2))).toEqual({ added: none, removed: gone })
		expect(step(() => undo.undo())).toEqual({ added: gone, removed: none })
		let ids: RowId[] = []
		const insert = () => {
			ids = insertRows(doc, sid, 3, 2)
		}
		expect(step(insert)).toEqual({ added: new Set(ids), removed: none })
		expect(step(() => undo.undo())).toEqual({ added: none, removed: new Set(ids) })
		// the cells of a row as a whole, its place unchanged
		const replace = () => {
			sheet.cells.set(row(2), new Y.Map<CellInput>([[col(0), { v: 1 }]]))
		}
		expect(step(replace)).toEqual({ added: new Set([row(2)]), removed: none })
		undo.destroy()
	})

	it('hiding is a flag of its own', () => {
		const { doc, sid, row, col } = setup()
		const { log } = record(doc)
		setHidden(doc, sid, 'row', [row(1)], true)
		setHidden(doc, sid, 'col', [col(1)], true)
		setHidden(doc, sid, 'row', [row(1)], false)
		expect(log).toHaveLength(3)
		for (const { cs } of log) {
			const s = cs.sheets.get(sid)
			expect(s?.hidden).toBe(true)
			expect(s?.axis).toEqual({ rows: false, cols: false })
			expect(s?.ranges).toBe(false)
		}
	})

	it('a column change leaves the rows unknown, in either order', () => {
		const { doc, sid } = setup()
		const { log } = record(doc)
		doc.transact(() => {
			deleteRows(doc, sid, 5, 1)
			deleteCols(doc, sid, 1, 1)
		})
		doc.transact(() => {
			deleteCols(doc, sid, 1, 1)
			insertRows(doc, sid, 5, 1)
		})
		expect(log).toHaveLength(2)
		for (const { cs } of log) {
			expect(cs.sheets.get(sid)?.axis).toEqual({ rows: true, cols: true })
			expect(cs.sheets.get(sid)?.rows).toBeNull()
		}
	})
})

it('moveRange writes nothing when the target has no ids', () => {
	const { doc, sid, row, col, cell } = setup()
	setCells(doc, sid, [{ row: row(0), col: col(0), input: { v: 1 } }])
	const from = { r0: 0, c0: 0, r1: 0, c1: 0 }
	const move = (to: { r: number; c: number }) => moveRange(doc, sid, from, to, (f) => f)
	expect(updatesOf(doc, () => move({ r: 200, c: 0 }))).toBe(0)
	expect(updatesOf(doc, () => move({ r: 0, c: 200 }))).toBe(0)
	expect(cell(0, 0)).toEqual({ v: 1 })
})

describe('sheet names', () => {
	it('concurrent renames settle on one name, never a concatenation', () => {
		const { doc: a, sid } = setup()
		const b = new Y.Doc()
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
		renameSheet(a, sid, 'Alpha')
		renameSheet(b, sid, 'Beta')
		Y.applyUpdate(a, Y.encodeStateAsUpdate(b))
		Y.applyUpdate(b, Y.encodeStateAsUpdate(a))
		const name = sheetOf(a, sid).name
		expect(['Alpha', 'Beta']).toContain(name)
		expect(sheetOf(b, sid).name).toBe(name)
	})

	it('are plain strings: a sheet with a Y.Text name is malformed', () => {
		const { doc, sid } = setup()
		getWorkbook(doc).sheets.get(sid)?.set('name', new Y.Text('Old'))
		expect(getSheet(doc, sid)).toBeNull()
	})
})

// vim: ts=4
