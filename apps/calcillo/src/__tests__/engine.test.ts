// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type CodecCtx, formulaFromInput } from '../engine/codec'
import { findNameId } from '../engine/deps'
import {
	Engine,
	type EngineUpdate,
	MAX_CACHED_CELLS,
	type RowChanges,
	type WorkbookInput
} from '../engine/engine'
import { MAX_OPS } from '../engine/parser'
import { parseNumber } from '../engine/value'
import { parseCellA1 } from '../model/a1'
import { RankMap } from '../model/axis'
import type { CellInput } from '../model/cell'
import {
	type CellKey,
	type ColId,
	cellKey,
	type NameId,
	type RowId,
	type SheetId,
	splitCellKey,
	toColId,
	toNameId,
	toRowId,
	toSheetId
} from '../model/ids'
import type { NamedRange } from '../model/records'

const S1 = toSheetId('sheet1_00000')
const S2 = toSheetId('sheet2_00000')
const pad = (i: number, n: number) => String(i).padStart(n, '0')
const NO: EngineUpdate = {
	cells: [],
	axisChanged: [],
	hiddenChanged: [],
	sheetsAdded: [],
	sheetsRemoved: []
}

interface SheetData {
	name: string
	rows: RowId[]
	cols: ColId[]
	cells: Map<CellKey, CellInput>
}

class Book implements WorkbookInput {
	sheets = new Map<SheetId, SheetData>()
	nameMap = new Map<NameId, NamedRange>()

	addSheet(id: SheetId, name: string, p: string): void {
		this.sheets.set(id, {
			name,
			rows: Array.from({ length: 10 }, (_, i) => toRowId(`${p}ro${pad(i, 6)}`)),
			cols: Array.from({ length: 5 }, (_, i) => toColId(`${p}${pad(i, 4)}`)),
			cells: new Map()
		})
	}
	sheetIds() {
		return this.sheets.keys()
	}
	sheetName(s: SheetId) {
		return this.sheets.get(s)?.name
	}
	axes(s: SheetId) {
		const d = this.sheets.get(s)
		return d && { rows: new RankMap(d.rows), cols: new RankMap(d.cols) }
	}
	cells(s: SheetId, rows?: Iterable<RowId>): Iterable<[CellKey, CellInput]> {
		const all = [...(this.sheets.get(s)?.cells ?? [])]
		if (!rows) return all
		const only = new Set(rows)
		return all.filter(([key]) => only.has(splitCellKey(key).row))
	}
	input(s: SheetId, k: CellKey) {
		return this.sheets.get(s)?.cells.get(k)
	}
	names() {
		return this.nameMap
	}

	codec(sheetId: SheetId): CodecCtx {
		const sheets = new Map<SheetId, string>()
		const axes = new Map()
		for (const [id, d] of this.sheets) {
			sheets.set(id, d.name)
			axes.set(id, this.axes(id))
		}
		return { sheetId, sheets, axes, names: this.nameMap }
	}
	ids(sheet: SheetId, a1: string): { row: RowId; col: ColId } {
		const p = parseCellA1(a1)
		const d = this.sheets.get(sheet)
		if (!p || !d) throw new Error(a1)
		return { row: d.rows[p.row], col: d.cols[p.col] }
	}
	/** Stores a literal, or a formula converted from A1 text; returns the cell key */
	put(sheet: SheetId, a1: string, v: string | number): CellKey {
		const { row, col } = this.ids(sheet, a1)
		const key = cellKey(row, col)
		let input: CellInput = { v }
		if (typeof v === 'string' && v.startsWith('=')) {
			const r = formulaFromInput(v, this.codec(sheet))
			if ('error' in r) throw new Error(r.error)
			input = { f: r.f }
		}
		this.sheets.get(sheet)?.cells.set(key, input)
		return key
	}
	range(name: string, sheet: SheetId, from: string, to: string): NamedRange {
		const a = this.ids(sheet, from)
		const b = this.ids(sheet, to)
		return { sheetId: sheet, r0: a.row, c0: a.col, r1: b.row, c1: b.col, name }
	}
}

function setup(
	cells: Record<string, string | number>,
	opts?: ConstructorParameters<typeof Engine>[0]
) {
	const book = new Book()
	book.addSheet(S1, 'Sheet1', 'a')
	for (const [a1, v] of Object.entries(cells)) book.put(S1, a1, v)
	const engine = new Engine(opts)
	engine.load(book)
	engine.recalc()
	const val = (a1: string, sheet = S1) => {
		const { row, col } = book.ids(sheet, a1)
		return engine.value(sheet, row, col)
	}
	const edit = (a1: string, v: string | number, sheet = S1) => {
		const key = book.put(sheet, a1, v)
		engine.update({ ...NO, cells: [{ sheet, key }] })
		return engine.recalc()
	}
	return { book, engine, val, edit }
}

const err = (code: string) => ({ err: code })

/** Engine options that stop every `recalc` after `n` evaluations */
const slices = (n: number) => {
	let t = 0
	return { sliceMs: n, clock: () => t++ }
}

/** Recalculates to the end; returns the number of `recalc` calls it took */
function finish(engine: Engine): number {
	let n = 0
	for (; n < 100 && engine.hasPending(); n++) engine.recalc()
	expect(engine.hasPending()).toBe(false)
	return n
}

describe('Engine — dirty closure', () => {
	it('recomputes only the dependent closure of an edited cell', () => {
		const { engine, val, edit } = setup({
			A1: 1,
			A2: 2,
			B1: '=A1*2',
			C1: '=B1+1',
			D1: '=2+3',
			E1: '=D1',
			F1: '=SUM(A1:A2)'
		})
		expect(engine.evalCount).toBe(5)
		expect(val('C1')).toBe(3)
		expect(val('E1')).toBe(5)

		engine.evalCount = 0
		const changed = edit('A1', 10)
		expect(engine.evalCount).toBe(3) // B1, C1, F1
		expect(val('C1')).toBe(21)
		expect(val('F1')).toBe(12)
		expect(changed.size).toBe(4) // A1 + the three formulas

		engine.evalCount = 0
		edit('A2', 5) // only read through the range
		expect(engine.evalCount).toBe(1)
		expect(val('F1')).toBe(15)

		engine.evalCount = 0
		edit('D1', '=3+3')
		expect(engine.evalCount).toBe(2)
		expect(val('E1')).toBe(6)
	})

	it('SUMIF depends on its whole stretched sum_range', () => {
		const { val, edit } = setup({
			A1: 1,
			A2: 2,
			A3: 3,
			B1: 10,
			B2: 20,
			B3: 30,
			C1: '=SUMIF(A1:A3,">0",B1)',
			C2: '=AVERAGEIF(A1:A3,">1",B1)'
		})
		expect(val('C1')).toBe(60)
		expect(val('C2')).toBe(25)
		edit('B2', 200)
		expect(val('C1')).toBe(240)
		expect(val('C2')).toBe(115)
		edit('B4', 1000) // outside the stretch
		expect(val('C1')).toBe(240)
	})

	it('flags a matrix result as a spill and shows its top-left value', () => {
		const { engine, book, val } = setup({ A1: 7, B2: 1, C1: '=A1:B2', C2: '=A1' })
		const { row, col } = book.ids(S1, 'C1')
		expect(val('C1')).toBe(7)
		expect(engine.spill(S1, row, col)).toBe(true)
		const c2 = book.ids(S1, 'C2')
		expect(engine.spill(S1, c2.row, c2.col)).toBe(false)
	})

	it('a blank reference reads as 0 at the top level', () => {
		const { val } = setup({ A1: '=B1' })
		expect(val('A1')).toBe(0)
	})
})

describe('Engine — cycles', () => {
	it('marks cycle members #CIRC! and keeps evaluating their dependents', () => {
		const { val } = setup({
			A1: '=B1',
			B1: '=A1',
			C1: '=A1',
			D1: '=D1+1',
			E1: '=IFERROR(A1,7)'
		})
		expect(val('A1')).toEqual(err('#CIRC!'))
		expect(val('B1')).toEqual(err('#CIRC!'))
		expect(val('D1')).toEqual(err('#CIRC!'))
		expect(val('C1')).toEqual(err('#CIRC!')) // propagated value, not a cycle member
		expect(val('E1')).toBe(7)
	})

	it('marks a cycle through whole columns', () => {
		const { val } = setup({ A1: '=B1', B1: '=SUM(A:A)', C1: '=SUM(A:C)' })
		for (const at of ['A1', 'B1', 'C1']) expect(val(at)).toEqual(err('#CIRC!'))
	})

	it('a broken cycle recovers', () => {
		const { val, edit } = setup({ A1: '=B1', B1: '=A1' })
		edit('B1', 4)
		expect(val('A1')).toBe(4)
	})

	it('marks a huge cycle without storing its edges', () => {
		const n = 3000 // n² edges
		const book = new Book()
		book.addSheet(S1, 'Sheet1', 'a')
		const sheet = book.sheets.get(S1) as SheetData
		sheet.rows = Array.from({ length: n }, (_, i) => toRowId(`aro${pad(i, 6)}`))
		const f = book.put(S1, 'A1', '=SUM(A:A)')
		const input = sheet.cells.get(f) as CellInput
		for (const row of sheet.rows) sheet.cells.set(cellKey(row, sheet.cols[0]), input)
		const engine = new Engine()
		engine.load(book)
		engine.recalc()
		const bad = sheet.rows.filter((row) => {
			const v = engine.value(S1, row, sheet.cols[0])
			return !(typeof v === 'object' && v && 'err' in v && v.err === '#CIRC!')
		})
		expect(bad).toEqual([])
	})
})

describe('Engine — row changes', () => {
	const changes = (added: RowId[], removed: RowId[]): RowChanges => ({
		added: new Set(added),
		removed: new Set(removed)
	})

	/** Three formulas on A1; `reads` gets the rows of each `cells` call, null for a whole sheet */
	function rows() {
		const t = setup({ A1: 1, C1: '=A1+1', C2: '=A1+2', C3: '=A1+3' })
		const data = t.book.sheets.get(S1) as SheetData
		const reads: (RowId[] | null)[] = []
		const read = t.book.cells.bind(t.book)
		t.book.cells = (s, only) => {
			reads.push(only ? [...only] : null)
			return read(s, only)
		}
		const update = (r: RowChanges | null) => {
			t.engine.update({ ...NO, axisChanged: [{ sheet: S1, rows: r }] })
			t.engine.recalc()
		}
		/** How many formulas an edit of A1 evaluates */
		const evals = (v: number) => {
			t.engine.evalCount = 0
			t.edit('A1', v)
			return t.engine.evalCount
		}
		return { ...t, data, reads, update, evals, c: data.cols[2] }
	}

	it('reads only the rows given, and drops the formulas of a deleted one', () => {
		const { engine, val, data, reads, update, evals, c } = rows()
		const gone = data.rows[1]
		const fresh = toRowId('new000001')
		data.rows.splice(1, 1)
		data.cells.delete(cellKey(gone, c))
		data.rows.push(fresh)
		data.cells.set(cellKey(fresh, c), data.cells.get(cellKey(data.rows[0], c)) as CellInput)
		update(changes([fresh], [gone]))
		expect(reads).toEqual([[fresh, gone]])
		expect(engine.value(S1, fresh, c)).toBe(2)
		expect(engine.value(S1, gone, c)).toBeNull()
		expect(evals(10)).toBe(3)
		expect([val('C1'), val('C2'), engine.value(S1, fresh, c)]).toEqual([11, 13, 11])
	})

	it('re-reads a row in both sets, and keeps the formulas of a removed one with cells', () => {
		const { engine, val, data, update, evals, c } = rows()
		const [first, second, third] = data.rows
		data.cells.set(cellKey(second, c), data.cells.get(cellKey(third, c)) as CellInput)
		update(changes([second], [second]))
		expect(val('C2')).toBe(4)
		// out of the order, but its cells are there: a new engine would load them too
		data.rows.splice(2, 1)
		update(changes([], [third]))
		expect(evals(10)).toBe(3)
		expect(engine.value(S1, third, c)).toBe(13)
		expect(engine.value(S1, first, c)).toBe(11)
	})

	it('null reads the whole sheet, a hidden line nothing', () => {
		const { engine, reads, update } = rows()
		update(null)
		expect(reads).toEqual([null])
		// the dependents are still due
		expect(engine.update({ ...NO, hiddenChanged: [S1] }).size).toBe(3)
		expect(reads).toHaveLength(1)
	})
})

describe('Engine — #REF! after structural deletes', () => {
	it('row delete at a range end is #REF!', () => {
		const { engine, book, val } = setup({ A1: 1, A2: 2, A3: 3, C1: '=SUM(A1:A3)' })
		book.sheets.get(S1)?.rows.splice(2, 1)
		engine.update({ ...NO, axisChanged: [{ sheet: S1, rows: null }] })
		engine.recalc()
		expect(val('C1')).toEqual(err('#REF!'))
	})

	it('sheet delete is #REF!, re-adding it restores the value', () => {
		const book = new Book()
		book.addSheet(S1, 'Sheet1', 'a')
		book.addSheet(S2, 'Sheet2', 'b')
		book.put(S2, 'A1', 5)
		book.put(S1, 'B1', '=Sheet2!A1+1')
		const engine = new Engine()
		engine.load(book)
		engine.recalc()
		const { row, col } = book.ids(S1, 'B1')
		expect(engine.value(S1, row, col)).toBe(6)

		const s2 = book.sheets.get(S2) as SheetData
		book.sheets.delete(S2)
		engine.update({ ...NO, sheetsRemoved: [S2] })
		engine.recalc()
		expect(engine.value(S1, row, col)).toEqual(err('#REF!'))

		book.sheets.set(S2, s2)
		engine.update({ ...NO, sheetsAdded: [S2] })
		engine.recalc()
		expect(engine.value(S1, row, col)).toBe(6)
	})
})

describe('Engine — names', () => {
	it('a name is a range dependency; a deleted name is #REF!', () => {
		const book = new Book()
		book.addSheet(S1, 'Sheet1', 'a')
		const N = toNameId('name_total_1')
		book.nameMap.set(N, book.range('Total', S1, 'A1', 'A3'))
		const engine = new Engine()
		const { row, col } = book.ids(S1, 'B1')
		book.put(S1, 'A1', 1)
		book.put(S1, 'A2', 2)
		book.put(S1, 'A3', 3)
		book.put(S1, 'B1', '=SUM(Total)')
		engine.load(book)
		engine.recalc()
		expect(engine.value(S1, row, col)).toBe(6)

		engine.evalCount = 0
		engine.update({ ...NO, cells: [{ sheet: S1, key: book.put(S1, 'A2', 20) }] })
		engine.recalc()
		expect(engine.evalCount).toBe(1)
		expect(engine.value(S1, row, col)).toBe(24)

		book.nameMap = new Map()
		engine.update({ ...NO, names: book.nameMap })
		engine.recalc()
		expect(engine.value(S1, row, col)).toEqual(err('#REF!'))
	})

	it.each([
		['a name as criteria range', '=SUMIF(Crit,1,B1)'],
		['a name as a short sum_range', '=SUMIF(A1:A3,1,Short)'],
		['names as both', '=AVERAGEIF(Crit,1,Short)*3'],
		['a computed sum_range', '=SUMIF(A1:A3,1,INDEX(B1:B1,1))']
	])('SUMIF follows the cells its sum_range stretches to: %s', (_name, formula) => {
		const book = new Book()
		book.addSheet(S1, 'Sheet1', 'a')
		book.nameMap.set(toNameId('name_crit_01'), book.range('Crit', S1, 'A1', 'A3'))
		book.nameMap.set(toNameId('name_short_1'), book.range('Short', S1, 'B1', 'B1'))
		for (const a1 of ['A1', 'A2', 'A3', 'B1', 'B2', 'B3']) book.put(S1, a1, 1)
		book.put(S1, 'D1', formula)
		const engine = new Engine()
		engine.load(book)
		engine.recalc()
		const { row, col } = book.ids(S1, 'D1')
		expect(engine.value(S1, row, col)).toBe(3)
		engine.update({ ...NO, cells: [{ sheet: S1, key: book.put(S1, 'B3', 10) }] })
		engine.recalc()
		expect(engine.value(S1, row, col)).toBe(12)
	})

	it('lookup ignores case, and the first of equal names wins', () => {
		const book = new Book()
		book.addSheet(S1, 'Sheet1', 'a')
		const [n1, n2] = [toNameId('name_first_1'), toNameId('name_second')]
		const names = new Map([
			[n1, book.range('Total', S1, 'A1', 'A1')],
			[n2, book.range('TOTAL', S1, 'A2', 'A2')]
		])
		expect([findNameId(names, 'tOtAl'), findNameId(names, 'other')]).toEqual([n1, undefined])
		expect(findNameId(names, 'total', n1)).toBe(n2)
		expect(findNameId(new Map(), 'total')).toBeUndefined()
	})

	it('an unknown identifier is #NAME? until a matching name exists', () => {
		const { engine, book, val } = setup({ A1: 4, C1: '=Foo*2' })
		expect(val('C1')).toEqual(err('#NAME?'))
		const names = new Map([[toNameId('name_foo_001'), book.range('foo', S1, 'A1', 'A1')]])
		engine.update({ ...NO, names })
		engine.recalc()
		expect(val('C1')).toBe(8)
	})
})

describe('Engine — volatile', () => {
	it('recomputes volatile cells and their dependents every pass', () => {
		const { engine } = setup({ D1: '=RAND()', E1: '=D1', F1: '=1+1' })
		engine.evalCount = 0
		engine.recalc()
		expect(engine.evalCount).toBe(2) // D1, E1 — not F1
		engine.recalc()
		expect(engine.evalCount).toBe(4)
	})
})

describe('Engine — step budget', () => {
	it('a formula larger than the whole budget is #VALUE!', () => {
		const { val } = setup({ A1: '=1+2+3+4' }, { maxSteps: 3 })
		expect(val('A1')).toEqual(err('#VALUE!'))
	})

	it('a formula with the most operators evaluates', () => {
		const { val } = setup({ A1: `=1${'+1'.repeat(MAX_OPS)}` })
		expect(val('A1')).toBe(MAX_OPS + 1)
	})

	it('operators on matrices are charged before they allocate', () => {
		const count = (n: number) =>
			setup({ A1: `=COUNT(-(OFFSET(B2,0,0,${n},1)*OFFSET(B2,0,0,1,${n})))` }).val('A1')
		expect(count(4000)).toEqual(err('#VALUE!'))
		expect(count(100)).toBe(10_000)
	})

	it('IRR and XIRR are charged for every try', () => {
		const cells: Record<string, string | number> = {}
		for (let i = 1; i <= 10; i++) {
			cells[`A${i}`] = i === 1 ? -100 : 20
			cells[`B${i}`] = 45000 + i * 365
		}
		for (const f of ['=IRR(A1:A10)', '=XIRR(A1:A10,B1:B10)']) {
			// enough to read the ranges several times over
			expect(setup({ ...cells, C1: f }, { maxSteps: 100 }).val('C1')).toEqual(err('#VALUE!'))
			expect(setup({ ...cells, C1: f }).val('C1')).toBeCloseTo(0.137, 3)
		}
	})

	it('an array that every element of another one re-reads is charged each time', () => {
		const cells: Record<string, string | number> = {}
		for (let i = 1; i <= 10; i++) cells[`A${i}`] = i
		const big = setup({ ...cells, B1: '=LARGE(A1:A10+0,A1:A10+0)' }, { maxSteps: 100 })
		expect(big.val('B1')).toEqual(err('#VALUE!'))
		const { val } = setup({ ...cells, B1: '=SUM(LARGE(A1:A5+0,{1,2}))' })
		expect(val('B1')).toBe(9)
	})

	it('long texts are charged for each element that reads them', () => {
		const last = (text: string, formula: string) =>
			setup({ A1: text, B1: formula }, { maxSteps: 1000 }).val('B1')
		const map = '=ROWS(SUBSTITUTE(A1,{"a";"b";"c";"d";"e"},"x"))'
		expect(last('x'.repeat(30_000), map)).toEqual(err('#VALUE!'))
		expect(last('short', map)).toBe(5)
		const cmp = '=ROWS(A1={"a";"b";"c";"d";"e"})'
		expect(last('x'.repeat(30_000), cmp)).toEqual(err('#VALUE!'))
		expect(last('short', cmp)).toBe(5)
	})

	it('WORKDAY is charged for the days it walks', () => {
		const cells: Record<string, string> = {}
		for (let i = 1; i <= 8; i++) cells[`A${i}`] = `=WORKDAY(${i},1000)`
		expect(setup(cells, { maxSteps: 800 }).val('A1')).toEqual(err('#VALUE!'))
		// each formula has the whole budget: together they take more than 2500
		const { engine, val } = setup(cells, { maxSteps: 2500 })
		expect(engine.hasPending()).toBe(false)
		expect(val('A1')).toBe(1399)
		expect(val('A8')).toBe(1406)
	})

	it('a wildcard is charged for its worst case', () => {
		const cells: Record<string, string | number> = { B1: '=COUNTIF(A1:A10,"*a*a*b")' }
		for (let i = 1; i <= 10; i++) cells[`A${i}`] = 'a'.repeat(30_000)
		expect(setup(cells, { maxSteps: 10_000 }).val('B1')).toEqual(err('#VALUE!'))
		for (let i = 1; i <= 10; i++) cells[`A${i}`] = 'aab'
		expect(setup(cells, { maxSteps: 50 }).val('B1')).toBe(10)
	})

	it('a split run gives the values of an unlimited one', () => {
		const cells: Record<string, string | number> = { E10: '=RAND()', D10: '=D9', D9: '=D10' }
		for (let i = 1; i <= 10; i++) {
			cells[`A${i}`] = `=${i}*2`
			cells[`B${i}`] = `=SUM(A$1:A${i})+A${i}`
			cells[`C${i}`] = `=B${11 - i}+B1`
		}
		const all = setup(cells, { random: () => 0.5 })
		const { engine, val } = setup(cells, { ...slices(1), random: () => 0.5 })
		expect(finish(engine)).toBeGreaterThan(3)
		for (const a1 of Object.keys(cells)) expect([a1, val(a1)]).toEqual([a1, all.val(a1)])
	})

	it('an update between two passes is seen by the resumed run', () => {
		const cells: Record<string, string | number> = { A1: 1 }
		for (let i = 2; i <= 10; i++) cells[`A${i}`] = `=A${i - 1}+1`
		const { book, engine, val } = setup(cells, slices(4))
		expect(engine.hasPending()).toBe(true)
		expect([val('A5'), val('A6')]).toEqual([5, null])
		// A9 now reads a formula that is still waiting, and A1 dirties what was already computed
		const keys = [
			book.put(S1, 'A1', 100),
			book.put(S1, 'B1', '=A8*2'),
			book.put(S1, 'A9', '=B1')
		]
		engine.update({ ...NO, cells: keys.map((key) => ({ sheet: S1, key })) })
		finish(engine)
		expect([val('A8'), val('B1'), val('A9'), val('A10')]).toEqual([107, 214, 214, 215])
	})

	it('a cell read directly and through a range is evaluated once, in order', () => {
		const { engine, val, edit } = setup({
			A1: 1,
			A2: '=A1+1',
			A3: '=A2+1',
			B1: '=SUM(A1:A3)+A3+SUM(A2:A3)',
			C1: '=B1+A3'
		})
		engine.evalCount = 0
		edit('A1', 2)
		expect(engine.evalCount).toBe(4)
		expect([val('B1'), val('C1')]).toEqual([20, 24])
	})
})

describe('Engine — failing formulas', () => {
	it('a text past the cell limit is #VALUE!, and later edits still recalculate', () => {
		const book = new Book()
		book.addSheet(S1, 'Sheet1', 'a')
		const d = book.sheets.get(S1)
		if (d) d.rows = Array.from({ length: 50 }, (_, i) => toRowId(`aro${pad(i, 6)}`))
		book.put(S1, 'A1', 'x')
		for (let i = 2; i <= 41; i++) book.put(S1, `A${i}`, `=A${i - 1}&A${i - 1}`)
		book.put(S1, 'B1', '=TEXTJOIN(",",TRUE,REPT("x",30000),REPT("y",30000))')
		const engine = new Engine()
		engine.load(book)
		engine.recalc()
		const val = (a1: string) => {
			const { row, col } = book.ids(S1, a1)
			return engine.value(S1, row, col)
		}
		expect(val('A3')).toBe('xxxx')
		expect(val('A41')).toEqual(err('#VALUE!'))
		expect(val('B1')).toEqual(err('#VALUE!'))
		engine.update({ ...NO, cells: [{ sheet: S1, key: book.put(S1, 'A1', '') }] })
		engine.recalc()
		expect(val('A41')).toBe('')
	})

	it('an unexpected throw is #VALUE! for that formula only', () => {
		const log = console.error
		const logged: unknown[] = []
		console.error = (...a: unknown[]) => logged.push(a)
		try {
			const random = () => {
				throw new RangeError('boom')
			}
			const { val } = setup({ A1: '=RAND()', A2: '=1+1' }, { random })
			expect(val('A1')).toEqual(err('#VALUE!'))
			expect(val('A2')).toBe(2)
			expect(logged.length).toBe(1)
		} finally {
			console.error = log
		}
	})
})

describe('numbers from peers', () => {
	it('an OFFSET past any sheet ends in an error, and the other formulas still evaluate', () => {
		const { val } = setup({
			A2: '=SUM(OFFSET(A1,"1e999",0,1,2))',
			A3: '=SUM(OFFSET(A1,1e300,0,1,2))',
			A4: '=SUM(OFFSET(A1,0,0,1e300,2))',
			A5: '=1+1'
		})
		expect(val('A2')).toEqual(err('#VALUE!'))
		expect(val('A3')).toEqual(err('#REF!'))
		expect(val('A4')).toHaveProperty('err')
		expect(val('A5')).toBe(2)
	})

	it('a stored number that is not finite reads as #NUM!', () => {
		expect(setup({ A1: Number.NaN, A2: '=A1+1' }).val('A2')).toEqual(err('#NUM!'))
	})

	it('parseNumber takes linear time', () => {
		const t0 = performance.now()
		expect(parseNumber(`${'1'.repeat(300_000)}x`)).toBeUndefined()
		expect(performance.now() - t0).toBeLessThan(500)
		expect(['1.', '.5', '1.5e3', '12%', '1e999', '.'].map(parseNumber)).toEqual([
			1,
			0.5,
			1500,
			0.12,
			undefined,
			undefined
		])
	})
})

describe('Engine — references built at run time', () => {
	it('a computed range depends on the cells between its ends', () => {
		const { val, edit } = setup({ A1: 1, C1: 1, D1: '=SUM(A1:INDEX(C1:C3,1))' })
		expect(val('D1')).toBe(2)
		edit('B1', 10)
		expect(val('D1')).toBe(12)
	})

	const cells: [string, string | number][] = [
		['D1', '=INDIRECT("A3")'],
		['D2', '=SUM(OFFSET(A1,0,0,3,1))'],
		['D3', '=D1+D2'],
		['A1', '=1+1'],
		['A2', '=A1+1'],
		['A3', '=A2+1']
	]
	it.each([
		['forwards', cells],
		['backwards', [...cells].reverse()]
	])('read computed values on the first pass, loaded %s', (_, list) => {
		const { engine, val } = setup(Object.fromEntries(list))
		expect([val('D1'), val('D2'), val('D3')]).toEqual([4, 9, 13])
		expect(engine.hasPending()).toBe(false)
	})

	it.each([false, true])('a long chain behind INDIRECT (reversed: %s)', (reversed) => {
		const N = 20_000
		const book = new Book()
		book.addSheet(S1, 'Sheet1', 'a')
		const d = book.sheets.get(S1)
		if (!d) throw new Error('no sheet')
		d.rows = Array.from({ length: N }, (_, i) => toRowId(`aro${pad(i, 6)}`))
		const axes = { rows: new RankMap(d.rows), cols: new RankMap(d.cols) }
		book.axes = () => axes
		const at = (r: number) => cellKey(d.rows[r], d.cols[0])
		const list: [CellKey, CellInput][] = [
			[cellKey(d.rows[0], d.cols[1]), { f: `=INDIRECT("A${N}")` }],
			[at(0), { v: 1 }]
		]
		const f = formulaFromInput('=A1+1', book.codec(S1))
		if ('error' in f) throw new Error(f.error)
		for (let r = 1; r < N; r++) list.push([at(r), { f: f.f.replace(d.rows[0], d.rows[r - 1]) }])
		d.cells = new Map(reversed ? list.reverse() : list)
		const engine = new Engine()
		engine.load(book)
		engine.recalc()
		expect(engine.value(S1, d.rows[0], d.cols[1])).toBe(N)
		expect(engine.hasPending()).toBe(false)
	})

	it('INDIRECT finds sheets by name, reading each name once per pass', () => {
		const { book, engine } = setup({})
		book.addSheet(S2, 'Data', 'b')
		book.put(S2, 'A1', 7)
		const keys = ['A1', 'A2', 'A3', 'A4'].map((a1) => book.put(S1, a1, '=INDIRECT("data!A1")'))
		const read: SheetId[] = []
		const sheetName = book.sheetName.bind(book)
		book.sheetName = (id) => {
			read.push(id)
			return sheetName(id)
		}
		engine.load(book)
		engine.recalc()
		const values = () =>
			keys.map((k) => {
				const { row, col } = splitCellKey(k)
				return engine.value(S1, row, col)
			})
		expect(values()).toEqual([7, 7, 7, 7])
		expect(read).toEqual([S1, S2])

		// no `update`: a rename must not depend on being reported
		const data = book.sheets.get(S2)
		if (data) data.name = 'Costs'
		engine.recalc()
		expect(values()).toEqual(Array(4).fill(err('#REF!')))
		book.put(S1, 'A1', '=INDIRECT("COSTS!A1")')
		engine.update({ ...NO, cells: [{ sheet: S1, key: keys[0] }] })
		engine.recalc()
		expect(values()[0]).toBe(7)
	})

	it('a loop through INDIRECT is #CIRC!', () => {
		const { val } = setup({
			A1: '=INDIRECT("B1")',
			B1: '=A1+1',
			C1: '=INDIRECT("C1")',
			D1: '=1'
		})
		expect(val('A1')).toEqual(err('#CIRC!'))
		expect(val('B1')).toEqual(err('#CIRC!'))
		expect(val('C1')).toEqual(err('#CIRC!'))
		expect(val('D1')).toBe(1)
	})

	it('a chain behind INDIRECT spread over many slices still resolves', () => {
		const list: Record<string, string | number> = { B1: '=INDIRECT("A9")', A1: 1 }
		for (let i = 2; i <= 9; i++) list[`A${i}`] = `=A${i - 1}+1`
		const { engine, val } = setup(list, slices(1))
		expect(finish(engine)).toBeGreaterThan(3)
		expect([val('A9'), val('B1')]).toEqual([9, 9])
	})
})

describe('Engine — range cache', () => {
	/** Counts the reads of each literal cell from here on */
	const countReads = (book: Book) => {
		const reads = new Map<CellKey, number>()
		const input = book.input.bind(book)
		book.input = (s, k) => {
			reads.set(k, (reads.get(k) ?? 0) + 1)
			return input(s, k)
		}
		return reads
	}

	it('a range that many formulas read is read once', () => {
		const cells: Record<string, string | number> = { A1: 1, A2: 2, A3: 3 }
		for (let r = 1; r <= 10; r++) cells[`B${r}`] = '=SUM(A$1:A$3)+COUNTIF(A$1:A$3,">1")'
		const { book, engine, val } = setup(cells)
		const reads = countReads(book)
		engine.load(book)
		engine.recalc()
		expect([val('B1'), val('B10')]).toEqual([8, 8])
		expect([...reads.values()]).toEqual([1, 1, 1])
	})

	it('an edit inside a cached range changes every reader', () => {
		const cells: Record<string, string | number> = { A1: 1, A2: 1, A3: 1 }
		for (let r = 1; r <= 10; r++) cells[`B${r}`] = '=SUM(A$1:A$3)'
		const { engine, val, edit } = setup(cells, slices(4))
		const all = () => Array.from({ length: 10 }, (_, i) => val(`B${i + 1}`))
		// in the middle of a run, while the range is cached
		expect(engine.hasPending()).toBe(true)
		edit('A1', 10)
		finish(engine)
		expect(all()).toEqual(Array(10).fill(12))
		// after the run
		edit('A2', 20)
		finish(engine)
		expect(all()).toEqual(Array(10).fill(31))
	})

	it('a formula of the range that is calculated later in the run counts', () => {
		// the static order does not know that B1 and B2 need A3
		const list: [string, string | number][] = [
			['B1', '=SUM(INDIRECT("A1:A3"))'],
			['B2', '=SUM(INDIRECT("A1:A3"))'],
			['A1', 1],
			['A2', 2],
			['A3', '=A2*5'],
			['B3', '=SUM(A1:A3)']
		]
		for (const cells of [list, [...list].reverse()]) {
			const { val, edit } = setup(Object.fromEntries(cells))
			expect([val('B1'), val('B2'), val('B3')]).toEqual([13, 13, 13])
			edit('A2', 3)
			expect([val('B1'), val('B2'), val('B3')]).toEqual([19, 19, 19])
		}
	})

	describe('limit', () => {
		/** Evaluates one SUM after the other, each over a tenth of the limit × `cols` cells */
		const readsOf = (...cols: number[]) => {
			const { book, engine, val } = setup({}, { maxSteps: Number.MAX_SAFE_INTEGER })
			const key = book.put(S1, 'A3', 7)
			const at = (i: number) => `${'ABCDE'[i]}1`
			for (const [i, w] of cols.entries()) {
				const sum = `=SUM(OFFSET(A2,0,0,${MAX_CACHED_CELLS / 10},${w}))`
				book.put(S1, at(i), i ? `${sum}+0*${at(i - 1)}` : sum) // this fixes the order
			}
			const reads = countReads(book)
			engine.load(book)
			engine.recalc()
			expect(cols.map((_, i) => val(at(i)))).toEqual(cols.map(() => 7))
			return reads.get(key)
		}

		it('empties the cache when the next range does not fit', () => {
			expect(readsOf(2, 3, 2)).toBe(2)
			expect(readsOf(6, 7, 6)).toBe(3)
		})

		it('does not keep a range above it, and leaves the others', () => {
			expect(readsOf(1, 11, 1)).toBe(2)
			expect(readsOf(11, 11)).toBe(2)
		})
	})
})

describe('Engine — volatile formulas spread over slices', () => {
	const many = () => {
		const list: Record<string, string | number> = { E1: 1 }
		for (let r = 1; r <= 10; r++)
			for (const c of ['A', 'B', 'C']) list[`${c}${r}`] = '=INDIRECT("E1")+1'
		return list
	}

	it('all finish in a bounded number of passes', () => {
		const { engine, val } = setup(many(), slices(3))
		expect(engine.hasPending()).toBe(true)
		expect(finish(engine)).toBeLessThan(12)
		for (const c of ['A1', 'B5', 'C10']) expect(val(c)).toBe(2)
	})

	it('are due after any change, and nothing is when there are none', () => {
		for (const [f, due] of [
			['=INDIRECT("E1")', true],
			['=E1', false]
		] as const) {
			const { engine } = setup({ A1: f, E1: 1 })
			engine.update({ ...NO, axisChanged: [{ sheet: S2, rows: null }] })
			expect([f, engine.hasPending()]).toEqual([f, due])
		}
	})

	it('an edit in the middle gets a fresh volatile pass', () => {
		const { engine, val, edit } = setup(many(), slices(3))
		engine.recalc()
		expect(engine.hasPending()).toBe(true)
		edit('E1', 5)
		expect(finish(engine)).toBeLessThan(24)
		for (const c of ['A1', 'B5', 'C10']) expect(val(c)).toBe(6)
	})
})

describe('ROW, COLUMN, ROWS and COLUMNS', () => {
	it('do not depend on the values of their reference', () => {
		const { engine, val, edit } = setup({
			A1: '=ROW(A1)',
			B2: '=COLUMN(A1:C3)',
			C1: '=ROWS(C$1:C1)',
			C2: '=ROWS(C$1:C2)',
			C3: '=ROWS(C$1:C3)',
			D1: '=COLUMNS(A:D)',
			E1: 1
		})
		expect([val('A1'), val('C1'), val('C2'), val('C3'), val('D1')]).toEqual([1, 1, 2, 3, 4])
		expect(val('B2')).not.toEqual(err('#CIRC!'))
		engine.evalCount = 0
		edit('E1', 2)
		expect(engine.evalCount).toBe(0)
	})

	it('still depend on the structure of the sheet', () => {
		const { book, engine, val } = setup({
			C1: '=ROWS(C$1:C1)',
			C3: '=ROWS(C$1:C3)',
			D3: '=ROW(A3)'
		})
		const rows = book.sheets.get(S1)?.rows
		rows?.splice(1, 0, toRowId('new000001'))
		engine.update({ ...NO, axisChanged: [{ sheet: S1, rows: null }] })
		engine.recalc()
		expect([val('C1'), val('C4'), val('D4')]).toEqual([1, 4, 4])
	})

	it('take a name without reading its cells', () => {
		const { book, engine, val } = setup({ A1: 1 })
		book.nameMap.set(toNameId('name_block_1'), book.range('Block', S1, 'A1', 'B3'))
		book.put(S1, 'B2', '=ROWS(Block)')
		engine.load(book)
		engine.recalc()
		expect(val('B2')).toBe(3)
	})

	it('still read an argument that is not a plain reference', () => {
		const { val, edit } = setup({
			A1: 1,
			B1: '=ROWS(INDEX(C1:D5,0,A1))',
			E1: '=ROW(OFFSET(A1,A1,0))'
		})
		expect([val('B1'), val('E1')]).toEqual([5, 2])
		edit('A1', 2)
		expect(val('E1')).toBe(3)
	})
})

// vim: ts=4
