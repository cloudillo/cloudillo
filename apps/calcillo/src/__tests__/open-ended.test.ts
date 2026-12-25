// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Ranges that run to the end of the sheet: whatever makes one, it adds no rows to the document,
// takes in the rows added later and survives the loss of its first row.

import * as Y from 'yjs'

import { ensureWorkbook, getSheet, readCodecCtx } from '../crdt/doc'
import {
	addCFRule,
	addName,
	addSheet,
	deleteRows,
	insertRows,
	setValidation
} from '../crdt/mutations'
import { healOnLoad } from '../crdt/repair'
import type { Selection } from '../grid/selection'
import { openEnds, toIdRange } from '../grid/sheet-range'
import { ROW_TAIL } from '../grid/viewport'
import { makePayload, moveCells, pasteData, pastePayload } from '../io/clipboard'
import { exportXlsx } from '../io/xlsx-export'
import { importXlsx } from '../io/xlsx-import'
import { parseXlsx } from '../io/xlsx-parse'
import { formatRangeA1 } from '../model/a1'
import { END_ROW, type SheetId } from '../model/ids'
import type { RankRange } from '../model/range'
import { blankDraft as blankFormat, ruleOf as formatOf } from '../ui/cond-format'
import { parseRangeText } from '../ui/names'
import { blankDraft as blankValidation, ruleOf as validationOf } from '../ui/validation'
import { cut, openSheet } from './helpers'

function open(doc?: Y.Doc) {
	const { yDoc, s, sheet, ids: at, formula: text } = openSheet({ yDoc: doc })
	const rowOrder = () => getSheet(yDoc, sheet)?.rowOrder.toArray() ?? []
	/** Without the spare rows that a write near the end adds: the cases count rows */
	const put = (r: number, c: number, text: string, validate = false) => {
		const rows = rowOrder().length
		const out = s.commitInput(sheet, r, c, text, { validate })
		const spare = rowOrder().length - rows
		if (spare > 0) deleteRows(yDoc, sheet, rows, spare)
		return out
	}
	const lengths = () => [rowOrder().length, getSheet(yDoc, sheet)?.colOrder.length]
	/** What `read` gives while the cell holds `value` */
	const during = <R>(r: number, c: number, value: string, read: () => R): R => {
		const old = text(r, c)
		put(r, c, value)
		const out = read()
		put(r, c, old)
		return out
	}
	return { yDoc, s, sheet, at, put, text, rowOrder, lengths, during }
}
type Opened = ReturnType<typeof open>

const select = (sheet: SheetId, g: RankRange): Selection => ({
	sheet,
	active: { r: g.r0, c: g.c0 },
	ranges: [g],
	anchor: { r: g.r0, c: g.c0 }
})
const cell = (r: number, c: number): RankRange => ({ r0: r, c0: c, r1: r, c1: c })
/** Column A as the grid selects it, the virtual tail included */
const COLUMN_A: RankRange = { r0: 0, c0: 0, r1: 100 + ROW_TAIL - 1, c1: 0 }

interface Form {
	typed: string
	/** Rank of its first row */
	first: number
	/** As a formula prints it: at first, pasted one row and column on, moved to column C */
	printed: string
	pasted: string
	moved: string
}

const FORMS: Form[] = [
	{ typed: 'A:A', first: 0, printed: 'A:A', pasted: 'B:B', moved: 'C:C' },
	{
		typed: 'A5:A1048576',
		first: 4,
		printed: 'A5:A1048576',
		pasted: 'B6:B1048576',
		moved: 'C5:C1048576'
	}
]

/** The form as a selection or a text field gives it; those take no `A:A`, a selected column does */
function picked(t: Opened, form: Form) {
	const r =
		form.typed === 'A:A'
			? openEnds(t.s, { sheetId: t.sheet, range: COLUMN_A })
			: parseRangeText(t.s, form.typed, t.sheet)
	const ids = r && toIdRange(t.s, r)
	if (!r || !ids) throw new Error('no range')
	return { ids, text: formatRangeA1(r.range) }
}

/** Does the range hold the cell in this row? */
type Covers = (r: number) => boolean

/** Of the range in the SUM at the cell; it follows that cell when rows go */
function summed(t: Opened, r: number, c: number, col = 0): Covers {
	const { row, col: colId } = t.at(r, c)
	const sum = () => Number(t.s.value(t.sheet, row, colId))
	return (at) => {
		const before = sum()
		return t.during(at, col, '1000', sum) - before > 900
	}
}

/** Of a conditional format on the values above 0 */
const formatted =
	(t: Opened): Covers =>
	(r) =>
		t.during(r, 0, '1000', () => {
			const { row, col } = t.at(r, 0)
			return t.s.condFormat(t.sheet, row, col) !== undefined
		})

/** Of a validation that takes whole numbers above 0 */
const validated =
	(t: Opened): Covers =>
	(r) =>
		t.during(r, 0, '', () => t.put(r, 0, '-5', true).error !== undefined)

function addFormat(t: Opened, form: Form): void {
	const ctx = readCodecCtx(t.yDoc, t.sheet)
	const r = formatOf(blankFormat(picked(t, form).text, ctx), t.s, t.sheet, ctx)
	if ('error' in r) throw new Error(r.error)
	addCFRule(t.yDoc, t.sheet, r.rule)
}

function addValidation(t: Opened, form: Form): void {
	const ctx = readCodecCtx(t.yDoc, t.sheet)
	const draft = { ...blankValidation(picked(t, form).text, ctx), op: 'gt', a: '0' } as const
	const r = validationOf({ ...draft, type: 'whole' }, t.s, t.sheet, ctx)
	if ('error' in r) throw new Error(r.error)
	setValidation(t.yDoc, t.sheet, undefined, r.rule)
}

interface Result {
	/** Default: the document it started from */
	t?: Opened
	/** Rank of the range's first row, when it moved */
	first?: number
	covers: Covers[]
	/** A formula with the range: its cell and text, which stays as it is throughout */
	formula?: { r: number; c: number; text: string }
}

const FEATURES: Record<string, (t: Opened, form: Form) => Result | Promise<Result>> = {
	typing: (t, form) => {
		t.put(10, 5, `=SUM(${form.typed})`)
		return {
			covers: [summed(t, 10, 5)],
			formula: { r: 10, c: 5, text: `=SUM(${form.printed})` }
		}
	},
	'paste with a shift': (t, form) => {
		t.put(10, 5, `=SUM(${form.typed})`)
		const { payload } = makePayload(t.s, t.sheet, cell(10, 5))
		pastePayload(t.s, t.sheet, select(t.sheet, cell(11, 6)), payload)
		return {
			// rows of a whole column do not shift
			first: form.first && form.first + 1,
			covers: [summed(t, 11, 6, 1)],
			formula: { r: 11, c: 6, text: `=SUM(${form.pasted})` }
		}
	},
	'cut and paste of the column': (t, form) => {
		t.put(99, 0, '1')
		t.put(10, 5, `=SUM(${form.typed})`)
		pasteData(t.s, t.sheet, select(t.sheet, cell(0, 2)), cut(t.s, t.sheet, COLUMN_A))
		expect(t.text(99, 2)).toBe('1')
		return {
			covers: [summed(t, 10, 5, 2)],
			formula: { r: 10, c: 5, text: `=SUM(${form.moved})` }
		}
	},
	'drag move of the column': (t, form) => {
		t.put(99, 0, '1')
		t.put(10, 5, `=SUM(${form.typed})`)
		moveCells(t.s, t.sheet, select(t.sheet, COLUMN_A), COLUMN_A, { r: 0, c: 2 })
		expect(t.text(99, 2)).toBe('1')
		return {
			covers: [summed(t, 10, 5, 2)],
			formula: { r: 10, c: 5, text: `=SUM(${form.moved})` }
		}
	},
	'named range': (t, form) => {
		addName(t.yDoc, 'Total', picked(t, form).ids)
		t.put(10, 5, '=SUM(Total)')
		return { covers: [summed(t, 10, 5)], formula: { r: 10, c: 5, text: '=SUM(Total)' } }
	},
	'conditional format': (t, form) => {
		addFormat(t, form)
		return { covers: [formatted(t)] }
	},
	validation: (t, form) => {
		addValidation(t, form)
		return { covers: [validated(t)] }
	},
	// One validation only: ExcelJS reads them cell by cell, and two such columns pass the import's cap
	'xlsx export and import': async (t, form) => {
		t.put(10, 5, `=SUM(${form.typed})`)
		addName(t.yDoc, 'Total', picked(t, form).ids)
		t.put(11, 5, '=SUM(Total)')
		addFormat(t, form)
		addValidation(t, form)
		const file = await (await exportXlsx(t.s)).arrayBuffer()
		const yDoc = new Y.Doc()
		ensureWorkbook(yDoc, 'en')
		const opts = { locale: 'en', parse: parseXlsx }
		expect(await importXlsx(yDoc, file, opts)).toEqual({ warnings: [] })
		const n = open(yDoc)
		return {
			t: n,
			covers: [summed(n, 10, 5), summed(n, 11, 5), formatted(n), validated(n)],
			formula: { r: 10, c: 5, text: `=SUM(${form.printed})` }
		}
	}
}

describe.each(FORMS)('$typed', (form) => {
	it.each(Object.keys(FEATURES))(
		'%s',
		async (name) => {
			const start = open()
			expect(start.lengths()).toEqual([100, 26])
			const {
				t = start,
				first = form.first,
				covers,
				formula
			} = await FEATURES[name](start, form)
			const at = (r: number) => covers.map((f) => f(r))
			const all = covers.map(() => true)
			const none = covers.map(() => false)
			/** `up`: rows deleted above the formula */
			const check = (last: number, up = 0) => {
				if (formula) expect(t.text(formula.r - up, formula.c)).toBe(formula.text)
				if (first > 0) expect(at(first - 1)).toEqual(none)
				expect([first, last].map(at)).toEqual([all, all])
			}

			expect(t.lengths()).toEqual([100, 26])
			check(99)

			insertRows(t.yDoc, t.sheet, 100, 50)
			check(149)
			expect(at(100)).toEqual(all)

			// the row after the first one takes its place
			deleteRows(t.yDoc, t.sheet, first, 1)
			check(148, 1)
			expect(t.lengths()).toEqual([149, 26])
		},
		60_000
	)
})

it('a single reference to the last possible row is #REF!', () => {
	const t = open()
	t.put(10, 5, '=A1048576')
	const { row, col } = t.at(10, 5)
	expect(t.s.display(t.sheet, row, col).text).toBe('#REF!')
	expect(JSON.stringify(t.s.input(t.sheet, row, col))).not.toContain(END_ROW)
	expect(t.lengths()).toEqual([100, 26])
})

it.each(FORMS)('typing $typed and undoing it leave the rows alone', ({ typed }) => {
	const t = open()
	const before = t.rowOrder()
	t.put(10, 5, `=SUM(${typed})`)
	// undo keeps rows that were added at the end, so there must be none to begin with
	expect(t.rowOrder()).toEqual(before)
	t.s.undo.undo()
	expect(t.text(10, 5)).toBe('')
	expect(t.rowOrder()).toEqual(before)
})

it.each(FORMS)('$typed takes in the rows two peers append at the same time', (form) => {
	const a = open()
	a.put(10, 5, `=SUM(${form.typed})`)
	addFormat(a, form)
	const docB = new Y.Doc()
	Y.applyUpdate(docB, Y.encodeStateAsUpdate(a.yDoc))
	const b = open(docB)
	const exchange = () => {
		const [ua, ub] = [a, b].map((t) => Y.encodeStateAsUpdate(t.yDoc))
		Y.applyUpdate(b.yDoc, ua)
		Y.applyUpdate(a.yDoc, ub)
	}

	for (const t of [a, b]) {
		insertRows(t.yDoc, t.sheet, 100, 50)
		t.put(149, 0, '1')
	}
	exchange()
	for (const t of [a, b]) healOnLoad(t.yDoc)
	exchange()

	expect(a.yDoc.toJSON()).toEqual(b.yDoc.toJSON())
	for (const t of [a, b]) {
		expect(t.lengths()).toEqual([200, 26])
		const { row, col } = t.at(10, 5)
		expect(t.s.value(t.sheet, row, col)).toBe(2)
		for (const covers of [summed(t, 10, 5), formatted(t)]) {
			expect([100, 150, 199].map(covers)).toEqual([true, true, true])
		}
	}
})

it('*IFS take whole columns of sheets with different row counts', () => {
	const t = open()
	const long = addSheet(t.yDoc, 'Long')
	insertRows(t.yDoc, long, 100, 100)
	t.put(1, 0, 'x')
	t.put(2, 0, 'y')
	for (const [r, v] of [
		[1, '5'],
		[2, '7'],
		[150, '11']
	] as const) {
		t.s.commitInput(long, r, 1, v)
	}
	const calc = (f: string) => {
		t.put(20, 5, f)
		const { row, col } = t.at(20, 5)
		return t.s.value(t.sheet, row, col)
	}
	expect(calc('=SUMIFS(Long!B:B,Sheet1!A:A,"x")')).toBe(5)
	// row 151 is past the end of Sheet1: a blank there matches
	expect(calc('=SUMIFS(Long!B:B,Sheet1!A:A,"<>x")')).toBe(18)
	expect(calc('=SUMIFS(Long!B:B,Sheet1!A:A,"")')).toBe(11)
	expect(calc('=COUNTIFS(Sheet1!A:A,"",Long!B:B,">0")')).toBe(1)
	expect(calc('=COUNTIFS(Long!B:B,">0",Sheet1!A:A,"")')).toBe(1)
	expect(calc('=MAXIFS(Long!B:B,Sheet1!A:A,"<>")')).toBe(7)
	expect(calc('=SUMIFS(B1:B4,A1:A3,"x")')).toEqual({ err: '#VALUE!' })
	expect(calc('=SUMIFS(Long!B:B,Sheet1!A2:A1048576,"x")')).toEqual({ err: '#VALUE!' })
})

// vim: ts=4
