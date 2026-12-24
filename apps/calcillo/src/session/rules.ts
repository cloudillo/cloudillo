// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Evaluates the formulas of conditional formats and validation rules for a session, with the
// caches and step budgets that keep a paint short. Nothing here writes to the document.

import * as Y from 'yjs'

import { getSheet, readCodecCtx, readCondFormats } from '../crdt/doc'
import type { AstNode } from '../engine/ast'
import { type CodecCtx, type Extend, findSheet, tailAxes } from '../engine/codec'
import { engineKey, findNameId } from '../engine/deps'
import type { Engine, WorkbookInput } from '../engine/engine'
import { type EvalCtx, evaluate, readRange, resolveNameRef } from '../engine/eval'
import { parse } from '../engine/parser'
import { offsetRefs } from '../engine/refs'
import { ERR, type Matrix, type Scalar, topLeft, type Value } from '../engine/value'
import { type CfCell, type CfContext, type CfResult, evaluateCF } from '../format/condfmt'
import { type ColId, cellKey, type RowId, type SheetId } from '../model/ids'
import { idRangeToRank, type RankRange, rankIn } from '../model/range'
import type { CondFormatRule } from '../model/records'
import type { Scheduler, SessionDirty, SheetSession } from './session'

/** Evaluation steps per CF formula per cell */
const CF_STEPS = 100_000
/** Evaluation steps of all CF formulas between two ticks: what one paint may block for */
const CF_PASS_STEPS = 200_000
/** The same for one static render */
const CF_RENDER_STEPS = 5_000_000

function memo<K, V>(m: Map<K, V>, k: K, make: () => V): V {
	if (m.has(k)) return m.get(k) as V
	const v = make()
	m.set(k, v)
	return v
}

export interface RulesOptions {
	yDoc: Y.Doc
	src: WorkbookInput
	engine: Engine
	schedule: Scheduler
	/** Paints again, without a recalculation: an evaluation that ran out of steps can continue */
	repaint(): void
}

export function createRules({ yDoc, src, engine, schedule, repaint }: RulesOptions) {
	// --- conditional formatting: derived per paint, never written ---
	// Caches drop wholesale on `structure` (rules, axes, names); per-rule numbers (min/max,
	// percentiles) drop per dirty sheet. Keys are SheetId + RuleId: duplicated sheets share ids;
	// an id-less rule (kept by repair) keys by its object, stable until the same reset. `evals`
	// (formula results per cell) drops on every change, as a formula can read any cell.
	const freshCf = () => ({
		rules: new Map<SheetId, CondFormatRule[]>(),
		ctxs: new Map<SheetId, CfContext>(),
		codecs: new Map<SheetId, CodecCtx>(),
		sheetsByName: new Map<string, SheetId | null>(),
		ranges: new Map<string | CondFormatRule, (RankRange | null)[]>(),
		asts: new Map<string, AstNode | null>(),
		nums: new Map<SheetId, Map<string | CondFormatRule, number[]>>(),
		evals: new Map<string, Scalar>()
	})
	let cfc = freshCf()
	/** Steps CF formulas may still use before the next tick */
	let cfLeft = CF_PASS_STEPS
	let cancelCf: (() => void) | null = null
	let cfScheduled = false
	const codecOf = (sheetId: SheetId) =>
		memo(cfc.codecs, sheetId, () => readCodecCtx(yDoc, sheetId))

	const scalarAt = (sheet: SheetId, row: RowId, col: ColId): Scalar => {
		const ax = src.axes(sheet)
		if (!ax || ax.rows.rankOf(row) < 0 || ax.cols.rankOf(col) < 0) return ERR['#REF!']
		return topLeft(engine.value(sheet, row, col))
	}

	/** Where a matrix handed out by `getRange` came from (validation lists show display texts) */
	const matrixRange = new WeakMap<Matrix, { sheet: SheetId; range: RankRange }>()

	const cfEvalCtx = (cell: Omit<CfCell, 'value'>, budget: { left: number }): EvalCtx => {
		const names = codecOf(cell.sheet).names
		return {
			sheet: cell.sheet,
			row: cell.row,
			col: cell.col,
			budget,
			getValue: scalarAt,
			getRange: (sheet, r) => {
				const out = readRange(src.axes(sheet), r, (row, col) =>
					topLeft(engine.value(sheet, row, col))
				)
				matrixRange.set(out, { sheet, range: r })
				return out
			},
			getFormula: (sheet, row, col) => {
				const input = src.input(sheet, cellKey(row, col))
				return input && 'f' in input ? input.f : undefined
			},
			rowHidden: (sheet, row) => src.rowHidden?.(sheet, row) ?? false,
			axes: (s) => src.axes(s),
			resolveName: (id) => resolveNameRef(names, (s) => src.axes(s), id),
			findName: (text) => findNameId(names, text),
			findSheet: (name) =>
				memo(cfc.sheetsByName, name.toLowerCase(), () =>
					findSheet(codecOf(cell.sheet), name)
				),
			now: Date.now,
			random: Math.random
		}
	}

	/** `ctx` that also knows the ids `offsetRefs` made up for references past the end: blank cells */
	const withTail = (ctx: EvalCtx, extend: Extend): EvalCtx => {
		const longer = tailAxes(extend, src.axes)
		return {
			...ctx,
			axes: (s) => longer.get(s) ?? ctx.axes(s),
			// `getRange` works by rank, and already reads the ranks past the end as blank
			getValue: (sheet, row, col) => {
				const ax = longer.get(sheet)
				const r = ax?.rows.rankOf(row) ?? -1
				const c = ax?.cols.rankOf(col) ?? -1
				const real = src.axes(sheet)
				const past =
					real && r >= 0 && c >= 0 && (r >= real.rows.length || c >= real.cols.length)
				return past ? null : ctx.getValue(sheet, row, col)
			}
		}
	}

	const astOf = (expr: string) =>
		memo(cfc.asts, expr, () => {
			const p = parse(expr)
			return 'ast' in p ? p.ast : null
		})

	/**
	 * Token-text expression with its relative refs shifted by (dRow, dCol), evaluated at `cell`.
	 * `budget.left` below 0 afterwards: it ran out of steps
	 */
	const evalExpr = (
		expr: string,
		cell: Omit<CfCell, 'value'>,
		dRow: number,
		dCol: number,
		budget = { left: CF_STEPS }
	): Value => {
		const ast = astOf(expr)
		if (!ast) return ERR['#NAME?']
		try {
			const { ast: shifted, extend } = offsetRefs(ast, dRow, dCol, codecOf(cell.sheet))
			const ctx = cfEvalCtx(cell, budget)
			return evaluate(shifted, extend.size ? withTail(ctx, extend) : ctx)
		} catch {
			return ERR['#VALUE!'] // step budget exceeded
		}
	}

	/**
	 * Continues the CF evaluation that ran out of steps, with a repaint. No `engine.recalc()`: a
	 * volatile formula would change, drop the results and start it all over, forever
	 */
	const cfTick = () => {
		cfScheduled = false
		cancelCf = null
		cfLeft = CF_PASS_STEPS
		repaint()
	}

	/** A CF operand's value, evaluated once per change and within the steps of this pass */
	const cfEval: CfContext['evaluate'] = (expr, cell, dRow, dCol) => {
		const key = `${engineKey(cell.sheet, cellKey(cell.row, cell.col))}|${dRow}|${dCol}|${expr}`
		const hit = cfc.evals.get(key)
		if (hit !== undefined) return hit
		const steps = Math.min(CF_STEPS, cfLeft)
		const budget = { left: steps }
		const v = steps > 0 ? topLeft(evalExpr(expr, cell, dRow, dCol, budget)) : ERR['#VALUE!']
		cfLeft -= steps - Math.max(budget.left, 0)
		if (steps < CF_STEPS && (steps <= 0 || budget.left < 0)) {
			// the pass ran out, not the formula: try again in the next one
			if (!cfScheduled) {
				cfScheduled = true
				cancelCf = schedule(cfTick)
			}
			return v
		}
		cfc.evals.set(key, v)
		return v
	}
	const resetCfEvals = () => {
		cfc.evals.clear()
		cfLeft = CF_PASS_STEPS
	}

	const evalRule: SheetSession['evalRule'] = (expr, rule, sheetId, row, col) => {
		const ax = src.axes(sheetId)
		const first = rule.ranges[0]
		const anchor = ax && first && idRangeToRank(first, ax.rows, ax.cols)
		if (!ax || !anchor) return ERR['#REF!']
		const r = typeof row === 'number' ? row : ax.rows.rankOf(row)
		const c = typeof col === 'number' ? col : ax.cols.rankOf(col)
		const rowId = ax.rows.idAt(r)
		const colId = ax.cols.idAt(c)
		if (!rowId || !colId) return ERR['#REF!']
		const cell = { sheet: sheetId, row: rowId, col: colId, r, c }
		return evalExpr(expr, cell, r - anchor.r0, c - anchor.c0)
	}

	const rangesOf = (sheetId: SheetId, rule: CondFormatRule) =>
		memo(cfc.ranges, rule.id ? sheetId + rule.id : rule, () =>
			rule.ranges.map((r) => rankIn(src.axes(r.sheet), r))
		)

	const cfContext = (sheetId: SheetId): CfContext => ({
		ranges: (rule) => rangesOf(sheetId, rule),
		evaluate: cfEval,
		numbers: (rule) => {
			const bySheet = memo(
				cfc.nums,
				sheetId,
				() => new Map<string | CondFormatRule, number[]>()
			)
			return memo(bySheet, rule.id || rule, () => {
				const out: number[] = []
				const sh = getSheet(yDoc, sheetId)
				const ax = src.axes(sheetId)
				const rrs = rangesOf(sheetId, rule).filter((r) => r !== null)
				if (!sh || !ax || !rrs.length) return out
				// Empty cells are never numbers (no spill): read only the stored cells of each row.
				// Overlapping ranges count a cell once, as Excel does.
				// O(rows in the ranges), since every row has a map (`addRowMaps`); a sparse per-sheet
				// cell index if whole-column rules on huge sheets show in profiles
				const seen = new Set<string>()
				for (const rr of rrs) {
					const last = Math.min(rr.r1, ax.rows.length - 1)
					for (let i = rr.r0; i <= last; i++) {
						const row = ax.rows.idAt(i)
						const rowMap: unknown = row && sh.cells.get(row)
						// `_map` (typed public): `size` and `keys()` allocate per row
						if (!row || !(rowMap instanceof Y.Map) || !rowMap._map.size) continue
						for (const col of rowMap.keys() as IterableIterator<ColId>) {
							const c = ax.cols.rankOf(col)
							if (c < rr.c0 || c > rr.c1) continue
							const key = cellKey(row, col)
							if (seen.has(key)) continue
							seen.add(key)
							const v = topLeft(engine.value(sheetId, row, col))
							if (typeof v === 'number') out.push(v)
						}
					}
				}
				return out.sort((a, b) => a - b)
			})
		}
	})

	const condFormat = (sheetId: SheetId, row: RowId, col: ColId): CfResult | undefined => {
		const rules = memo(cfc.rules, sheetId, () => {
			const sh = getSheet(yDoc, sheetId)
			return sh ? readCondFormats(sh) : []
		})
		if (!rules.length) return undefined // the common path: no rules on the sheet
		const ax = src.axes(sheetId)
		const r = ax?.rows.rankOf(row) ?? -1
		const c = ax?.cols.rankOf(col) ?? -1
		if (r < 0 || c < 0) return undefined
		const ctx = memo(cfc.ctxs, sheetId, () => cfContext(sheetId))
		const value = topLeft(engine.value(sheetId, row, col))
		return evaluateCF(rules, { sheet: sheetId, row, col, r, c, value }, ctx)
	}

	return {
		condFormat,
		evalRule,
		astOf,
		/** Where a matrix `evalRule` gave was read from; undefined when computed */
		rangeOf: (m: Matrix) => matrixRange.get(m),
		/** The document changed: results may differ, and the next paint has its full steps */
		resetEvals: resetCfEvals,
		/** Drops what a finished recalculation made stale */
		invalidate: (dirty: SessionDirty) => {
			if (dirty.structure) cfc = freshCf()
			else for (const s of dirty.sheets) cfc.nums.delete(s)
			if (dirty.structure || dirty.cells.size) resetCfEvals()
		},
		/** `SheetSession.beginRender` */
		beginRender: () => {
			cfLeft = CF_RENDER_STEPS
			// the render is synchronous: what it leaves over is not for the next paint
			queueMicrotask(() => {
				cfLeft = Math.min(cfLeft, CF_PASS_STEPS)
			})
		},
		dispose: () => {
			cancelCf?.()
			cancelCf = null
		}
	}
}

// vim: ts=4
