// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The recalc engine. Yjs-free: it reads inputs through `WorkbookInput` and
// holds computed values in memory only — it never writes to the document.

import type { CellInput } from '../model/cell'
import {
	type CellKey,
	type ColId,
	cellKey,
	type NameId,
	type RowId,
	type SheetId,
	splitCellKey
} from '../model/ids'
import type { RankRange } from '../model/range'
import type { NamedRange } from '../model/records'
import type { AstNode } from './ast'
import type { SheetAxes } from './codec'
import {
	collectPrecedents,
	DepGraph,
	engineKey,
	findNameId,
	MAX_ORDER_VISITS,
	nameKey,
	textKey
} from './deps'
import { BudgetExceeded, type EvalCtx, evaluate, readRange, resolveNameRef } from './eval'
import { parse } from './parser'
import {
	ERR,
	inputValue,
	isMatrix,
	MAX_TEXT,
	type Matrix,
	type Scalar,
	sameScalar,
	topLeft,
	type Value
} from './value'

/**
 * Read access to the workbook's inputs, implemented by the session over Yjs. The engine keeps
 * it after `load` and re-reads through it on `update`, so it must reflect the current document.
 */
export interface WorkbookInput {
	sheetIds(): Iterable<SheetId>
	sheetName(sheet: SheetId): string | undefined
	/** Current rank maps (cache them per axis revision); undefined for a missing sheet */
	axes(sheet: SheetId): SheetAxes | undefined
	/** With `rows` only their cells are needed; giving more is allowed, only slower */
	cells(sheet: SheetId, rows?: Iterable<RowId>): Iterable<[CellKey, CellInput]>
	input(sheet: SheetId, key: CellKey): CellInput | undefined
	names(): ReadonlyMap<NameId, NamedRange>
	/** Whether the user hid the row (SUBTOTAL 101-111); absent means every row is visible */
	rowHidden?(sheet: SheetId, row: RowId): boolean
}

export interface CellChange {
	sheet: SheetId
	key: CellKey
}

/** Rows that came, went, or had all their cells replaced; a row may be in both sets */
export interface RowChanges {
	added: Set<RowId>
	removed: Set<RowId>
}

export interface AxisChange {
	sheet: SheetId
	/** null: not known, or the columns changed; the whole sheet is read again */
	rows: RowChanges | null
}

export interface EngineUpdate {
	cells: CellChange[]
	axisChanged: AxisChange[]
	/** Sheets where only lines were hidden or shown (SUBTOTAL 101-111): no input is read again */
	hiddenChanged: SheetId[]
	sheetsAdded: SheetId[]
	sheetsRemoved: SheetId[]
	/** The full current names map, when it changed */
	names?: ReadonlyMap<NameId, NamedRange>
}

export interface EngineOptions {
	now?: () => number
	random?: () => number
	/** Steps one evaluation of a formula may take (see `EvalCtx.budget`); beyond it: #VALUE! */
	maxSteps?: number
	/** Rectangle checks and edge visits to find the evaluation order of a pass */
	maxOrderVisits?: number
	/**
	 * Milliseconds after which `recalc` stops, to be called again (see `hasPending`); by default it
	 * runs to the end. It decides when a value is ready, never what the value is
	 */
	sliceMs?: number
	/** Milliseconds, for `sliceMs` only; formulas get `now` */
	clock?: () => number
}

export const MAX_STEPS = 5_000_000
/** Cells the range cache may hold, all matrices together */
export const MAX_CACHED_CELLS = 2_000_000

/** A recalculation in progress: it takes as many `recalc` calls as `sliceMs` makes of it */
interface Run {
	/** Formulas to evaluate, the next one last; one that is done may be on it again */
	stack: string[]
	/** Started formulas, each waiting for the ones above it on the stack */
	open: Set<string>
	/** Formulas that have no current value yet */
	waiting: Set<string>
	cyclic: ReadonlySet<string>
}

interface Formula {
	f: string
	ast: AstNode
	sheet: SheetId
	row: RowId
	col: ColId
}

/** A formula read cells this pass has not computed yet; `keys` are all it met at once */
class NotReady extends Error {
	constructor(readonly keys: readonly string[]) {
		super()
	}
}

function sameName(a: NamedRange, b: NamedRange): boolean {
	return (
		a.name === b.name &&
		a.sheetId === b.sheetId &&
		a.r0 === b.r0 &&
		a.c0 === b.c0 &&
		a.r1 === b.r1 &&
		a.c1 === b.c1
	)
}

export class Engine {
	/** Formula evaluations since construction (instrumentation; tests reset it) */
	evalCount = 0

	private src: WorkbookInput | undefined
	private names: ReadonlyMap<NameId, NamedRange> = new Map()
	private readonly formulas = new Map<string, Formula>()
	private readonly values = new Map<string, Scalar>()
	private readonly spills = new Set<string>()
	private readonly graph = new DepGraph()
	private readonly pending = new Set<string>()
	/** Stopped by the clock, for the next `recalc` to go on with; `pending` is empty meanwhile */
	private run: Run | null = null
	/** `run.waiting`, but only inside `recalc`: between slices a reader gets the old value */
	private waiting: Set<string> | null = null
	/** Volatile formulas have not been seeded since the last `load` or `update` */
	private volatileDue = false
	/** Lower-cased sheet name → id, made when a pass first needs it */
	private sheetsByName: Map<string, SheetId> | null = null
	/** Complete matrices read during this run, by sheet and ranks; shared, so never change one */
	private readonly ranges = new Map<string, Matrix>()
	private cachedCells = 0
	private readonly now: () => number
	private readonly random: () => number
	private readonly maxSteps: number
	private readonly maxOrderVisits: number
	private readonly sliceMs: number
	private readonly clock: () => number

	constructor(opts: EngineOptions = {}) {
		this.maxOrderVisits = opts.maxOrderVisits ?? MAX_ORDER_VISITS
		this.sliceMs = opts.sliceMs ?? Number.POSITIVE_INFINITY
		this.clock = opts.clock ?? (() => performance.now())
		this.now = opts.now ?? Date.now
		this.random = opts.random ?? Math.random
		this.maxSteps = opts.maxSteps ?? MAX_STEPS
	}

	/** Replace everything; every formula is pending until the next `recalc` */
	load(input: WorkbookInput): void {
		this.src = input
		this.names = input.names()
		for (const ek of this.formulas.keys()) this.graph.remove(ek)
		this.formulas.clear()
		this.values.clear()
		this.spills.clear()
		this.pending.clear()
		this.run = null
		this.dropRanges()
		this.volatileDue = true
		for (const sheet of input.sheetIds()) this.addSheet(sheet, this.pending)
	}

	/** Absorb input changes (re-read through `WorkbookInput`); returns the keys newly dirty */
	update(ch: EngineUpdate): Set<string> {
		const src = this.source()
		// the change may alter the order: what is left starts over in a new run
		if (this.run) for (const k of this.run.waiting) this.pending.add(k)
		this.run = null
		this.dropRanges()
		const seeds = new Set<string>()
		const addAll = (keys: Iterable<string>) => {
			for (const k of keys) seeds.add(k)
		}
		for (const sheet of ch.sheetsRemoved) {
			for (const ek of [...this.formulas.keys()])
				if (ek.startsWith(sheet)) this.removeFormula(ek)
			addAll(this.graph.sheetDependents(sheet))
		}
		for (const sheet of ch.sheetsAdded) {
			this.addSheet(sheet, seeds)
			addAll(this.graph.sheetDependents(sheet))
		}
		for (const { sheet, key } of ch.cells) {
			const ek = engineKey(sheet, key)
			const input = src.input(sheet, key)
			if (input && 'f' in input) this.setFormula(ek, sheet, key, input.f)
			else if (this.formulas.has(ek)) this.removeFormula(ek)
			seeds.add(ek)
		}
		for (const { sheet, rows } of ch.axisChanged) {
			addAll(this.graph.sheetDependents(sheet))
			this.resyncSheet(sheet, rows, seeds)
		}
		for (const sheet of ch.hiddenChanged) addAll(this.graph.sheetDependents(sheet))
		if (ch.names) {
			const prev = this.names
			const next = ch.names
			this.names = next
			const keys = new Set<string>()
			for (const id of new Set([...prev.keys(), ...next.keys()])) {
				const a = prev.get(id)
				const b = next.get(id)
				if (a && b && sameName(a, b)) continue
				keys.add(nameKey(id))
				if (a) keys.add(textKey(a.name))
				if (b) keys.add(textKey(b.name))
			}
			for (const k of keys) {
				for (const owner of [...this.graph.nameDependents(k)]) {
					// the name's range is a precedent: re-collect against the new names
					const fm = this.formulas.get(owner)
					if (fm) this.graph.set(owner, collectPrecedents(fm.ast, fm.sheet, next))
					seeds.add(owner)
				}
			}
		}
		for (const k of seeds) this.pending.add(k)
		this.volatileDue = true
		return seeds
	}

	/**
	 * One pass: goes on with the stopped run, or starts a new one (pending + volatile → dependent
	 * closure → evaluate in order). Stops when `sliceMs` is over, after one step at the least.
	 * Returns the keys changed in this pass.
	 */
	recalc(): Set<string> {
		const start = this.clock()
		this.sheetsByName = null
		const changed = new Set<string>()
		this.run ??= this.startRun(changed)
		if (!this.run) return changed
		this.waiting = this.run.waiting
		let done = true // also when it throws: trying again would only throw again
		try {
			done = this.evalOrder(this.run, start, changed)
		} finally {
			this.waiting = null
			if (done) {
				this.run = null
				this.dropRanges()
			}
		}
		return changed
	}

	/** Take over all that is pending; null when finding the order took too much */
	private startRun(changed: Set<string>): Run | null {
		const src = this.source()
		const seeds = new Set(this.pending)
		for (const k of this.graph.volatile) seeds.add(k)
		this.volatileDue = false
		this.pending.clear()
		for (const k of seeds) if (!this.formulas.has(k)) changed.add(k)

		const plan = this.graph.order(seeds, (s) => src.axes(s), this.maxOrderVisits)
		if (plan.exceeded) {
			// left pending, the next pass would do the same work again
			for (const k of plan.order) this.store(k, ERR['#VALUE!'], changed)
			return null
		}
		return {
			waiting: new Set(plan.order),
			stack: plan.order.reverse(),
			open: new Set(),
			cyclic: plan.cyclic
		}
	}

	/** Work on `run` until it is finished (true) or `sliceMs` is over (false) */
	private evalOrder(run: Run, start: number, changed: Set<string>): boolean {
		for (let ek = run.stack.pop(); ek !== undefined; ek = run.stack.pop()) {
			this.evalNext(run, ek, changed)
			if (this.clock() - start >= this.sliceMs) break
		}
		return run.stack.length === 0
	}

	/**
	 * Evaluate and store the formula just taken off the stack.
	 * The static order does not know what INDIRECT and OFFSET read: a formula that meets a waiting
	 * one goes back on the stack below it and starts over.
	 */
	private evalNext(run: Run, ek: string, changed: Set<string>): void {
		const { stack, open, waiting, cyclic } = run
		if (!waiting.has(ek)) return
		const fm = this.formulas.get(ek)
		if (!fm) {
			waiting.delete(ek)
			return
		}
		let v: Value
		if (cyclic.has(ek)) {
			v = ERR['#CIRC!']
		} else {
			try {
				this.evalCount++
				v = evaluate(fm.ast, this.ctxFor(fm))
			} catch (e) {
				if (e instanceof NotReady) {
					open.add(ek)
					if (!e.keys.some((k) => open.has(k))) {
						stack.push(ek)
						for (const k of e.keys) stack.push(k)
						return
					}
					v = ERR['#CIRC!']
				} else if (e instanceof BudgetExceeded) {
					v = ERR['#VALUE!']
				} else {
					// a bug in one function must not take the whole document down
					console.error('[Engine] formula failed:', e)
					v = ERR['#VALUE!']
				}
			}
		}
		this.store(ek, v, changed)
		waiting.delete(ek)
		open.delete(ek)
	}

	/**
	 * True when another `recalc` is needed: the last one stopped by the clock, or something changed
	 * since (volatile formulas, if there are any, are due after any change)
	 */
	hasPending(): boolean {
		const volatile = this.volatileDue && this.graph.volatile.size > 0
		return this.run !== null || this.pending.size > 0 || volatile
	}

	/** Current value (a matrix result reads as its top-left value; see `spill`) */
	value(sheet: SheetId, row: RowId, col: ColId): Value {
		return this.cellValue(sheet, cellKey(row, col))
	}

	/** True when the formula's result is a matrix larger than 1×1 (it does not really spill) */
	spill(sheet: SheetId, row: RowId, col: ColId): boolean {
		return this.spills.has(engineKey(sheet, cellKey(row, col)))
	}

	private source(): WorkbookInput {
		if (!this.src) throw new Error('Engine: load() first')
		return this.src
	}

	private addSheet(sheet: SheetId, dirty: Set<string>): void {
		for (const [key, input] of this.source().cells(sheet)) {
			if (!('f' in input)) continue
			const ek = engineKey(sheet, key)
			this.setFormula(ek, sheet, key, input.f)
			dirty.add(ek)
		}
	}

	/**
	 * Re-read the formulas of the changed rows, or of the whole sheet when `rows` is null: a row map
	 * added with content in the same transaction, or a deleted row, reaches us only as an axis
	 * change. Removed rows are read too: one that lost its place in the order but still has cells
	 * keeps its formulas, as in `load`.
	 */
	private resyncSheet(sheet: SheetId, rows: RowChanges | null, dirty: Set<string>): void {
		const only = rows ? new Set([...rows.added, ...rows.removed]) : undefined
		if (only?.size === 0) return
		const seen = new Set<string>()
		for (const [key, input] of this.source().cells(sheet, only)) {
			if (!('f' in input)) continue
			const ek = engineKey(sheet, key)
			seen.add(ek)
			if (this.formulas.get(ek)?.f === input.f) continue
			this.setFormula(ek, sheet, key, input.f)
			dirty.add(ek)
		}
		for (const [ek, fm] of this.formulas) {
			if (fm.sheet !== sheet || (only && !only.has(fm.row)) || seen.has(ek)) continue
			this.removeFormula(ek)
			dirty.add(ek)
		}
	}

	private setFormula(ek: string, sheet: SheetId, key: CellKey, f: string): void {
		if (this.formulas.get(ek)?.f === f) return
		const parsed = parse(f)
		const ast: AstNode = 'ast' in parsed ? parsed.ast : { kind: 'err', code: '#NAME?' }
		const { row, col } = splitCellKey(key)
		this.formulas.set(ek, { f, ast, sheet, row, col })
		this.graph.set(ek, collectPrecedents(ast, sheet, this.names))
	}

	private removeFormula(ek: string): void {
		this.formulas.delete(ek)
		this.values.delete(ek)
		this.spills.delete(ek)
		this.graph.remove(ek)
	}

	private store(ek: string, v: Value, changed: Set<string>): void {
		const spill = isMatrix(v) && (v.length > 1 || (v[0]?.length ?? 0) > 1)
		let s = topLeft(v) ?? 0
		if (typeof s === 'string' && s.length > MAX_TEXT) s = ERR['#VALUE!']
		if (!sameScalar(this.values.get(ek), s) || spill !== this.spills.has(ek)) changed.add(ek)
		this.values.set(ek, s)
		if (spill) this.spills.add(ek)
		else this.spills.delete(ek)
	}

	private cellValue(sheet: SheetId, key: CellKey): Scalar {
		const ek = engineKey(sheet, key)
		if (this.formulas.has(ek)) {
			if (this.waiting?.has(ek)) throw new NotReady([ek])
			return this.values.get(ek) ?? null
		}
		return inputValue(this.source().input(sheet, key))
	}

	private readonly getValue = (sheet: SheetId, row: RowId, col: ColId): Scalar => {
		const ax = this.source().axes(sheet)
		if (!ax || ax.rows.rankOf(row) < 0 || ax.cols.rankOf(col) < 0) return ERR['#REF!']
		return this.cellValue(sheet, cellKey(row, col))
	}

	// dense read of every cell in the rectangle; a sparse per-sheet cell index when whole-column
	// ranges over large sheets dominate recalc
	private readonly getRange = (sheet: SheetId, r: RankRange): Matrix => {
		const id = `${sheet}:${r.r0},${r.c0},${r.r1},${r.c1}`
		const cached = this.ranges.get(id)
		if (cached) return cached
		const src = this.source()
		const missing: string[] = [] // all of them at once: a range costs one restart
		const out = readRange(src.axes(sheet), r, (row, col) => {
			const key = cellKey(row, col)
			const ek = engineKey(sheet, key)
			if (!this.formulas.has(ek)) return inputValue(src.input(sheet, key))
			if (this.waiting?.has(ek)) missing.push(ek)
			return this.values.get(ek) ?? null
		})
		if (missing.length) throw new NotReady(missing)
		// complete, so it holds for the rest of the run: each formula is stored only once
		const cells = (r.r1 - r.r0 + 1) * (r.c1 - r.c0 + 1)
		if (cells <= MAX_CACHED_CELLS) {
			if (this.cachedCells + cells > MAX_CACHED_CELLS) this.dropRanges()
			this.ranges.set(id, out)
			this.cachedCells += cells
		}
		return out
	}

	private dropRanges(): void {
		this.ranges.clear()
		this.cachedCells = 0
	}

	private readonly findSheet = (name: string): SheetId | null => {
		if (!this.sheetsByName) {
			const src = this.source()
			this.sheetsByName = new Map()
			for (const s of src.sheetIds()) {
				const n = (src.sheetName(s) ?? '').toLowerCase()
				if (!this.sheetsByName.has(n)) this.sheetsByName.set(n, s)
			}
		}
		return this.sheetsByName.get(name.toLowerCase()) ?? null
	}

	private ctxFor(fm: Formula): EvalCtx {
		const src = this.source()
		return {
			sheet: fm.sheet,
			row: fm.row,
			col: fm.col,
			budget: { left: this.maxSteps },
			getValue: this.getValue,
			getRange: this.getRange,
			getFormula: (s, row, col) => this.formulas.get(engineKey(s, cellKey(row, col)))?.f,
			rowHidden: (s, row) => src.rowHidden?.(s, row) ?? false,
			axes: (s) => src.axes(s),
			resolveName: (id) => resolveNameRef(this.names, (s) => src.axes(s), id),
			findName: (text) => findNameId(this.names, text),
			findSheet: this.findSheet,
			now: this.now,
			random: this.random
		}
	}
}

// vim: ts=4
