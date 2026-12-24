// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Every structural operation on every kind of reference: in a cell formula, in the formula of a
// conditional format and of a validation, and as the range of both. A new operation gets a row in
// `OPS`. The results are written out by hand; a reference that a row leaves out stays as in `SAME`.

import * as Y from 'yjs'

import { getSheet, readCodecCtx, readCondFormats, readNames, readValidations } from '../crdt/doc'
import {
	addCFRule,
	addName,
	addSheet,
	deleteCols,
	deleteRows,
	duplicateSheet,
	insertCols,
	insertRows,
	renameSheet,
	setValidation
} from '../crdt/mutations'
import { applyFill, fillTarget } from '../grid/fill'
import { rangeSel } from '../grid/sheet-layout'
import { COL_TAIL, ROW_TAIL } from '../grid/viewport'
import { moveCells } from '../io/clipboard'
import { parseCellA1 } from '../model/a1'
import { MAX_COLS, MAX_ROWS } from '../model/axis'
import { generateRuleId, type SheetId } from '../model/ids'
import { type IdRange, type RankRange, rankRangeToId } from '../model/range'
import { formulaOut, rangesText } from '../ui/cond-format'
import { nameRangeText } from '../ui/names'
import { sortRows } from '../ui/sort'
import { openSheet } from './helpers'

/**
 * Each reference `x` as `=SUM(x)`: its text and value before the operation. A1:C6 holds 1 to 6 in A,
 * ten times that in B, a hundred times in C, so a sum tells its cells. `Area` is A2:A4, and shows as
 * the range of the name
 */
const SAME = {
	A3: 'A3 = 3',
	$A$3: '$A$3 = 3',
	'Sheet1!A3': 'Sheet1!A3 = 3',
	'A2:A4': 'A2:A4 = 9',
	Area: 'Sheet1!A2:A4 = 9',
	'A:A': 'A:A = 21',
	'3:3': '3:3 = 333',
	'B2:C4': 'B2:C4 = 990',
	'A3:A1048576': 'A3:A1048576 = 18'
}
type Refs = typeof SAME
const REFS = Object.keys(SAME) as (keyof Refs)[]

/**
 * The same as the range of a rule, which has no `$`, sheet or name. Whole lines print in full. Ranges
 * of one rule are separated by a comma, rules by a bar; no rule is an empty text
 */
const SAME_RANGES = {
	A3: 'A3',
	'A2:A4': 'A2:A4',
	'A:A': 'A1:A1048576',
	'3:3': 'A3:XFD3',
	'B2:C4': 'B2:C4',
	'A3:A1048576': 'A3:A1048576'
}
type Ranges = typeof SAME_RANGES
const RANGES: Record<keyof Ranges, RankRange> = {
	A3: { r0: 2, c0: 0, r1: 2, c1: 0 },
	'A2:A4': { r0: 1, c0: 0, r1: 3, c1: 0 },
	'A:A': { r0: 0, c0: 0, r1: MAX_ROWS - 1, c1: 0 },
	'3:3': { r0: 2, c0: 0, r1: 2, c1: MAX_COLS - 1 },
	'B2:C4': { r0: 1, c0: 1, r1: 3, c1: 2 },
	'A3:A1048576': { r0: 2, c0: 0, r1: MAX_ROWS - 1, c1: 0 }
}
const RANGE_NAMES = Object.keys(RANGES) as (keyof Ranges)[]

const REF_ERROR = '#REF! = #REF!'

/** The formula of the i-th reference is in J11, J13, …: outside all of them, with room around it */
const HOST = { row: (i: number) => 10 + 2 * i, col: 9 }

function setup() {
	const t = openSheet()
	const { yDoc, s, sheet, ids, put } = t
	for (let r = 0; r < 6; r++) {
		for (let c = 0; c < 3; c++) put(r, c, String((r + 1) * 10 ** c))
	}
	const live = (id: SheetId = sheet) => {
		const sh = getSheet(yDoc, id)
		if (!sh) throw new Error('no sheet')
		return sh
	}
	const idRange = (g: RankRange): IdRange => {
		const ax = s.axis(sheet)
		const r = ax && rankRangeToId(sheet, g, ax.rows, ax.cols)
		if (!r) throw new Error('no range')
		return r
	}
	/** A conditional format and a validation; not `setValidation`, which keeps their cells apart */
	const addRules = (expr: string, range: IdRange) => {
		addCFRule(yDoc, sheet, { kind: 'formula', f: expr, ranges: [range], patch: { bold: true } })
		live().validations.set(generateRuleId(), { ranges: [range], type: 'custom', f1: expr })
	}

	addName(yDoc, 'Area', idRange(RANGES['A2:A4']))
	const hosts = REFS.map((ref, i) => {
		const [r, c] = [HOST.row(i), HOST.col]
		put(r, c, `=SUM(${ref})`)
		const at = ids(r, c)
		const input = s.input(sheet, at.row, at.col)
		if (!input || !('f' in input)) throw new Error(`no formula ${ref}`)
		// a rule on the same cell, so its references mean the same
		addRules(input.f.replace(/^=/, ''), idRange({ r0: r, c0: c, r1: r, c1: c }))
		return at
	})
	// a constant expression tells the rules apart, also after a split
	RANGE_NAMES.forEach((name, i) => {
		addRules(String(i), idRange(RANGES[name]))
	})

	/** `=SUM(x)` → x; the name as its range */
	const refText = (formula: string) => {
		const x = formula.replace(/^=SUM\((.*)\)$/, '$1')
		if (x !== 'Area') return x
		const [name] = readNames(yDoc).values()
		return (name && nameRangeText(s, name)) ?? '#REF!'
	}
	const byRef = (fn: (i: number) => string) =>
		Object.fromEntries(REFS.map((ref, i) => [ref, fn(i)]))

	/** What each reference is on sheet `on`, with the cell formulas read from `cells` */
	const read = (on: SheetId = sheet, cells = hosts) => {
		const ctx = readCodecCtx(yDoc, on)
		const kinds = {
			format: live(on)
				.condFormats.toArray()
				.map((r) => ({ ranges: r.ranges, expr: 'f' in r ? r.f : '' })),
			validation: [...live(on).validations.values()].map((r) => ({
				ranges: r.ranges,
				expr: r.f1 ?? ''
			}))
		}
		const exprs = (rules: (typeof kinds)['format']) =>
			byRef((i) => {
				const rule = rules.find(
					(r) => r.expr.startsWith('SUM') && r.ranges[0].r0 === hosts[i].row
				)
				return rule ? refText(formulaOut(rule.expr, ctx)) : 'no rule'
			})
		const ranges = (rules: (typeof kinds)['format']) =>
			Object.fromEntries(
				RANGE_NAMES.map((name, i) => {
					const own = rules.filter((r) => r.expr === String(i))
					return [name, own.map((r) => rangesText(ctx, r.ranges)).join(' | ')]
				})
			)
		return {
			cells: byRef((i) => {
				const { row, col } = cells[i]
				return `${refText(s.formulaText(on, row, col))} = ${s.display(on, row, col).text}`
			}),
			formatFormula: exprs(kinds.format),
			validationFormula: exprs(kinds.validation),
			formatRange: ranges(kinds.format),
			validationRange: ranges(kinds.validation)
		}
	}
	/** The cells `dr` rows and `dc` columns from the formulas */
	const hostsAt = (dr: number, dc: number) =>
		REFS.map((_, i) => ids(HOST.row(i) + dr, HOST.col + dc))
	return { ...t, read, hostsAt }
}
type Setup = ReturnType<typeof setup>

interface Op {
	/** Returns the sheet to look at, when it is another one */
	run(t: Setup): SheetId | undefined
	refs?: Partial<Refs>
	ranges?: Partial<Ranges>
	/** The formulas themselves land this far off; the rules on them do not go along */
	lands?: [dr: number, dc: number]
}

const insertRow =
	(at: number): Op['run'] =>
	({ yDoc, sheet }) => {
		insertRows(yDoc, sheet, at - 1, 1)
		return undefined
	}
const insertCol =
	(at: string): Op['run'] =>
	({ yDoc, sheet }) => {
		insertCols(yDoc, sheet, at.charCodeAt(0) - 65, 1)
		return undefined
	}
const deleteRow =
	(at: number, count = 1): Op['run'] =>
	({ yDoc, sheet }) => {
		deleteRows(yDoc, sheet, at - 1, count)
		return undefined
	}
const deleteCol =
	(at: string, count = 1): Op['run'] =>
	({ yDoc, sheet }) => {
		deleteCols(yDoc, sheet, at.charCodeAt(0) - 65, count)
		return undefined
	}

const at = (a1: string) => {
	const cell = parseCellA1(a1)
	if (!cell) throw new Error(a1)
	return { r: cell.row, c: cell.col }
}
const move =
	(from: string | RankRange, to: string): Op['run'] =>
	({ s, sheet }) => {
		let g = from
		if (typeof g === 'string') {
			const [a, b = a] = g.split(':').map(at)
			g = { r0: a.r, c0: a.c, r1: b.r, c1: b.c }
		}
		moveCells(s, sheet, rangeSel(sheet, g), g, at(to))
		return undefined
	}
/** Whole lines as a header click selects them, past the last real one */
const COLUMN_A: RankRange = { r0: 0, c0: 0, r1: 100 + ROW_TAIL - 1, c1: 0 }
const ROW_3: RankRange = { r0: 2, c0: 0, r1: 2, c1: 26 + COL_TAIL - 1 }

/** Fill each formula cell by one */
const fill =
	(dr: number, dc: number): Op['run'] =>
	({ s, sheet }) => {
		for (const i of REFS.keys()) {
			const [r, c] = [HOST.row(i), HOST.col]
			const src = { r0: r, c0: c, r1: r, c1: c }
			applyFill(s, sheet, rangeSel(sheet, src), src, fillTarget(src, r + dr, c + dc))
		}
		return undefined
	}

/** One row down */
const DOWN: Partial<Refs> = {
	A3: 'A4 = 4',
	'Sheet1!A3': 'Sheet1!A4 = 4',
	'A2:A4': 'A3:A5 = 12',
	'3:3': '4:4 = 444',
	'B2:C4': 'B3:C5 = 1320',
	'A3:A1048576': 'A4:A1048576 = 15'
}

const OPS: Record<string, Op> = {
	// --- insert: a range grows only between its ends ---
	'insert a row above all': {
		run: insertRow(1),
		refs: {
			A3: 'A4 = 3',
			$A$3: '$A$4 = 3',
			'Sheet1!A3': 'Sheet1!A4 = 3',
			'A2:A4': 'A3:A5 = 9',
			Area: 'Sheet1!A3:A5 = 9',
			'3:3': '4:4 = 333',
			'B2:C4': 'B3:C5 = 990',
			'A3:A1048576': 'A4:A1048576 = 18'
		},
		// A:A stays the whole column, as it does in a formula
		ranges: {
			A3: 'A4',
			'A2:A4': 'A3:A5',
			'3:3': 'A4:XFD4',
			'B2:C4': 'B3:C5',
			'A3:A1048576': 'A4:A1048576'
		}
	},
	'insert a row at the first line of a range': {
		run: insertRow(2),
		refs: {
			A3: 'A4 = 3',
			$A$3: '$A$4 = 3',
			'Sheet1!A3': 'Sheet1!A4 = 3',
			'A2:A4': 'A3:A5 = 9',
			Area: 'Sheet1!A3:A5 = 9',
			'3:3': '4:4 = 333',
			'B2:C4': 'B3:C5 = 990',
			'A3:A1048576': 'A4:A1048576 = 18'
		},
		ranges: {
			A3: 'A4',
			'A2:A4': 'A3:A5',
			'3:3': 'A4:XFD4',
			'B2:C4': 'B3:C5',
			'A3:A1048576': 'A4:A1048576'
		}
	},
	'insert a row inside a range, at the single cell': {
		run: insertRow(3),
		refs: {
			A3: 'A4 = 3',
			$A$3: '$A$4 = 3',
			'Sheet1!A3': 'Sheet1!A4 = 3',
			'A2:A4': 'A2:A5 = 9',
			Area: 'Sheet1!A2:A5 = 9',
			'3:3': '4:4 = 333',
			'B2:C4': 'B2:C5 = 990',
			'A3:A1048576': 'A4:A1048576 = 18'
		},
		ranges: {
			A3: 'A4',
			'A2:A4': 'A2:A5',
			'3:3': 'A4:XFD4',
			'B2:C4': 'B2:C5',
			'A3:A1048576': 'A4:A1048576'
		}
	},
	'insert a row at the last line of a range': {
		run: insertRow(4),
		refs: {
			'A2:A4': 'A2:A5 = 9',
			Area: 'Sheet1!A2:A5 = 9',
			'B2:C4': 'B2:C5 = 990'
		},
		ranges: { 'A2:A4': 'A2:A5', 'B2:C4': 'B2:C5' }
	},
	'insert a row right after a range': { run: insertRow(5) },
	'insert a column before all': {
		run: insertCol('A'),
		refs: {
			A3: 'B3 = 3',
			$A$3: '$B$3 = 3',
			'Sheet1!A3': 'Sheet1!B3 = 3',
			'A2:A4': 'B2:B4 = 9',
			Area: 'Sheet1!B2:B4 = 9',
			'A:A': 'B:B = 21',
			'B2:C4': 'C2:D4 = 990',
			'A3:A1048576': 'B3:B1048576 = 18'
		},
		// 3:3 stays the whole row, as it does in a formula
		ranges: {
			A3: 'B3',
			'A2:A4': 'B2:B4',
			'A:A': 'B1:B1048576',
			'B2:C4': 'C2:D4',
			'A3:A1048576': 'B3:B1048576'
		}
	},
	'insert a column at the first line of a range': {
		run: insertCol('B'),
		refs: { 'B2:C4': 'C2:D4 = 990' },
		ranges: { 'B2:C4': 'C2:D4' }
	},
	'insert a column inside a range, at its last line': {
		run: insertCol('C'),
		refs: { 'B2:C4': 'B2:D4 = 990' },
		ranges: { 'B2:C4': 'B2:D4' }
	},
	'insert a column right after a range': { run: insertCol('D') },

	// --- delete: a range shrinks; deleted whole it is #REF! in a formula, and a rule goes ---
	'delete the row above': {
		run: deleteRow(1),
		refs: {
			A3: 'A2 = 3',
			$A$3: '$A$2 = 3',
			'Sheet1!A3': 'Sheet1!A2 = 3',
			'A2:A4': 'A1:A3 = 9',
			Area: 'Sheet1!A1:A3 = 9',
			'A:A': 'A:A = 20',
			'3:3': '2:2 = 333',
			'B2:C4': 'B1:C3 = 990',
			'A3:A1048576': 'A2:A1048576 = 18'
		},
		ranges: {
			A3: 'A2',
			'A2:A4': 'A1:A3',
			'3:3': 'A2:XFD2',
			'B2:C4': 'B1:C3',
			'A3:A1048576': 'A2:A1048576'
		}
	},
	'delete the first row of a range': {
		run: deleteRow(2),
		refs: {
			A3: 'A2 = 3',
			$A$3: '$A$2 = 3',
			'Sheet1!A3': 'Sheet1!A2 = 3',
			'A2:A4': 'A2:A3 = 7',
			Area: 'Sheet1!A2:A3 = 7',
			'A:A': 'A:A = 19',
			'3:3': '2:2 = 333',
			'B2:C4': 'B2:C3 = 770',
			'A3:A1048576': 'A2:A1048576 = 18'
		},
		ranges: {
			A3: 'A2',
			'A2:A4': 'A2:A3',
			'3:3': 'A2:XFD2',
			'B2:C4': 'B2:C3',
			'A3:A1048576': 'A2:A1048576'
		}
	},
	'delete a row inside a range, all of the single cell': {
		run: deleteRow(3),
		refs: {
			A3: REF_ERROR,
			$A$3: REF_ERROR,
			'Sheet1!A3': REF_ERROR,
			'A2:A4': 'A2:A3 = 6',
			Area: 'Sheet1!A2:A3 = 6',
			'A:A': 'A:A = 18',
			'3:3': REF_ERROR,
			'B2:C4': 'B2:C3 = 660',
			'A3:A1048576': 'A3:A1048576 = 15'
		},
		ranges: { A3: '', 'A2:A4': 'A2:A3', '3:3': '', 'B2:C4': 'B2:C3' }
	},
	'delete the last row of a range': {
		run: deleteRow(4),
		refs: {
			'A2:A4': 'A2:A3 = 5',
			Area: 'Sheet1!A2:A3 = 5',
			'A:A': 'A:A = 17',
			'B2:C4': 'B2:C3 = 550',
			'A3:A1048576': 'A3:A1048576 = 14'
		},
		ranges: { 'A2:A4': 'A2:A3', 'B2:C4': 'B2:C3' }
	},
	'delete the row after a range': {
		run: deleteRow(5),
		refs: { 'A:A': 'A:A = 16', 'A3:A1048576': 'A3:A1048576 = 13' }
	},
	'delete all rows of a range': {
		run: deleteRow(2, 3),
		refs: {
			A3: REF_ERROR,
			$A$3: REF_ERROR,
			'Sheet1!A3': REF_ERROR,
			'A2:A4': REF_ERROR,
			Area: REF_ERROR,
			'A:A': 'A:A = 12',
			'3:3': REF_ERROR,
			'B2:C4': REF_ERROR,
			'A3:A1048576': 'A2:A1048576 = 11'
		},
		ranges: {
			A3: '',
			'A2:A4': '',
			'3:3': '',
			'B2:C4': '',
			'A3:A1048576': 'A2:A1048576'
		}
	},
	'delete column A: all of a range, the one before another': {
		run: deleteCol('A'),
		refs: {
			A3: REF_ERROR,
			$A$3: REF_ERROR,
			'Sheet1!A3': REF_ERROR,
			'A2:A4': REF_ERROR,
			Area: REF_ERROR,
			'A:A': REF_ERROR,
			'3:3': '3:3 = 330',
			'B2:C4': 'A2:B4 = 990',
			'A3:A1048576': REF_ERROR
		},
		ranges: { A3: '', 'A2:A4': '', 'A:A': '', 'B2:C4': 'A2:B4', 'A3:A1048576': '' }
	},
	'delete the first column of a range': {
		run: deleteCol('B'),
		refs: { '3:3': '3:3 = 303', 'B2:C4': 'B2:B4 = 900' },
		ranges: { 'B2:C4': 'B2:B4' }
	},
	'delete the last column of a range': {
		run: deleteCol('C'),
		refs: { '3:3': '3:3 = 33', 'B2:C4': 'B2:B4 = 90' },
		ranges: { 'B2:C4': 'B2:B4' }
	},
	'delete all columns of a range': {
		run: deleteCol('B', 2),
		refs: { '3:3': '3:3 = 3', 'B2:C4': REF_ERROR },
		ranges: { 'B2:C4': '' }
	},
	'delete the column after a range': { run: deleteCol('D') },

	// --- move: a range follows when all of it moves, or a whole edge along its own axis; a rule goes
	// with its cells, and gives way at the target ---
	'move a cell away: A3 to E10': {
		run: move('A3', 'E10'),
		refs: {
			A3: 'E10 = 3',
			$A$3: '$E$10 = 3',
			'Sheet1!A3': 'Sheet1!E10 = 3',
			'A2:A4': 'A2:A4 = 6',
			Area: 'Sheet1!A2:A4 = 6',
			'A:A': 'A:A = 18',
			'3:3': '3:3 = 330',
			'A3:A1048576': 'A3:A1048576 = 15'
		},
		ranges: {
			A3: 'E10',
			'A2:A4': 'A2, A4 | E10',
			'A:A': 'A1:A2, A4:A1048576 | E10',
			'3:3': 'B3:XFD3 | E10',
			'A3:A1048576': 'A4:A1048576 | E10'
		}
	},
	'move a cell down its column: A3 to A10': {
		run: move('A3', 'A10'),
		refs: {
			A3: 'A10 = 3',
			$A$3: '$A$10 = 3',
			'Sheet1!A3': 'Sheet1!A10 = 3',
			'A2:A4': 'A2:A4 = 6',
			Area: 'Sheet1!A2:A4 = 6',
			'3:3': '3:3 = 330',
			// its first line, so an edge
			'A3:A1048576': 'A10:A1048576 = 3'
		},
		ranges: {
			A3: 'A10',
			'A2:A4': 'A2, A4 | A10',
			'A:A': 'A1:A2, A4:A9, A11:A1048576 | A10',
			'3:3': 'B3:XFD3 | A10',
			'A3:A1048576': 'A4:A9, A11:A1048576 | A10'
		}
	},
	'move the top edge out: A2 to A1': {
		run: move('A2', 'A1'),
		refs: { 'A2:A4': 'A1:A4 = 9', Area: 'Sheet1!A1:A4 = 9', 'A:A': 'A:A = 20' },
		ranges: { 'A2:A4': 'A3:A4 | A1', 'A:A': 'A3:A1048576 | A1' }
	},
	'move the top edge in, onto a cell: A2 to A3': {
		run: move('A2', 'A3'),
		refs: {
			A3: 'A3 = 2',
			$A$3: '$A$3 = 2',
			'Sheet1!A3': 'Sheet1!A3 = 2',
			'A2:A4': 'A3:A4 = 6',
			Area: 'Sheet1!A3:A4 = 6',
			'A:A': 'A:A = 18',
			'3:3': '3:3 = 332',
			'A3:A1048576': 'A3:A1048576 = 17'
		},
		ranges: {
			A3: '',
			'A2:A4': 'A4 | A3',
			'A:A': 'A1, A4:A1048576 | A3',
			'3:3': 'B3:XFD3',
			'A3:A1048576': 'A4:A1048576'
		}
	},
	'move the bottom edge out: A4 to A8': {
		run: move('A4', 'A8'),
		refs: { 'A2:A4': 'A2:A8 = 20', Area: 'Sheet1!A2:A8 = 20' },
		ranges: {
			'A2:A4': 'A2:A3 | A8',
			'A:A': 'A1:A3, A5:A7, A9:A1048576 | A8',
			'A3:A1048576': 'A3, A5:A7, A9:A1048576 | A8'
		}
	},
	'move the top edge past the bottom one: A2 to A8': {
		run: move('A2', 'A8'),
		refs: {
			'A2:A4': 'A4:A8 = 17',
			Area: 'Sheet1!A4:A8 = 17',
			'A3:A1048576': 'A3:A1048576 = 20'
		},
		ranges: {
			'A2:A4': 'A3:A4 | A8',
			'A:A': 'A1, A3:A7, A9:A1048576 | A8',
			'A3:A1048576': 'A3:A7, A9:A1048576'
		}
	},
	'move the bottom edge past the top one: A4 to A1': {
		run: move('A4', 'A1'),
		refs: {
			'A2:A4': 'A1:A2 = 6',
			Area: 'Sheet1!A1:A2 = 6',
			'A:A': 'A:A = 20',
			'A3:A1048576': 'A3:A1048576 = 14'
		},
		ranges: {
			'A2:A4': 'A2:A3 | A1',
			'A:A': 'A2:A3, A5:A1048576 | A1',
			'A3:A1048576': 'A3, A5:A1048576 | A1'
		}
	},
	'move the top edge of two columns past the bottom one: B2:C2 to B8': {
		run: move('B2:C2', 'B8'),
		refs: { 'B2:C4': 'B4:C8 = 1870' },
		ranges: { 'B2:C4': 'B3:C4 | B8:C8' }
	},
	'move the left edge out, onto a range: B2:B4 to A2': {
		run: move('B2:B4', 'A2'),
		refs: {
			A3: 'A3 = 30',
			$A$3: '$A$3 = 30',
			'Sheet1!A3': 'Sheet1!A3 = 30',
			'A2:A4': 'A2:A4 = 90',
			Area: 'Sheet1!A2:A4 = 90',
			'A:A': 'A:A = 102',
			'3:3': '3:3 = 330',
			'B2:C4': 'A2:C4 = 990',
			'A3:A1048576': 'A3:A1048576 = 81'
		},
		ranges: {
			A3: '',
			'A2:A4': '',
			'A:A': 'A1, A5:A1048576',
			'3:3': 'C3:XFD3 | A3',
			'B2:C4': 'C2:C4 | A2:A4',
			'A3:A1048576': 'A5:A1048576'
		}
	},
	'move the left edge past the right one: B2:B4 to E2': {
		run: move('B2:B4', 'E2'),
		refs: { 'B2:C4': 'C2:E4 = 990' },
		ranges: { '3:3': 'A3, C3:D3, F3:XFD3 | E3', 'B2:C4': 'C2:C4 | E2:E4' }
	},
	'move the right edge out: C2:C4 to F2': {
		run: move('C2:C4', 'F2'),
		refs: { 'B2:C4': 'B2:F4 = 990' },
		ranges: { '3:3': 'A3:B3, D3:E3, G3:XFD3 | F3', 'B2:C4': 'B2:B4 | F2:F4' }
	},
	'move the right edge past the left one, onto a range: C2:C4 to A2': {
		run: move('C2:C4', 'A2'),
		refs: {
			A3: 'A3 = 300',
			$A$3: '$A$3 = 300',
			'Sheet1!A3': 'Sheet1!A3 = 300',
			'A2:A4': 'A2:A4 = 900',
			Area: 'Sheet1!A2:A4 = 900',
			'A:A': 'A:A = 912',
			'3:3': '3:3 = 330',
			'B2:C4': 'A2:B4 = 990',
			'A3:A1048576': 'A3:A1048576 = 711'
		},
		ranges: {
			A3: '',
			'A2:A4': '',
			'A:A': 'A1, A5:A1048576',
			'3:3': 'B3, D3:XFD3 | A3',
			'B2:C4': 'B2:B4 | A2:A4',
			'A3:A1048576': 'A5:A1048576'
		}
	},
	'move all of a range: A2:A4 to E2': {
		run: move('A2:A4', 'E2'),
		refs: {
			A3: 'E3 = 3',
			$A$3: '$E$3 = 3',
			'Sheet1!A3': 'Sheet1!E3 = 3',
			'A2:A4': 'E2:E4 = 9',
			Area: 'Sheet1!E2:E4 = 9',
			'A:A': 'A:A = 12',
			'A3:A1048576': 'A3:A1048576 = 11'
		},
		ranges: {
			A3: 'E3',
			'A2:A4': 'E2:E4',
			'A:A': 'A1, A5:A1048576 | E2:E4',
			'3:3': 'B3:D3, F3:XFD3 | E3',
			'A3:A1048576': 'A5:A1048576 | E3:E4'
		}
	},
	'move all of two columns: B2:C4 to E6': {
		run: move('B2:C4', 'E6'),
		refs: { '3:3': '3:3 = 3', 'B2:C4': 'E6:F8 = 990' },
		ranges: { '3:3': 'A3, D3:XFD3 | E7:F7', 'B2:C4': 'E6:F8' }
	},
	'move the whole column A to E': {
		run: move(COLUMN_A, 'E1'),
		refs: {
			A3: 'E3 = 3',
			$A$3: '$E$3 = 3',
			'Sheet1!A3': 'Sheet1!E3 = 3',
			'A2:A4': 'E2:E4 = 9',
			Area: 'Sheet1!E2:E4 = 9',
			'A:A': 'E:E = 21',
			'A3:A1048576': 'E3:E1048576 = 18'
		},
		ranges: {
			A3: 'E3',
			'A2:A4': 'E2:E4',
			'A:A': 'E1:E1048576',
			'3:3': 'B3:D3, F3:XFD3 | E3',
			'A3:A1048576': 'E3:E1048576'
		}
	},
	'move the whole row 3 to 8': {
		run: move(ROW_3, 'A8'),
		refs: {
			A3: 'A8 = 3',
			$A$3: '$A$8 = 3',
			'Sheet1!A3': 'Sheet1!A8 = 3',
			'A2:A4': 'A2:A4 = 6',
			Area: 'Sheet1!A2:A4 = 6',
			'3:3': '8:8 = 333',
			'B2:C4': 'B2:C4 = 660',
			'A3:A1048576': 'A8:A1048576 = 3'
		},
		ranges: {
			A3: 'A8',
			'A2:A4': 'A2, A4 | A8',
			'A:A': 'A1:A2, A4:A7, A9:A1048576 | A8',
			'3:3': 'A8:XFD8',
			'B2:C4': 'B2:C2, B4:C4 | B8:C8',
			'A3:A1048576': 'A4:A7, A9:A1048576 | A8'
		}
	},

	// --- sort and fill: only cells change, no rule and no name ---
	'sort the cells referred to: A1:C6, descending': {
		run: ({ s, sheet }) => {
			const g = { r0: 0, c0: 0, r1: 5, c1: 2 }
			sortRows(s, sheet, rangeSel(sheet, g), g, [{ col: 0, desc: true }])
			return undefined
		},
		refs: {
			A3: 'A3 = 4',
			$A$3: '$A$3 = 4',
			'Sheet1!A3': 'Sheet1!A3 = 4',
			'A2:A4': 'A2:A4 = 12',
			Area: 'Sheet1!A2:A4 = 12',
			'3:3': '3:3 = 444',
			'B2:C4': 'B2:C4 = 1320',
			'A3:A1048576': 'A3:A1048576 = 10'
		}
	},
	'sort the formulas: each one lands a row lower': {
		run: ({ s, sheet, put }) => {
			for (const i of REFS.keys()) {
				const r = HOST.row(i)
				const g = { r0: r, c0: HOST.col - 1, r1: r + 1, c1: HOST.col }
				put(r, g.c0, '2')
				put(r + 1, g.c0, '1')
				sortRows(s, sheet, rangeSel(sheet, g), g, [{ col: g.c0 }])
			}
			return undefined
		},
		lands: [1, 0],
		refs: DOWN
	},
	'fill down': { run: fill(1, 0), lands: [1, 0], refs: DOWN },
	'fill up': {
		run: fill(-1, 0),
		lands: [-1, 0],
		refs: {
			A3: 'A2 = 2',
			'Sheet1!A3': 'Sheet1!A2 = 2',
			'A2:A4': 'A1:A3 = 6',
			'3:3': '2:2 = 222',
			'B2:C4': 'B1:C3 = 660',
			'A3:A1048576': 'A2:A1048576 = 20'
		}
	},
	'fill right': {
		run: fill(0, 1),
		lands: [0, 1],
		refs: {
			A3: 'B3 = 30',
			'Sheet1!A3': 'Sheet1!B3 = 30',
			'A2:A4': 'B2:B4 = 90',
			'A:A': 'B:B = 210',
			'B2:C4': 'C2:D4 = 900',
			'A3:A1048576': 'B3:B1048576 = 180'
		}
	},
	'fill left, off the sheet for column A': {
		run: fill(0, -1),
		lands: [0, -1],
		refs: {
			A3: REF_ERROR,
			'Sheet1!A3': REF_ERROR,
			'A2:A4': REF_ERROR,
			'A:A': REF_ERROR,
			'B2:C4': 'A2:B4 = 99',
			'A3:A1048576': REF_ERROR
		}
	},

	// --- the sheet ---
	'duplicate the sheet and change A3 of the copy: the copy': {
		run: ({ yDoc, s, sheet }) => {
			const copy = duplicateSheet(yDoc, sheet, 'Copy')
			if (!copy) throw new Error('no copy')
			s.commitInput(copy, 2, 0, '103')
			return copy
		},
		// a name belongs to the workbook, and stays on the source
		refs: {
			A3: 'A3 = 103',
			$A$3: '$A$3 = 103',
			'Sheet1!A3': 'Copy!A3 = 103',
			'A2:A4': 'A2:A4 = 109',
			'A:A': 'A:A = 121',
			'3:3': '3:3 = 433',
			'A3:A1048576': 'A3:A1048576 = 118'
		}
	},
	'duplicate the sheet and change A3 of the copy: the source': {
		run: ({ yDoc, s, sheet }) => {
			const copy = duplicateSheet(yDoc, sheet, 'Copy')
			if (!copy) throw new Error('no copy')
			s.commitInput(copy, 2, 0, '103')
			return undefined
		}
	},
	'rename the sheet': {
		run: ({ yDoc, sheet }) => {
			renameSheet(yDoc, sheet, 'My data')
			return undefined
		},
		refs: { 'Sheet1!A3': "'My data'!A3 = 3", Area: "'My data'!A2:A4 = 9" }
	}
}

/** The text of each reference without its value */
const texts = (refs: Refs) =>
	Object.fromEntries(Object.entries(refs).map(([ref, want]) => [ref, want.split(' = ')[0]]))

const results = (refs: Refs, ruleRefs: Refs, ranges: Ranges) => ({
	cells: refs,
	formatFormula: texts(ruleRefs),
	validationFormula: texts(ruleRefs),
	formatRange: ranges,
	validationRange: ranges
})

test('before any operation', () => {
	expect(setup().read()).toEqual(results(SAME, SAME, SAME_RANGES))
})

test.each(Object.keys(OPS))('%s', (name) => {
	const { run, refs, ranges, lands } = OPS[name]
	const t = setup()
	const cells = lands && t.hostsAt(...lands)
	const on = run(t)
	const want = { ...SAME, ...refs }
	expect(t.read(on, cells)).toEqual(
		results(want, lands ? SAME : want, { ...SAME_RANGES, ...ranges })
	)
})

test('a `$` stays with its line when an edge passes the opposite one', () => {
	const t = setup()
	t.put(0, 9, '=SUM($B2:C4)')
	t.put(1, 9, '=SUM(B$2:C4)')
	move('B2:B4', 'E2')(t)
	expect([t.formula(0, 9), t.formula(1, 9)]).toEqual(['=SUM(C2:$E4)', '=SUM(C$2:E4)'])
	move('C2:E2', 'C8')(t)
	expect([t.formula(0, 9), t.formula(1, 9)]).toEqual(['=SUM(C4:$E8)', '=SUM(C4:E$8)'])
})

/** A name, a format and a validation on `g`, the last two with `expr` as typed in its first cell */
function wholeLine(g: RankRange, expr: string) {
	const t = openSheet()
	const { yDoc, s, sheet, ids, put } = t
	addSheet(yDoc, 'Other')
	const ax = s.axis(sheet)
	const range = ax && rankRangeToId(sheet, g, ax.rows, ax.cols)
	if (!range) throw new Error('no range')
	put(g.r0, g.c0, `=${expr}`)
	const { row, col } = ids(g.r0, g.c0)
	const input = s.input(sheet, row, col)
	if (!input || !('f' in input)) throw new Error('no formula')
	const f = input.f.replace(/^=/, '')
	put(g.r0, g.c0, '')
	addName(yDoc, 'Whole', range)
	addCFRule(yDoc, sheet, { kind: 'formula', f, ranges: [range], patch: { bold: true } })
	setValidation(yDoc, sheet, undefined, { ranges: [range], type: 'custom', f1: f })
	/** The range and the formula; the three must agree */
	const read = () => {
		const ctx = readCodecCtx(yDoc, sheet)
		const sh = getSheet(yDoc, sheet)
		const [name] = readNames(yDoc).values()
		if (!sh) throw new Error('no sheet')
		const [format] = readCondFormats(sh)
		const [[, validation]] = readValidations(sh)
		const text = rangesText(ctx, format.ranges)
		expect(rangesText(ctx, validation.ranges)).toBe(text)
		expect(nameRangeText(s, name)).toBe(`Sheet1!${text}`)
		const out = formulaOut('f' in format ? format.f : '', ctx)
		expect(formulaOut(validation.f1 ?? '', ctx)).toBe(out)
		return `${text} ${out.replace(/^=/, '')}`
	}
	return { ...t, read }
}

test('a whole column keeps the first row, and its rules count from there', () => {
	const t = wholeLine(RANGES['A:A'], 'A1+A2+SUM(B1:B3)>$A$3+Other!A1')
	const styled = (r: number) => {
		const { row, col } = t.ids(r, 0)
		return t.s.condFormat(t.sheet, row, col) !== undefined
	}
	t.put(0, 0, '5')
	expect(t.read()).toBe('A1:A1048576 A1+A2+SUM(B1:B3)>$A$3+Other!A1')
	expect([0, 1].map(styled)).toEqual([true, false])
	insertRows(t.yDoc, t.sheet, 0, 2)
	expect(t.read()).toBe('A1:A1048576 A1+A2+SUM(B1:B3)>$A$5+Other!A1')
	expect([0, 1, 2, 3].map(styled)).toEqual([false, true, true, false])
	insertRows(t.yDoc, t.sheet, 1, 1)
	// still above the line that the formula was written for
	expect(t.read()).toBe('A1:A1048576 A1+A2+SUM(B1:B3)>$A$6+Other!A1')
	// between that line and the next, as in any other rule
	insertRows(t.yDoc, t.sheet, 4, 1)
	expect(t.read()).toBe('A1:A1048576 A1+A3+SUM(B1:B4)>$A$7+Other!A1')
	deleteRows(t.yDoc, t.sheet, 4, 1)
	deleteRows(t.yDoc, t.sheet, 1, 1)
	deleteRows(t.yDoc, t.sheet, 0, 2)
	expect(t.read()).toBe('A1:A1048576 A1+A2+SUM(B1:B3)>$A$3+Other!A1')
})

/** Exchange everything both ways */
function sync(a: Y.Doc, b: Y.Doc) {
	const [forA, forB] = [Y.encodeStateAsUpdate(b), Y.encodeStateAsUpdate(a)]
	Y.applyUpdate(a, forA)
	Y.applyUpdate(b, forB)
}

/** The rules as they are in the document */
const stored = (t: { yDoc: Y.Doc; sheet: SheetId }) => {
	const sh = getSheet(t.yDoc, t.sheet)
	return JSON.stringify([sh?.condFormats.toJSON(), sh?.validations.toJSON()])
}

test('only a delete of the line that a whole-line rule is anchored to writes the rule', () => {
	const t = wholeLine(RANGES['A:A'], 'A1+A2>0')
	const before = stored(t)
	expect(before).toContain('anchor')
	insertRows(t.yDoc, t.sheet, 0, 2)
	deleteRows(t.yDoc, t.sheet, 0, 1)
	expect(stored(t)).toBe(before)
	expect(t.read()).toBe('A1:A1048576 A1+A2>0')
	// the anchor, now in row 2
	deleteRows(t.yDoc, t.sheet, 1, 1)
	expect(stored(t)).not.toBe(before)
	expect(t.read()).toBe('A1:A1048576 A1+A2>0')
	insertRows(t.yDoc, t.sheet, 0, 1)
	expect(t.read()).toBe('A1:A1048576 A1+A2>0')
})

test('two users insert before the first line at once: the rules still count from it', () => {
	const t = wholeLine(RANGES['A:A'], 'A1+B2>Other!A1')
	const peer = new Y.Doc()
	sync(t.yDoc, peer)
	insertRows(t.yDoc, t.sheet, 0, 2)
	insertRows(peer, t.sheet, 0, 3)
	sync(t.yDoc, peer)
	expect(t.read()).toBe('A1:A1048576 A1+B2>Other!A1')
	expect(stored({ yDoc: peer, sheet: t.sheet })).toBe(stored(t))
})

test('a whole-column rule keeps its formula when it moves, is copied or loses its first column', () => {
	const t = wholeLine({ ...RANGES['A:A'], c1: 1 }, 'A1+C2>0')
	insertRows(t.yDoc, t.sheet, 0, 1)
	const copy = duplicateSheet(t.yDoc, t.sheet, 'Copy')
	const sh = copy && getSheet(t.yDoc, copy)
	if (!sh) throw new Error('no copy')
	insertRows(t.yDoc, copy, 0, 1)
	const [format] = readCondFormats(sh)
	const ctx = readCodecCtx(t.yDoc, copy)
	expect(formulaOut('f' in format ? format.f : '', ctx)).toBe('=A1+C2>0')
	deleteCols(t.yDoc, t.sheet, 0, 1)
	expect(t.read()).toBe('A1:A1048576 A1+C2>0')
	const from = COLUMN_A
	moveCells(t.s, t.sheet, rangeSel(t.sheet, from), from, { r: 0, c: 6 })
	insertRows(t.yDoc, t.sheet, 0, 1)
	// C2 did not move
	expect(t.read()).toBe('G1:G1048576 G1+C2>0')
})

test('a whole row keeps the first column, and its rules count from there', () => {
	const t = wholeLine(RANGES['3:3'], 'A3>$B$3')
	insertCols(t.yDoc, t.sheet, 0, 1)
	expect(t.read()).toBe('A3:XFD3 A3>$C$3')
	deleteCols(t.yDoc, t.sheet, 0, 1)
	expect(t.read()).toBe('A3:XFD3 A3>$B$3')
})

test('the name of a whole column moves with all of it only', () => {
	const t = wholeLine(RANGES['A:A'], '1>0')
	const text = () => {
		const [name] = readNames(t.yDoc).values()
		return nameRangeText(t.s, name)
	}
	const run = (from: RankRange, to: { r: number; c: number }) =>
		moveCells(t.s, t.sheet, rangeSel(t.sheet, from), from, to)
	run({ r0: 0, c0: 0, r1: 0, c1: 0 }, { r: 9, c: 0 })
	expect(text()).toBe('Sheet1!A1:A1048576')
	run(COLUMN_A, { r: 0, c: 4 })
	expect(text()).toBe('Sheet1!E1:E1048576')
	insertRows(t.yDoc, t.sheet, 0, 1)
	expect(text()).toBe('Sheet1!E1:E1048576')
})

test('a whole column is #REF! while the sheet has no rows', () => {
	const t = wholeLine(RANGES['A:A'], '1>0')
	deleteRows(t.yDoc, t.sheet, 0, 100)
	const [name] = readNames(t.yDoc).values()
	expect(nameRangeText(t.s, name)).toBeNull()
	expect(getSheet(t.yDoc, t.sheet)?.condFormats.length).toBe(0)
})

test('delete every row from the first one of a range to the end of the sheet', () => {
	const t = setup()
	t.put(0, 9, '=SUM(A3:A1048576)')
	deleteRows(t.yDoc, t.sheet, 2, 98)
	expect([t.formula(0, 9), t.show(0, 9)]).toEqual(['=SUM(#REF!)', '#REF!'])
	const { formatRange, validationRange } = t.read()
	expect([formatRange['A3:A1048576'], validationRange['A3:A1048576']]).toEqual(['', ''])
})

// vim: ts=4
