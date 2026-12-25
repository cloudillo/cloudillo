// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getSheet, getWorkbook, readNames, readSheetAxis, resolveStyle } from '../crdt/doc'
import {
	addCFRule,
	addName,
	applyStyle,
	deleteRows,
	extendAxis,
	insertRows,
	merge,
	setCells,
	setHyperlink
} from '../crdt/mutations'
import { mergeRankRange } from '../crdt/repair'
import { applyFill } from '../grid/fill'
import { applySize, autoFitRanks } from '../grid/resize'
import type { Selection } from '../grid/selection'
import { COL_TAIL, ROW_TAIL } from '../grid/viewport'
import {
	decodePayload,
	makePayload,
	moveCells,
	parseTsv,
	pasteData,
	pastePayload,
	toTsv
} from '../io/clipboard'
import { sheetGeometry } from '../layout/sheet-geometry'
import { formatRangeA1, parseCellA1 } from '../model/a1'
import { cellKey, generateRowIds, generateRuleId } from '../model/ids'
import { type IdRange, idRangeToRank, type RankRange } from '../model/range'
import { GRID_MENUS } from '../ui/menus'
import { cut, menuStubs, openSheet } from './helpers'

function setup() {
	const { yDoc, s, sheet, ids, put, show, formula } = openSheet()
	const sel = (g: RankRange): Selection => ({
		sheet,
		active: { r: g.r0, c: g.c0 },
		ranges: [g],
		anchor: { r: g.r0, c: g.c0 }
	})
	const idRange = (g: RankRange): IdRange => {
		const [a, b] = [ids(g.r0, g.c0), ids(g.r1, g.c1)]
		return { sheet, r0: a.row, c0: a.col, r1: b.row, c1: b.col }
	}
	const rank = (r: Omit<IdRange, 'sheet'>) => {
		const ax = s.axis(sheet)
		return ax ? idRangeToRank({ sheet, ...r }, ax.rows, ax.cols) : null
	}
	const lengths = () => {
		const sh = getSheet(yDoc, sheet)
		return [sh?.rowOrder.length, sh?.colOrder.length]
	}
	const style = (r: number, c: number) => {
		const sh = getSheet(yDoc, sheet)
		const { row, col } = ids(r, c)
		return sh && resolveStyle(getWorkbook(yDoc).styleReg, sh, row, col)
	}
	/** Token text of an A1 formula */
	const expr = (text: string) => {
		s.commitInput(sheet, 50, 20, `=${text}`)
		const { row, col } = ids(50, 20)
		const inp = s.input(sheet, row, col)
		s.commitInput(sheet, 50, 20, '')
		return inp && 'f' in inp ? inp.f : ''
	}
	return { s, sheet, ids, put, show, formula, sel, idRange, rank, lengths, style, expr }
}

const cell = (r: number, c: number): RankRange => ({ r0: r, c0: c, r1: r, c1: c })

describe('payload', () => {
	it('round-trips through JSON and the runtype schema', () => {
		const { s, sheet, put } = setup()
		put(0, 0, '1')
		put(0, 1, '=A1*2')
		put(1, 0, 'text')
		const { payload, texts } = makePayload(s, sheet, { r0: 0, c0: 0, r1: 1, c1: 1 })
		expect(texts).toEqual([
			['1', '2'],
			['text', '']
		])
		expect(decodePayload(JSON.stringify(payload))).toEqual(payload)
		expect(payload.cells[0]?.[1]?.a1Formula).toBe('=A1*2')
	})

	it('rejects malformed payloads and drops unknown fields', () => {
		expect(decodePayload('not json')).toBeNull()
		expect(decodePayload(JSON.stringify({ v: 2, cells: [] }))).toBeNull()
		expect(decodePayload(JSON.stringify({ v: 1, cells: [[{ value: {} }]] }))).toBeNull()
		expect(
			decodePayload(JSON.stringify({ v: 1, cells: [[{ value: 1, x: 2 }]], y: 3 }))
		).toEqual({
			v: 1,
			cells: [[{ value: 1 }]]
		})
	})

	it('keeps the valid part of a style, and an absent one absent', () => {
		const styles = [
			{ bold: 'yes', italic: true, fontSize: 1e9, rotation: 200 },
			{ color: 'url(https://x)', fill: '#00ff00', borders: { t: { style: 'x' } } },
			'bad'
		]
		const line = [...styles.map((style) => ({ style })), { value: 1 }]
		const back = decodePayload(JSON.stringify({ v: 1, cells: [line] }))
		expect(back?.cells).toEqual([
			[
				{ style: { italic: true, fontSize: 409, rotation: 90 } },
				{ style: { fill: '#00ff00' } },
				{ style: {} },
				{ value: 1 }
			]
		])
		expect(back?.cells[0]?.[3]).not.toHaveProperty('style')
	})
})

describe('TSV', () => {
	it('quotes and parses tabs, newlines and quotes', () => {
		const rows = [
			['a', 'b\tc', 'say "hi"'],
			['line1\nline2', '', 'x']
		]
		const tsv = toTsv(rows)
		expect(tsv).toBe('a\t"b\tc"\t"say ""hi"""\n"line1\nline2"\t\tx')
		expect(parseTsv(tsv)).toEqual(rows)
	})

	it('handles CRLF and a trailing newline', () => {
		expect(parseTsv('1\t2\r\n3\t4\r\n')).toEqual([
			['1', '2'],
			['3', '4']
		])
	})
})

describe('paste', () => {
	it('keeps the cell type of error and date literals', () => {
		const { s, sheet, ids, sel } = setup()
		setCells(s.yDoc, sheet, [
			{ ...ids(0, 0), input: { v: '#N/A', t: 'e' } },
			{ ...ids(0, 1), input: { v: 45000, t: 'd' } }
		])
		const { payload } = makePayload(s, sheet, { r0: 0, c0: 0, r1: 0, c1: 1 })
		const back = decodePayload(JSON.stringify(payload))
		if (!back) throw new Error('decode')
		pastePayload(s, sheet, sel(cell(1, 0)), back)
		const at = (r: number, c: number) => {
			const { row, col } = ids(r, c)
			return s.input(sheet, row, col)
		}
		expect(at(1, 0)).toEqual({ v: '#N/A', t: 'e' })
		expect(at(1, 1)).toEqual({ v: 45000, t: 'd' })
	})

	it('re-anchors formulas relative to the source', () => {
		const { s, sheet, put, show, formula, sel } = setup()
		put(0, 0, '1')
		put(1, 0, '2')
		put(0, 1, '=A1*2')
		const { payload } = makePayload(s, sheet, cell(0, 1))
		pastePayload(s, sheet, sel(cell(1, 1)), payload)
		expect(formula(1, 1)).toBe('=A2*2')
		expect(show(1, 1)).toBe('4')
	})

	it('tiles into a selection that is a multiple of the source', () => {
		const { s, sheet, put, show, sel } = setup()
		put(0, 0, '7')
		const { payload } = makePayload(s, sheet, cell(0, 0))
		const g = pastePayload(s, sheet, sel({ r0: 0, c0: 2, r1: 2, c1: 2 }), payload)
		expect(g).toEqual({ r0: 0, c0: 2, r1: 2, c1: 2 })
		expect([show(0, 2), show(1, 2), show(2, 2)]).toEqual(['7', '7', '7'])
	})

	it('pastes TSV values and formulas', () => {
		const { s, sheet, show, sel } = setup()
		pasteData(s, sheet, sel(cell(0, 0)), { text: '1\t2\n3\t=A1+B1' })
		expect([show(0, 0), show(0, 1), show(1, 0), show(1, 1)]).toEqual(['1', '2', '3', '3'])
	})

	it('moves a cut whose line ends the clipboard changed', () => {
		const { s, sheet, put, show, sel } = setup()
		put(0, 0, 'a')
		put(1, 0, 'b')
		const { text } = cut(s, sheet, { r0: 0, c0: 0, r1: 1, c1: 0 })
		pasteData(s, sheet, sel(cell(0, 2)), { text: text.replace(/\n/g, '\r\n') })
		expect([show(0, 0), show(1, 0), show(0, 2), show(1, 2)]).toEqual(['', '', 'a', 'b'])
	})

	it('moves the merges inside the range, replacing those at the target', () => {
		const { s, sheet, put, show, sel } = setup()
		const merges = () => {
			const sh = getSheet(s.yDoc, sheet)
			if (!sh) throw new Error('no sheet')
			const { rows, cols } = readSheetAxis(sh)
			return [...sh.merges.entries()]
				.map(([key, m]) => {
					expect(key).toBe(cellKey(m.startRow, m.startCol))
					return mergeRankRange(m, rows, cols)
				})
				.sort((a, b) => (a?.r0 ?? 0) - (b?.r0 ?? 0))
		}
		const a1 = { r0: 0, c0: 0, r1: 1, c1: 1 }
		const f6 = { r0: 5, c0: 5, r1: 6, c1: 6 }
		put(0, 0, 'x')
		merge(s.yDoc, sheet, a1)
		merge(s.yDoc, sheet, { r0: 6, c0: 6, r1: 8, c1: 8 }) // in the way
		const before = merges()
		moveCells(s, sheet, sel(a1), a1, { r: 5, c: 5 })
		expect(merges()).toEqual([f6])
		expect(show(5, 5)).toBe('x')
		s.undo.undo()
		expect(merges()).toEqual(before)
		expect(show(0, 0)).toBe('x')
		// source and target overlap
		moveCells(s, sheet, sel(a1), a1, { r: 1, c: 1 })
		expect(merges()[0]).toEqual({ r0: 1, c0: 1, r1: 2, c1: 2 })
		expect(show(1, 1)).toBe('x')
	})

	it('a pending cut follows its cells past a row insert above them', () => {
		const { s, sheet, put, show, sel } = setup()
		put(1, 0, 'a')
		put(2, 0, 'b')
		const data = cut(s, sheet, { r0: 1, c0: 0, r1: 2, c1: 0 })
		insertRows(s.yDoc, sheet, 0, 1) // A2:A3 is now A3:A4
		pasteData(s, sheet, sel(cell(0, 2)), data)
		expect([show(0, 2), show(1, 2)]).toEqual(['a', 'b'])
		expect([show(2, 0), show(3, 0)]).toEqual(['', ''])
	})
})

describe('a move takes along what covers its cells', () => {
	const move = (t: ReturnType<typeof setup>, from: RankRange, to: { r: number; c: number }) =>
		moveCells(t.s, t.sheet, t.sel(from), from, to)
	const range = (r0: number, c0: number, r1: number, c1: number): RankRange => ({
		r0,
		c0,
		r1,
		c1
	})

	/** `src` in a formula and as a name, each after `from` moved to `to` */
	const follow = (src: RankRange, from: RankRange, to: { r: number; c: number }) => {
		const t = setup()
		const a1 = formatRangeA1(src)
		t.put(30, 10, `=SUM(${a1})`)
		const id = addName(t.s.yDoc, 'Area', t.idRange(src))
		move(t, from, to)
		const n = readNames(t.s.yDoc).get(id)
		const g = n && t.rank(n)
		return [t.formula(30, 10), g && formatRangeA1(g)]
	}
	it.each([
		// a corner of a 2-D range is no whole edge
		['A1:B5', 'A1', 'F1', 'A1:B5'],
		['A1:B5', 'B5', 'D20', 'A1:B5'],
		['A1:B5', 'A1', 'A3', 'A1:B5'],
		// an edge moved sideways
		['A1:B5', 'A1:B1', 'D1', 'A1:B5'],
		['A1:B5', 'B1:B5', 'B3', 'A1:B5'],
		['A1:A5', 'A1', 'C1', 'A1:A5']
	])('a range %s, %s moved to %s, is %s', (src, from, to, out) => {
		const at = (a1: string) => {
			const [a, b = a] = a1.split(':').map((x) => parseCellA1(x))
			if (!a || !b) throw new Error(a1)
			return range(a.row, a.col, b.row, b.col)
		}
		const { r0: r, c0: c } = at(to)
		expect(follow(at(src), at(from), { r, c })).toEqual([`=SUM(${out})`, out])
	})

	const setupRules = () => {
		const t = setup()
		const sh = () => {
			const x = getSheet(t.s.yDoc, t.sheet)
			if (!x) throw new Error('no sheet')
			return x
		}
		const cf = (g: RankRange, f: string) =>
			addCFRule(t.s.yDoc, t.sheet, {
				kind: 'formula',
				f,
				ranges: [t.idRange(g)],
				patch: { bold: true }
			})
		const dv = (g: RankRange) =>
			sh().validations.set(generateRuleId(), {
				ranges: [t.idRange(g)],
				type: 'whole',
				op: 'gt',
				f1: '5'
			})
		const cfs = () =>
			sh()
				.condFormats.toArray()
				.map((r) => r.ranges.map(t.rank))
		const dvs = () => [...sh().validations.values()].map((r) => r.ranges.map(t.rank))
		const bold = (r: number, c: number) => {
			const { row, col } = t.ids(r, c)
			return t.s.condFormat(t.sheet, row, col)?.patch?.bold === true
		}
		return { ...t, t, sh, cf, dv, cfs, dvs, bold }
	}

	it('whole rules, keeping their id and formula', () => {
		const { t, sh, put, cf, dv, cfs, dvs, bold, expr } = setupRules()
		for (const [i, v] of ['1', '9', '9'].entries()) put(i, 0, v)
		const id = cf(range(0, 0, 2, 0), expr('A1>5'))
		dv(range(0, 0, 2, 0))
		const before = JSON.stringify([sh().condFormats.toJSON(), sh().validations.toJSON()])
		move(t, range(0, 0, 2, 0), { r: 3, c: 2 })
		expect(cfs()).toEqual([[range(3, 2, 5, 2)]])
		expect(dvs()).toEqual([[range(3, 2, 5, 2)]])
		expect(sh().condFormats.get(0).id).toBe(id)
		expect([3, 4, 5].map((r) => bold(r, 2))).toEqual([false, true, true])
		t.s.undo.undo()
		expect(JSON.stringify([sh().condFormats.toJSON(), sh().validations.toJSON()])).toBe(before)
		expect(bold(1, 0)).toBe(true)
	})

	it('the moved part of a rule, split off with the next priority', () => {
		const { t, sh, put, cf, dv, cfs, dvs, bold, expr } = setupRules()
		for (let r = 0; r < 4; r++) {
			put(r, 0, String(r * 4)) // 0 4 8 12
			put(r, 1, r % 2 ? 'x' : 'y')
		}
		cf(range(0, 0, 3, 0), expr('AND(A1>5,$B1="x")'))
		cf(range(9, 9, 9, 9), 'TRUE')
		dv(range(0, 0, 3, 0))
		move(t, range(0, 0, 1, 0), { r: 2, c: 3 }) // A1:A2 → D3:D4
		expect(cfs()).toEqual([[range(2, 0, 3, 0)], [range(2, 3, 3, 3)], [range(9, 9, 9, 9)]])
		expect(dvs()).toEqual([[range(2, 0, 3, 0)], [range(2, 3, 3, 3)]])
		const ids = sh().condFormats.map((r) => r.id)
		expect(new Set(ids).size).toBe(3)
		// what stays still compares its own row; what moved still looks at the rows it came from
		expect([2, 3].map((r) => bold(r, 0))).toEqual([false, true])
		put(3, 3, '9')
		expect([2, 3].map((r) => bold(r, 3))).toEqual([false, true]) // D4 with $B2 = x
		put(1, 1, 'y')
		expect(bold(3, 3)).toBe(false)
	})

	it('rules at the target give way', () => {
		const { t, cf, dv, cfs, dvs } = setupRules()
		cf(range(5, 0, 7, 2), 'TRUE')
		cf(range(6, 1, 6, 1), 'TRUE')
		dv(range(6, 1, 6, 1))
		move(t, cell(0, 0), { r: 6, c: 1 })
		// around B7; the rule of B7 alone is gone
		expect(cfs()).toEqual([
			[range(5, 0, 5, 2), range(6, 0, 6, 0), range(6, 2, 6, 2), range(7, 0, 7, 2)]
		])
		expect(dvs()).toEqual([])
		t.s.undo.undo()
		expect(cfs()).toHaveLength(2)
		expect(dvs()).toHaveLength(1)
	})

	it('rule formulas that point at moved cells follow them', () => {
		const { t, put, cf, bold, expr } = setupRules()
		put(0, 0, '7')
		put(0, 5, '1')
		put(1, 5, '9')
		cf(range(0, 5, 1, 5), expr('F1>$A$1'))
		expect([bold(0, 5), bold(1, 5)]).toEqual([false, true])
		move(t, cell(0, 0), { r: 20, c: 0 })
		put(0, 0, '100')
		expect([bold(0, 5), bold(1, 5)]).toEqual([false, true])
	})
})

describe('whole lines leave the virtual tail alone', () => {
	/** Column `c` as the grid selects it, the tail included */
	const col = (c: number, rows = 100): RankRange => ({
		r0: 0,
		c0: c,
		r1: rows + ROW_TAIL - 1,
		c1: c
	})

	/** Text in the last row of column A, without the spare rows that it adds */
	const putLast = ({ s, sheet, put }: ReturnType<typeof setup>, text: string) => {
		put(99, 0, text)
		deleteRows(s.yDoc, sheet, 100, 50)
	}

	it('cutting and drag-moving a column', () => {
		const t = setup()
		const { s, sheet, put, show, sel, lengths } = t
		put(0, 0, 'a')
		putLast(t, 'z')
		put(5, 2, 'old')
		const data = cut(s, sheet, col(0))
		expect(pasteData(s, sheet, sel(cell(0, 2)), data)).toEqual(col(2))
		expect([show(0, 0), show(0, 2), show(5, 2), show(99, 2)]).toEqual(['', 'a', '', 'z'])
		moveCells(s, sheet, sel(col(2)), col(2), { r: 0, c: 4 })
		expect([show(0, 4), show(99, 4)]).toEqual(['a', 'z'])
		expect(lengths()).toEqual([100, 26])
		s.undo.undo()
		s.undo.undo()
		expect([show(0, 0), show(5, 2), show(99, 0)]).toEqual(['a', 'old', 'z'])
		// content that lands past the end still grows the sheet, by no more than it needs
		moveCells(s, sheet, sel(col(0)), col(0), { r: 3, c: 27 })
		expect([show(3, 27), show(102, 27)]).toEqual(['a', 'z'])
		expect(lengths()).toEqual([103, 28])
	})

	it('a range wholly in the tail clears its target only', () => {
		const { s, sheet, put, show, sel, lengths } = setup()
		put(1, 1, 'x')
		const from = { r0: 300, c0: 0, r1: 301, c1: 0 }
		moveCells(s, sheet, sel(from), from, { r: 1, c: 1 })
		expect(show(1, 1)).toBe('')
		expect(lengths()).toEqual([100, 26])
	})

	it('a cut column survives rows a peer inserts and appends', () => {
		const t = setup()
		const { s, sheet, put, show, sel, lengths } = t
		put(0, 0, 'a')
		putLast(t, 'z')
		const data = cut(s, sheet, col(0))
		insertRows(s.yDoc, sheet, 0, 2)
		insertRows(s.yDoc, sheet, 102, 1)
		put(102, 0, 'new')
		pasteData(s, sheet, sel(cell(0, 2)), data)
		expect([show(0, 2), show(99, 2), show(100, 2)]).toEqual(['a', 'z', 'new'])
		expect([show(2, 0), show(101, 0), show(102, 0)]).toEqual(['', '', ''])
		expect(lengths()).toEqual([153, 26]) // 'new' in the last row added 50 spare ones
	})

	it('fill, resize, auto-fit, hide and freeze', () => {
		const t = setup()
		const { s, sheet, ids, put, show, sel, lengths } = t
		put(0, 0, '1')
		putLast(t, '9')
		applyFill(s, sheet, sel(col(0)), col(0), { ...col(0), c1: 2 })
		expect([show(0, 2), show(99, 2)]).toEqual(['1', '9'])
		const all = { r0: 0, c0: 0, r1: 100 + ROW_TAIL - 1, c1: 26 + COL_TAIL - 1 }
		const rows = Array.from({ length: all.r1 + 1 }, (_, i) => i)
		const sh = getSheet(s.yDoc, sheet)
		const geom = sheetGeometry(s, sheet)
		if (!sh || !geom) throw new Error('no sheet')
		applySize(s, sheet, sel(all), 'row', rows, 40)
		expect(sh.rowHeights.size).toBe(100)
		autoFitRanks(s, sheet, sel(all), geom, 'row', rows)
		expect(sh.rowHeights.size).toBe(2) // the rows that hold text
		const menu = (id: string, g: RankRange) =>
			GRID_MENUS.row
				.find((i) => i.id === id)
				?.run({
					...menuStubs,
					session: s,
					sheetId: sheet,
					sel: sel(g),
					askNumber: async () => undefined,
					showNotice: () => {}
				})
		menu('freeze', all)
		expect(sh.frozen.get('rowId')).toBe(ids(99, 0).row)
		menu('hide', { ...all, r0: 50 })
		expect(sh.hiddenRows.size).toBe(50)
		expect(lengths()).toEqual([100, 26])
		applySize(s, sheet, sel(cell(109, 0)), 'row', [109], 40) // one tail row on purpose
		expect(lengths()).toEqual([110, 26])
	})

	it('resizes more rows than a call takes arguments', () => {
		const { s, sheet, sel } = setup()
		extendAxis(s.yDoc, sheet, { rows: generateRowIds(149_900) })
		const ranks = Array.from({ length: 150_000 }, (_, i) => i)
		applySize(s, sheet, sel(cell(0, 0)), 'row', ranks, 40)
		expect(getSheet(s.yDoc, sheet)?.rowHeights.size).toBe(150_000)
	})

	it('one copied cell fills a whole column, row and sheet', () => {
		const { s, sheet, put, show, sel, lengths } = setup()
		const all = { r0: 0, c0: 0, r1: 100 + ROW_TAIL - 1, c1: 26 + COL_TAIL - 1 }
		const paste = (text: string, g: RankRange) => {
			put(0, 0, text)
			return pastePayload(s, sheet, sel(g), makePayload(s, sheet, cell(0, 0)).payload)
		}
		expect(paste('a', col(2))).toEqual({ r0: 0, c0: 2, r1: 99, c1: 2 })
		expect([show(0, 2), show(99, 2), show(99, 3)]).toEqual(['a', 'a', ''])
		expect(paste('b', { ...all, r0: 4, r1: 4 })).toEqual({ r0: 4, c0: 0, r1: 4, c1: 25 })
		expect([show(4, 0), show(4, 25), show(5, 25)]).toEqual(['b', 'b', ''])
		expect(paste('c', all)).toEqual({ r0: 0, c0: 0, r1: 99, c1: 25 })
		expect([show(0, 0), show(50, 13), show(99, 25)]).toEqual(['c', 'c', 'c'])
		expect(lengths()).toEqual([100, 26])
	})
})

describe('an explicit default style in a styled column', () => {
	const colB = { r0: 0, c0: 1, r1: Number.POSITIVE_INFINITY, c1: 1 }

	it('goes along with copy and move, and bold leaves with its cell', () => {
		const { s, sheet, put, sel, style, ids } = setup()
		applyStyle(s.yDoc, sheet, colB, { bold: true })
		put(0, 0, 'plain')
		put(0, 1, 'bold')
		const { payload } = makePayload(s, sheet, { r0: 0, c0: 0, r1: 0, c1: 1 })
		// A1 → B3, B1 → C3
		pastePayload(s, sheet, sel(cell(2, 1)), payload)
		expect([style(2, 1), style(2, 2)]).toEqual([{}, { bold: true }])
		moveCells(s, sheet, sel(cell(0, 0)), cell(0, 0), { r: 4, c: 1 })
		expect(style(4, 1)).toEqual({})
		moveCells(s, sheet, sel(cell(0, 1)), cell(0, 1), { r: 6, c: 3 })
		expect([style(6, 3), style(0, 1)]).toEqual([{ bold: true }, { bold: true }])
		// no pointers where nothing has to be shadowed
		moveCells(s, sheet, sel(cell(4, 1)), cell(4, 1), { r: 8, c: 5 })
		expect(style(8, 5)).toEqual({})
		const { row, col } = ids(8, 5)
		expect(getSheet(s.yDoc, sheet)?.styles.has(cellKey(row, col))).toBe(false)
	})
})

describe('full-fidelity copy', () => {
	const rt = [{ insert: 'a', attributes: { bold: true } }, { insert: 'b' }]

	function source() {
		const t = setup()
		const { s, sheet, ids } = t
		setCells(s.yDoc, sheet, [
			{ ...ids(0, 0), input: { rt } },
			{ ...ids(1, 0), input: { v: 'site' } }
		])
		setHyperlink(s.yDoc, sheet, ids(1, 0).row, ids(1, 0).col, {
			url: 'https://example.com',
			tooltip: 'go'
		})
		merge(s.yDoc, sheet, { r0: 0, c0: 0, r1: 0, c1: 1 })
		merge(s.yDoc, sheet, { r0: 1, c0: 1, r1: 2, c1: 1 }) // only half of it is copied
		const { payload } = makePayload(s, sheet, { r0: 0, c0: 0, r1: 1, c1: 1 })
		const back = decodePayload(JSON.stringify(payload))
		if (!back) throw new Error('decode')
		expect(back).toEqual(payload)
		const link = (r: number, c: number) => {
			const { row, col } = ids(r, c)
			return getSheet(s.yDoc, sheet)?.hyperlinks.get(cellKey(row, col))
		}
		const at = (r: number, c: number) => {
			const { row, col } = ids(r, c)
			return s.input(sheet, row, col)
		}
		const merges = () => {
			const sh = getSheet(s.yDoc, sheet)
			const ax = s.axis(sheet)
			if (!sh || !ax) throw new Error('no sheet')
			return [...sh.merges.values()]
				.map((m) => mergeRankRange(m, ax.rows, ax.cols))
				.filter((m) => m !== null)
				.sort((a, b) => a.r0 - b.r0 || a.c0 - b.c0)
		}
		return { ...t, back, link, at, merges }
	}

	it('keeps rich text, links and merges, in one undo step', () => {
		const { s, sheet, sel, back, link, at, merges } = source()
		expect(back.merges).toEqual([{ r: 0, c: 0, h: 1, w: 2 }])
		const before = merges()
		pastePayload(s, sheet, sel(cell(5, 3)), back)
		expect(at(5, 3)).toEqual({ rt })
		expect(link(6, 3)).toEqual({ url: 'https://example.com', tooltip: 'go' })
		expect(merges()).toEqual([...before, { r0: 5, c0: 3, r1: 5, c1: 4 }])
		s.undo.undo()
		expect(at(5, 3)).toBeUndefined()
		expect(link(6, 3)).toBeUndefined()
		expect(merges()).toEqual(before)
	})

	it('merges every tile', () => {
		const { s, sheet, sel, back, merges } = source()
		pastePayload(s, sheet, sel({ r0: 10, c0: 0, r1: 13, c1: 3 }), back)
		expect(merges().filter((m) => m.r0 >= 10)).toEqual([
			{ r0: 10, c0: 0, r1: 10, c1: 1 },
			{ r0: 10, c0: 2, r1: 10, c1: 3 },
			{ r0: 12, c0: 0, r1: 12, c1: 1 },
			{ r0: 12, c0: 2, r1: 12, c1: 3 }
		])
	})

	it('ignores merges that do not fit the block', () => {
		const { s, sheet, sel, back, merges } = source()
		const before = merges()
		const bad = [
			{ r: 0, c: 0, h: 5, w: 1 },
			{ r: -1, c: 0, h: 2, w: 1 },
			{ r: 0, c: 1, h: 1, w: 2 },
			{ r: 0.5, c: 0, h: 1, w: 2 },
			{ r: 0, c: 0, h: 0, w: 2 }
		]
		pastePayload(s, sheet, sel(cell(5, 3)), { ...back, merges: bad })
		expect(merges()).toEqual(before)
	})

	it('a text paste removes the old link', () => {
		const { s, sheet, sel, link, show } = source()
		pasteData(s, sheet, sel(cell(1, 0)), { text: 'other' })
		expect(show(1, 0)).toBe('other')
		expect(link(1, 0)).toBeUndefined()
	})
})

describe('pasting onto merged cells', () => {
	const area = { r0: 0, c0: 0, r1: 1, c1: 1 }
	const at4 = [
		[0, 0],
		[0, 1],
		[1, 0],
		[1, 1]
	] as const

	function merged() {
		const t = setup()
		t.put(0, 0, 'old')
		merge(t.s.yDoc, t.sheet, area)
		const merges = () => [...(getSheet(t.s.yDoc, t.sheet)?.merges.keys() ?? [])]
		const shown = () => at4.map(([r, c]) => t.show(r, c))
		return { ...t, merges, shown }
	}

	it('an unmerged block replaces the merge, in one undo step', () => {
		const { s, sheet, put, sel, merges, shown } = merged()
		for (const [i, [r, c]] of at4.entries()) put(5 + r, c, String(i + 1))
		const { payload } = makePayload(s, sheet, { r0: 5, c0: 0, r1: 6, c1: 1 })
		const before = merges()
		pastePayload(s, sheet, sel(area), payload)
		expect(merges()).toEqual([])
		expect(shown()).toEqual(['1', '2', '3', '4'])
		s.undo.undo()
		expect(merges()).toEqual(before)
		expect(shown()).toEqual(['old', '', '', ''])
	})

	it('a block with merges of its own brings them', () => {
		const { s, sheet, sel, merges, ids } = merged()
		const { payload } = makePayload(s, sheet, area)
		merge(s.yDoc, sheet, { r0: 6, c0: 1, r1: 7, c1: 2 })
		pastePayload(s, sheet, sel(cell(5, 0)), payload)
		const key = (r: number, c: number) => {
			const { row, col } = ids(r, c)
			return cellKey(row, col)
		}
		expect(merges().sort()).toEqual([key(0, 0), key(5, 0)].sort())
	})
})

it('a blank cut does not swallow a paste without text', () => {
	const { s, sheet, put, show, sel } = setup()
	put(1, 1, 'keep')
	const { text } = cut(s, sheet, cell(0, 0))
	expect(text).toBe('')
	expect(pasteData(s, sheet, sel(cell(1, 1)), { text: '', html: '<img>' })).toBeNull()
	expect(show(1, 1)).toBe('keep')
	// the cut is still pending: its own data moves the blank cell
	const html = '<table data-calcillo="…"></table>'
	expect(pasteData(s, sheet, sel(cell(1, 1)), { text, html })).toEqual(cell(1, 1))
	expect(show(1, 1)).toBe('')
})

describe('past the tail cap', () => {
	it('a cut stays pending and its source untouched', () => {
		const { s, sheet, put, show, sel } = setup()
		put(0, 0, 'a')
		const data = cut(s, sheet, cell(0, 0))
		expect(pasteData(s, sheet, sel(cell(20_000, 0)), data)).toBe('past-end')
		expect(show(0, 0)).toBe('a')
		expect(getSheet(s.yDoc, sheet)?.rowOrder.length).toBe(100)
		expect(pasteData(s, sheet, sel(cell(1, 1)), data)).toEqual(cell(1, 1))
		expect([show(0, 0), show(1, 1)]).toEqual(['', 'a'])
	})

	it('a plain paste writes nothing', () => {
		const { s, sheet, sel } = setup()
		expect(pasteData(s, sheet, sel(cell(20_000, 0)), { text: 'x' })).toBe('past-end')
		expect(getSheet(s.yDoc, sheet)?.rowOrder.length).toBe(100)
	})

	it('neither does a small text that spans a huge rectangle', () => {
		const { s, sheet, lengths, sel } = setup()
		const text = '\n'.repeat(2000) + '\t'.repeat(2000)
		const before = JSON.stringify(s.yDoc.toJSON())
		expect(pasteData(s, sheet, sel(cell(0, 0)), { text })).toBe('past-end')
		expect(lengths()).toEqual([100, 26])
		expect(JSON.stringify(s.yDoc.toJSON())).toBe(before)
	})

	it('neither does one with more rows than the sheet can grow', () => {
		const { s, sheet, show, sel } = setup()
		const text = Array(10_101).fill('x').join('\n')
		expect(pasteData(s, sheet, sel(cell(0, 0)), { text })).toBe('past-end')
		expect(show(0, 0)).toBe('')
		expect(getSheet(s.yDoc, sheet)?.rowOrder.length).toBe(100)
	})
})

it('a TSV paste into Text cells stays text', () => {
	const { s, sheet, ids, sel } = setup()
	const range = { r0: 0, c0: 0, r1: Number.POSITIVE_INFINITY, c1: 0 }
	applyStyle(s.yDoc, sheet, range, { numFmt: '@' })
	const at = (r: number, c: number) => {
		const { row, col } = ids(r, c)
		return s.input(sheet, row, col)
	}
	pasteData(s, sheet, sel(cell(99, 0)), { text: '00123\t00123\n=A1\t1/2' })
	expect([at(99, 0), at(100, 0)]).toEqual([{ v: '00123' }, { v: '=A1' }])
	expect([at(99, 1), at(100, 1)]).toMatchObject([{ v: 123 }, { t: 'd' }])
})

describe('line actions on several ranges', () => {
	const row = (r0: number, r1 = r0): RankRange => ({ r0, c0: 0, r1, c1: 26 + COL_TAIL - 1 })
	function rows(...ranges: RankRange[]) {
		const t = setup()
		for (let r = 0; r < 10; r++) t.put(r, 0, `r${r + 1}`)
		const last = ranges[ranges.length - 1]
		const run = (id: string) =>
			GRID_MENUS.row
				.find((i) => i.id === id)
				?.run({
					...menuStubs,
					session: t.s,
					sheetId: t.sheet,
					sel: { ...t.sel(last), ranges },
					askNumber: async () => 50,
					showNotice: () => {}
				})
		const texts = (n: number) => Array.from({ length: n }, (_, r) => t.show(r, 0))
		const sh = getSheet(t.s.yDoc, t.sheet)
		if (!sh) throw new Error('no sheet')
		return { ...t, run, texts, sh }
	}

	it('delete takes them all, in one undo step', () => {
		const { s, run, texts, lengths } = rows(row(2), row(6))
		const before = texts(10)
		run('delete')
		expect(texts(8)).toEqual(['r1', 'r2', 'r4', 'r5', 'r6', 'r8', 'r9', 'r10'])
		expect(lengths()).toEqual([98, 26])
		s.undo.undo()
		expect(texts(10)).toEqual(before)
		expect(lengths()).toEqual([100, 26])
	})

	it('overlapping ranges delete each row once', () => {
		const { run, texts, lengths } = rows(row(4, 6), row(1), row(5, 7))
		run('delete')
		expect(texts(6)).toEqual(['r1', 'r3', 'r4', 'r9', 'r10', ''])
		expect(lengths()).toEqual([95, 26])
	})

	it('insert goes beside each', () => {
		const above = rows(row(6), row(2))
		above.run('insert-before')
		expect(above.texts(9)).toEqual(['r1', 'r2', '', 'r3', 'r4', 'r5', 'r6', '', 'r7'])
		const below = rows(row(6), row(2))
		below.run('insert-after')
		expect(below.texts(9)).toEqual(['r1', 'r2', 'r3', '', 'r4', 'r5', 'r6', 'r7', ''])
	})

	it('hide, unhide and resize cover all; freeze only the current one', async () => {
		const { run, ids, sh } = rows(row(6), row(2))
		const both = [ids(2, 0).row, ids(6, 0).row].sort()
		run('hide')
		expect([...sh.hiddenRows.keys()].sort()).toEqual(both)
		run('unhide')
		expect(sh.hiddenRows.size).toBe(0)
		await run('resize')
		expect([...sh.rowHeights.keys()].sort()).toEqual(both)
		run('freeze')
		expect(sh.frozen.get('rowId')).toBe(ids(2, 0).row)
	})
})

describe('pasted formulas are shifted before they are resolved', () => {
	const paste = (src: { r: number; c: number }, a1Formula: string, g: RankRange) => {
		const t = setup()
		pastePayload(t.s, t.sheet, t.sel(g), { v: 1, src, cells: [[{ a1Formula }]] })
		return t
	}

	it('from far below this sheet, without growing it', () => {
		for (const n of [20_000, 5000]) {
			const { formula, lengths } = paste({ r: n - 1, c: 1 }, `=A${n}*2`, cell(0, 1))
			expect(formula(0, 1)).toBe('=A1*2')
			expect(lengths()).toEqual([100, 26])
		}
	})

	it('ranges and lines too; absolute references stay', () => {
		const f = '=SUM($A$1,A20000:B$3,20000:20001,$A:B)'
		const { formula, lengths } = paste({ r: 19_999, c: 1 }, f, cell(0, 2))
		expect(formula(0, 2)).toBe('=SUM($A$1,B1:C$3,1:2,$A:C)')
		expect(lengths()).toEqual([100, 26])
	})

	it('above the first row is #REF!', () => {
		expect(paste({ r: 4, c: 1 }, '=A1+1', cell(0, 1)).formula(0, 1)).toBe('=#REF!+1')
	})

	it('every tile gets its own shift', () => {
		const { formula } = paste({ r: 19_999, c: 1 }, '=A20000', { r0: 0, c0: 1, r1: 1, c1: 2 })
		expect([formula(0, 1), formula(1, 1), formula(0, 2), formula(1, 2)]).toEqual([
			'=A1',
			'=A2',
			'=B1',
			'=B2'
		])
	})
})

// vim: ts=4
