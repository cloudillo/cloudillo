// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Evaluation order over range nodes, against a brute-force reference, and its visit limit

import { DepGraph, engineKey, type RangeDep } from '../engine/deps'
import { Engine } from '../engine/engine'
import { RankMap } from '../model/axis'
import type { CellInput } from '../model/cell'
import { type CellKey, cellKey, generateColIds, generateRowIds, toSheetId } from '../model/ids'

const S = toSheetId('sheet1_00000')

function mulberry32(seed: number): () => number {
	let a = seed >>> 0
	return () => {
		a = (a + 0x6d2b79f5) >>> 0
		let t = a
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

type Pos = readonly [row: number, col: number]
/** By rank, ends included; a missing pair is the whole axis */
interface Rng {
	rows?: readonly [number, number]
	cols?: readonly [number, number]
}
interface Refs {
	at: Pos
	cells: Pos[]
	ranges: Rng[]
}

function build(nRows: number, nCols: number, formulas: readonly Refs[]) {
	const rows = generateRowIds(nRows)
	const cols = generateColIds(nCols)
	const axes = { rows: new RankMap(rows), cols: new RankMap(cols) }
	const key = ([r, c]: Pos) => engineKey(S, cellKey(rows[r], cols[c]))
	const graph = new DepGraph()
	for (const f of formulas) {
		const ranges = f.ranges.map(
			(x): RangeDep => ({
				sheet: S,
				rows: x.rows && [rows[x.rows[0]], rows[x.rows[1]]],
				cols: x.cols && [cols[x.cols[0]], cols[x.cols[1]]]
			})
		)
		const cells = f.cells.map(key)
		graph.set(key(f.at), { cells, ranges, names: [], sheets: new Set([S]), volatile: false })
	}
	const order = (seeds: readonly Pos[], maxVisits?: number) =>
		graph.order(seeds.map(key), () => axes, maxVisits)
	return { graph, key, order }
}

const within = (v: number, pair?: readonly [number, number]) =>
	!pair || (v >= pair[0] && v <= pair[1])
const reads = (f: Refs, [r, c]: Pos) =>
	f.cells.some((x) => x[0] === r && x[1] === c) ||
	f.ranges.some((x) => within(r, x.rows) && within(c, x.cols))

/** Everything reachable from `from` over the edges cell → formula reading it */
function closure(formulas: readonly Refs[], from: readonly Pos[]): Set<Refs> {
	const out = new Set<Refs>()
	const todo = [...from]
	for (let at = todo.pop(); at; at = todo.pop()) {
		for (const f of formulas) {
			if (out.has(f) || !reads(f, at)) continue
			out.add(f)
			todo.push(f.at)
		}
	}
	return out
}

/** Orders `seeds` and checks the result against the reference */
function check(nRows: number, nCols: number, formulas: readonly Refs[], seeds: readonly Pos[]) {
	const { key, order } = build(nRows, nCols, formulas)
	const got = order(seeds)
	const reached = closure(formulas, seeds)
	for (const f of formulas) {
		if (seeds.some((s) => s[0] === f.at[0] && s[1] === f.at[1])) reached.add(f)
	}
	const cyclic = [...reached].filter((f) => closure(formulas, [f.at]).has(f))

	expect(got.exceeded).toBe(false)
	expect([...got.order].sort()).toEqual([...reached].map((f) => key(f.at)).sort())
	expect([...got.cyclic].sort()).toEqual(cyclic.map((f) => key(f.at)).sort())
	const pos = new Map(got.order.map((k, i) => [k, i]))
	const at = (f: Refs) => pos.get(key(f.at)) as number
	const late: string[] = []
	for (const f of reached) {
		if (got.cyclic.has(key(f.at))) continue // not evaluated, it may come at any time
		for (const p of reached) {
			if (reads(f, p.at) && at(p) > at(f)) late.push(`${p.at} after its reader ${f.at}`)
		}
	}
	expect(late).toEqual([])
	return { order: got.order, cyclic: cyclic.length, key }
}

// A1: =SUM(A:A)  B1: =B1  A2: =IFERROR(B1,1)  C1: =IFERROR(SUM(A:A),0)
const A: Rng = { cols: [0, 0] }
const TWO_CYCLES: Refs[] = [
	{ at: [0, 0], cells: [], ranges: [A] },
	{ at: [0, 1], cells: [[0, 1]], ranges: [] },
	{ at: [1, 0], cells: [[0, 1]], ranges: [] },
	{ at: [0, 2], cells: [], ranges: [A] }
]

describe('DepGraph.order', () => {
	it('agrees with a brute-force reference on random sheets', () => {
		const ROWS = 6
		const COLS = 4
		let withCycle = 0
		let without = 0
		for (let seed = 1; seed <= 200; seed++) {
			const rnd = mulberry32(seed)
			const int = (n: number) => Math.floor(rnd() * n)
			const pair = (n: number): [number, number] => {
				const a = int(n)
				return [a, Math.min(n - 1, a + int(3))]
			}
			const density = 0.1 + (seed % 5) * 0.12
			const formulas: Refs[] = []
			const seeds: Pos[] = []
			for (let r = 0; r < ROWS; r++) {
				for (let c = 0; c < COLS; c++) {
					if (rnd() < 0.3) seeds.push([r, c])
					if (rnd() >= density) continue
					const f: Refs = { at: [r, c], cells: [], ranges: [] }
					for (let n = 1 + int(3); n > 0; n--) {
						const kind = rnd()
						if (kind < 0.5) f.cells.push([int(ROWS), int(COLS)])
						else if (kind < 0.7) f.ranges.push({ rows: pair(ROWS), cols: pair(COLS) })
						else if (kind < 0.85) f.ranges.push({ cols: pair(COLS) })
						else if (kind < 0.95) f.ranges.push({ rows: pair(ROWS) })
						else f.ranges.push({})
					}
					// the same range twice in one formula
					if (f.ranges.length && rnd() < 0.2) f.ranges.push(f.ranges[0])
					// left to chance hardly any sheet is free of cycles, so every second one is made so
					if (seed % 2 && closure([...formulas, f], [f.at]).has(f)) continue
					formulas.push(f)
				}
			}
			try {
				if (check(ROWS, COLS, formulas, seeds).cyclic) withCycle++
				else without++
			} catch (e) {
				console.error(`seed ${seed}:`, JSON.stringify({ formulas, seeds }))
				throw e
			}
		}
		// both kinds were tried
		expect(withCycle).toBeGreaterThan(20)
		expect(without).toBeGreaterThan(20)
	})

	it('a range on a cycle still waits for a formula that only depends on another cycle', () => {
		const seeds = TWO_CYCLES.map((f) => f.at)
		const { order, cyclic, key } = check(3, 3, TWO_CYCLES, seeds)
		expect(cyclic).toBe(2)
		expect(order.indexOf(key([1, 0]))).toBeLessThan(order.indexOf(key([0, 2])))
	})

	it('visits whole-column ranges in linear time', () => {
		const N = 40_000
		const formulas = Array.from(
			{ length: N },
			(_, r): Refs => ({ at: [r, 2], cells: [[r, 0]], ranges: [{ cols: [0, 1] }] })
		)
		const { graph, order } = build(N, 3, formulas)
		// A1 is what leads to the range; the formulas themselves are outside it
		expect(order([...formulas.map((f) => f.at), [0, 0]]).order).toHaveLength(N)
		expect(graph.orderVisits).toBeGreaterThan(N)
		expect(graph.orderVisits).toBeLessThan(20 * N)
	})

	it('gives up at every point of the work with all seeded formulas', () => {
		const { graph, key, order } = build(3, 3, TWO_CYCLES)
		const seeds = TWO_CYCLES.map((f) => f.at)
		const all = seeds.map(key).sort()
		expect(order(seeds).exceeded).toBe(false)
		const visits = graph.orderVisits
		expect(visits).toBeGreaterThan(0)
		for (let max = 0; max < visits; max++) {
			const got = order(seeds, max)
			expect([max, got.exceeded]).toEqual([max, true])
			expect([...got.order].sort()).toEqual(all)
		}
		expect(order(seeds, visits).exceeded).toBe(false)
	})
})

describe('Engine — order visit limit', () => {
	const N = 20
	/** A: 1, B: =SUM(A{i}:A{N}), every range distinct */
	const setup = (maxOrderVisits?: number) => {
		const rows = generateRowIds(N)
		const [a, b] = generateColIds(2)
		const cells = new Map<CellKey, CellInput>()
		for (const row of rows) {
			cells.set(cellKey(row, a), { v: 1 })
			cells.set(cellKey(row, b), { f: `SUM(⟦r:${row},c:${a}⟧:⟦r:${rows[N - 1]},c:${a}⟧)` })
		}
		const axes = { rows: new RankMap(rows), cols: new RankMap([a, b]) }
		const engine = new Engine({ maxOrderVisits })
		engine.load({
			sheetIds: () => [S],
			sheetName: () => 'Sheet1',
			axes: () => axes,
			cells: () => cells,
			input: (_s, key) => cells.get(key),
			names: () => new Map()
		})
		const changed = engine.recalc()
		return { engine, changed, values: rows.map((row) => engine.value(S, row, b)) }
	}

	it('has no effect below it', () => {
		const { engine, values } = setup()
		expect(values).toEqual(Array.from({ length: N }, (_, i) => N - i))
		expect(engine.hasPending()).toBe(false)
	})

	// finding the formulas takes N² = 400 visits, sorting them as many again
	it.each([10, 500])('gives #VALUE! above %i visits and leaves nothing pending', (max) => {
		const { engine, changed, values } = setup(max)
		expect(values).toEqual(Array.from({ length: N }, () => ({ err: '#VALUE!' })))
		expect(changed.size).toBe(N)
		expect(engine.evalCount).toBe(0)
		expect(engine.hasPending()).toBe(false)
	})
})

// vim: ts=4
