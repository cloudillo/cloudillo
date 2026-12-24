// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getWorkbook } from '../crdt/doc'
import { addName, deleteName, renameName, updateNameRange } from '../crdt/mutations'
import { openEnds, toIdRange } from '../grid/sheet-range'
import { MAX_COLS, MAX_ROWS } from '../model/axis'
import { END_COL, END_ROW, type NameId, START_COL, START_ROW } from '../model/ids'
import { checkName, findNameId, nameRangeText, parseRangeText, resolveNameBox } from '../ui/names'
import { openSheet } from './helpers'

function setup() {
	const { yDoc, s, sheet, put, show, formula } = openSheet()
	const idRange = (text: string) => {
		const p = parseRangeText(s, text, sheet)
		const r = p && toIdRange(s, p)
		if (!r) throw new Error(`bad range ${text}`)
		return r
	}
	return { yDoc, s, sheet, put, show, formula, idRange }
}

describe('checkName', () => {
	it('accepts Excel-style names and rejects the rest', () => {
		const { yDoc } = setup()
		expect(checkName(yDoc, 'Total')).toBeNull()
		expect(checkName(yDoc, '_tax.rate2')).toBeNull()
		expect(checkName(yDoc, 'Árak')).toBeNull()
		expect(checkName(yDoc, '  ')).toBe('empty')
		expect(checkName(yDoc, 'two words')).toBe('syntax')
		expect(checkName(yDoc, '1st')).toBe('syntax')
		expect(checkName(yDoc, 'a-b')).toBe('syntax')
		expect(checkName(yDoc, 'true')).toBe('syntax')
		expect(checkName(yDoc, 'B3')).toBe('reference')
		expect(checkName(yDoc, 'xfd10')).toBe('reference')
		expect(checkName(yDoc, 'R1C1')).toBe('reference')
		expect(checkName(yDoc, 'rc')).toBe('reference')
		expect(checkName(yDoc, 'C')).toBe('reference')
		expect(checkName(yDoc, 'Rate')).toBeNull()
	})

	it('is case-insensitively unique, ignoring the renamed id', () => {
		const { yDoc, idRange } = setup()
		const id = addName(yDoc, 'Total', idRange('A1'))
		expect(checkName(yDoc, 'TOTAL')).toBe('taken')
		expect(checkName(yDoc, 'total', id)).toBeNull()
		expect(findNameId(yDoc, 'tOtAl')).toBe(id)
	})
})

describe('name mutations', () => {
	it('add / rename / update range / delete', () => {
		const { yDoc, s, sheet, idRange } = setup()
		const id = addName(yDoc, 'Data', idRange('A1:B3'))
		const names = getWorkbook(yDoc).names
		expect(names.get(id)).toMatchObject({ sheetId: sheet, name: 'Data' })
		expect(nameRangeText(s, names.get(id)!)).toBe('Sheet1!A1:B3')

		// a stored description (an old document can have one) survives the edits
		names.set(id, { ...names.get(id)!, desc: 'raw' })
		renameName(yDoc, id, 'Raw')
		updateNameRange(yDoc, id, idRange('C2:D4'))
		expect(names.get(id)).toMatchObject({ name: 'Raw', desc: 'raw' })
		expect(nameRangeText(s, names.get(id)!)).toBe('Sheet1!C2:D4')
		expect(resolveNameBox(s, 'raw', sheet)).toEqual({
			sheetId: sheet,
			range: { r0: 1, c0: 2, r1: 3, c1: 3 }
		})

		deleteName(yDoc, id)
		expect(names.has(id)).toBe(false)
		// unknown ids are no-ops
		renameName(yDoc, id, 'X')
		expect(names.size).toBe(0)
	})

	it('is undoable as one step', () => {
		const { yDoc, s, idRange } = setup()
		addName(yDoc, 'N', idRange('A1'))
		expect(getWorkbook(yDoc).names.size).toBe(1)
		s.undo.undo()
		expect(getWorkbook(yDoc).names.size).toBe(0)
	})
})

describe('names in formulas', () => {
	it('evaluates, survives rename, goes #REF! on delete', () => {
		const { yDoc, put, show, formula, idRange } = setup()
		put(0, 0, '2')
		put(1, 0, '3')
		const id: NameId = addName(yDoc, 'Vals', idRange('A1:A2'))
		put(0, 1, '=SUM(vals)')
		expect(show(0, 1)).toBe('5')
		expect(formula(0, 1)).toBe('=SUM(Vals)')

		renameName(yDoc, id, 'Amounts')
		expect(formula(0, 1)).toBe('=SUM(Amounts)')
		expect(show(0, 1)).toBe('5')

		deleteName(yDoc, id)
		expect(show(0, 1)).toBe('#REF!')
		expect(formula(0, 1)).toBe('=SUM(#REF!)')
	})
})

describe('openEnds', () => {
	it('ends whole lines at the last possible row and column', () => {
		const { s, sheet } = setup()
		const at = (r0: number, c0: number, r1: number, c1: number) => ({
			sheetId: sheet,
			range: { r0, c0, r1, c1 }
		})
		const col = openEnds(s, at(0, 1, 5000, 1))
		expect(col).toEqual(at(0, 1, MAX_ROWS - 1, 1))
		expect(toIdRange(s, col)).toMatchObject({ r0: START_ROW, r1: END_ROW })
		const row = openEnds(s, at(3, 0, 3, 500))
		expect(row).toEqual(at(3, 0, 3, MAX_COLS - 1))
		expect(toIdRange(s, row)).toMatchObject({ c0: START_COL, c1: END_COL })
		// short of the end of the virtual tail: the last existing line
		expect(openEnds(s, at(0, 1, 120, 1))).toEqual(at(0, 1, 99, 1))
		expect(toIdRange(s, openEnds(s, at(100, 0, 120, 0)))).toBeNull()
		expect(toIdRange(s, at(0, 1, 5000, 1))).toBeNull()
	})
})

describe('resolveNameBox', () => {
	it('falls back to A1 text, incl. quoted sheet names', () => {
		const { s, sheet } = setup()
		expect(resolveNameBox(s, 'b2:a1', sheet)).toEqual({
			sheetId: sheet,
			range: { r0: 0, c0: 0, r1: 1, c1: 1 }
		})
		expect(resolveNameBox(s, "'sheet1'!C3", sheet)?.range).toEqual({
			r0: 2,
			c0: 2,
			r1: 2,
			c1: 2
		})
		expect(resolveNameBox(s, 'Nope!A1', sheet)).toBeNull()
		expect(resolveNameBox(s, 'unknown', sheet)).toBeNull()
	})
})

// vim: ts=4
