// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Tree-walking evaluator. References are resolved against the current rank
// maps on every evaluation, so an insert needs no formula rewrite; a gone id is #REF!.

import { MAX_COLS, MAX_ROWS } from '../model/axis'
import type { ColId, NameId, RowId, SheetId } from '../model/ids'
import { idRangeToRank, type RankRange } from '../model/range'
import type { NamedRange } from '../model/records'
import type { AstNode, BinOp, RefLikeNode, UnaryOp } from './ast'
import type { SheetAxes } from './codec'
import { FUNCS } from './funcs/index'
import {
	compare,
	ERR,
	type ErrValue,
	flatten,
	isErr,
	isMatrix,
	MAX_TEXT,
	type Matrix,
	type Scalar,
	toBool,
	toNumber,
	topLeft,
	toText,
	type Value
} from './value'

/** A resolved reference: a normalized rank rectangle on one sheet (may reach the virtual tail) */
export interface Ref extends RankRange {
	sheet: SheetId
	/**
	 * Runs to the last possible row / column (`A5:A1048576`; `A:A` in rows, `1:1` in columns). `r1` /
	 * `c1` is then the last one that exists, as the rest is blank
	 */
	open?: { rows: boolean; cols: boolean }
}
/** What a non-lazy function receives per argument: a value, or a `Ref` at a `refArgs` index */
export type Arg = Value | Ref

/** Everything the evaluator needs from the workbook; supplied per formula cell by the engine */
export interface EvalCtx {
	/** The formula's own cell (unqualified refs resolve to `sheet`) */
	readonly sheet: SheetId
	readonly row: RowId
	readonly col: ColId
	/** A cell's current value; #REF! when the sheet, row or col id is gone */
	getValue(sheet: SheetId, row: RowId, col: ColId): Scalar
	/** Values of a rank rectangle; ranks past the axis end read as blank */
	getRange(sheet: SheetId, range: RankRange): Matrix
	/** A formula cell's stored text (id tokens, no `=`); undefined for a literal or blank */
	getFormula(sheet: SheetId, row: RowId, col: ColId): string | undefined
	/** Whether the user hid the row */
	rowHidden(sheet: SheetId, row: RowId): boolean
	axes(sheet: SheetId): SheetAxes | undefined
	/** The name's current range; #REF! when the name, its sheet or an end id is gone */
	resolveName(id: NameId): Ref | ErrValue
	/** Case-insensitive lookup of a name's text */
	findName(text: string): NameId | undefined
	/** Case-insensitive lookup of a sheet's name; the first in order wins */
	findSheet(name: string): SheetId | null
	/** Epoch milliseconds */
	now(): number
	/** Uniform in [0, 1) */
	random(): number
	/** Steps left for this evaluation: one per AST node visited, plus what is `charge`d */
	readonly budget: { left: number }
}

/** Handed to function implementations */
export interface CallCtx {
	readonly ctx: EvalCtx
	eval(node: AstNode): Value
	/** The node as a reference; null when it is not one */
	ref(node: AstNode): Ref | ErrValue | null
	deref(ref: Ref): Value
}

/** The date (`d`), date and time (`dt`) or time (`t`) format a function's result shows in */
export type ShownAs = 'd' | 'dt' | 't'

export type FuncDef =
	| {
			minArgs: number
			maxArgs: number
			shows?: ShownAs
			lazy?: false
			/** Argument indices passed as `Ref` when written as a reference */
			refArgs?: readonly number[]
			/** Argument indices that take one value: an array there gives an array of results */
			scalarArgs?: readonly number[]
			impl: (args: Arg[], cx: CallCtx) => Value | Ref
	  }
	| {
			minArgs: number
			maxArgs: number
			shows?: ShownAs
			/** Arguments arrive unevaluated */
			lazy: true
			impl: (args: readonly AstNode[], cx: CallCtx) => Value | Ref
	  }

export class BudgetExceeded extends Error {}

export function isRef(v: unknown): v is Ref {
	return typeof v === 'object' && v !== null && !Array.isArray(v) && 'sheet' in v
}

/** Evaluate a formula; a blank top-level result reads as 0, like `=A1` on an empty A1 */
export function evaluate(ast: AstNode, ctx: EvalCtx): Value {
	const cx: CallCtx = {
		ctx,
		eval: (n) => val(n, cx),
		ref: (n) => {
			const r = raw(n, cx)
			return isRef(r) || isErr(r) ? r : null
		},
		deref: (r) => deref(r, ctx)
	}
	const v = val(ast, cx)
	return v === null ? 0 : v
}

function val(n: AstNode, cx: CallCtx): Value {
	const r = raw(n, cx)
	return isRef(r) ? deref(r, cx.ctx) : r
}

function raw(n: AstNode, cx: CallCtx): Value | Ref {
	if (--cx.ctx.budget.left < 0) throw new BudgetExceeded()
	switch (n.kind) {
		case 'lit':
			return n.value
		case 'err':
			return ERR[n.code]
		case 'ext':
			return ERR['#REF!']
		case 'ref':
		case 'range':
		case 'colrange':
		case 'rowrange':
			return refOf(n, cx.ctx)
		case 'name': {
			const id = n.id ?? cx.ctx.findName(n.text)
			return id ? cx.ctx.resolveName(id) : ERR['#NAME?']
		}
		case 'array':
			return n.rows.map((row) => row.map((c) => topLeft(val(c, cx))))
		case 'unary':
			return unary(n.op, val(n.arg, cx), cx.ctx)
		case 'bin':
			return n.op === ':'
				? union(cx.ref(n.left), cx.ref(n.right))
				: binary(n.op, val(n.left, cx), val(n.right, cx), cx.ctx)
		case 'call':
			return call(n.name, n.args, cx)
	}
}

function refOf(n: RefLikeNode, ctx: EvalCtx): Ref | ErrValue {
	const sheet = n.sheet ?? ctx.sheet
	const ax = ctx.axes(sheet)
	if (!ax) return ERR['#REF!']
	let r: RankRange | null
	switch (n.kind) {
		case 'ref': {
			const row = ax.rows.rankOf(n.row)
			const col = ax.cols.rankOf(n.col)
			// an end id (from a peer) is no cell
			return row < 0 || col < 0 || row >= ax.rows.length || col >= ax.cols.length
				? ERR['#REF!']
				: { sheet, r0: row, c0: col, r1: row, c1: col }
		}
		case 'range':
			r = idRangeToRank(
				{ sheet, r0: n.from.row, c0: n.from.col, r1: n.to.row, c1: n.to.col },
				ax.rows,
				ax.cols
			)
			break
		case 'colrange': {
			const a = ax.cols.rankOf(n.from.id)
			const b = ax.cols.rankOf(n.to.id)
			r =
				a < 0 || b < 0
					? null
					: { r0: 0, r1: MAX_ROWS - 1, c0: Math.min(a, b), c1: Math.max(a, b) }
			break
		}
		case 'rowrange': {
			const a = ax.rows.rankOf(n.from.id)
			const b = ax.rows.rankOf(n.to.id)
			r =
				a < 0 || b < 0
					? null
					: { r0: Math.min(a, b), r1: Math.max(a, b), c0: 0, c1: MAX_COLS - 1 }
			break
		}
	}
	return r ? clampOpen(sheet, r, ax) : ERR['#REF!']
}

/**
 * The `Ref` of a normalized range: one that runs to the last possible row or column ends at the last
 * one that exists, or nobody could loop over it. Its start stays, also past the axis.
 */
export function clampOpen(sheet: SheetId, r: RankRange, ax: SheetAxes): Ref {
	const open = { rows: r.r1 === MAX_ROWS - 1, cols: r.c1 === MAX_COLS - 1 }
	if (!open.rows && !open.cols) return { sheet, ...r }
	return {
		sheet,
		r0: r.r0,
		c0: r.c0,
		r1: open.rows ? Math.max(r.r0, ax.rows.length - 1) : r.r1,
		c1: open.cols ? Math.max(r.c0, ax.cols.length - 1) : r.c1,
		open
	}
}

/** Rows and columns of a reference as written: an open one counts to the last possible line */
export const fullRows = (r: Ref) => (r.open?.rows ? MAX_ROWS : r.r1 + 1) - r.r0
export const fullCols = (r: Ref) => (r.open?.cols ? MAX_COLS : r.c1 + 1) - r.c0

/**
 * Take steps off the budget: a matrix by area, before it is allocated (the budget is what bounds
 * its size), or the work of a loop before it starts
 */
export function charge(ctx: EvalCtx, cells: number): void {
	// NaN would switch the budget off
	if (!Number.isFinite(cells)) throw new BudgetExceeded()
	ctx.budget.left -= cells
	if (ctx.budget.left < 0) throw new BudgetExceeded()
}

/** Steps for the work on long texts, taken before it is done; short ones are free */
function chargeText(ctx: EvalCtx, vals: readonly unknown[]): void {
	let length = 0
	for (const v of vals) if (typeof v === 'string') length += v.length
	const cost = Math.floor(length / 10)
	if (cost > 0) charge(ctx, cost)
}

/** The matrix of a rank rectangle, a `cell` at a time; ranks past the axis end are blank */
export function readRange(
	ax: SheetAxes | undefined,
	r: RankRange,
	cell: (row: RowId, col: ColId) => Scalar
): Matrix {
	if (!ax) return [[ERR['#REF!']]]
	const out: Matrix = []
	for (let i = r.r0; i <= r.r1; i++) {
		const row = ax.rows.idAt(i)
		const line: Scalar[] = []
		for (let j = r.c0; j <= r.c1; j++) {
			const col = ax.cols.idAt(j)
			line.push(row && col ? cell(row, col) : null)
		}
		out.push(line)
	}
	return out
}

/** The name's current range; #REF! when the name, its sheet or an end id is gone */
export function resolveNameRef(
	names: ReadonlyMap<NameId, NamedRange>,
	axesOf: (sheet: SheetId) => SheetAxes | undefined,
	id: NameId
): Ref | ErrValue {
	const n = names.get(id)
	const ax = n && axesOf(n.sheetId)
	if (!n || !ax) return ERR['#REF!']
	const r = idRangeToRank(
		{ sheet: n.sheetId, r0: n.r0, c0: n.c0, r1: n.r1, c1: n.c1 },
		ax.rows,
		ax.cols
	)
	return r ? clampOpen(n.sheetId, r, ax) : ERR['#REF!']
}

function deref(ref: Ref, ctx: EvalCtx): Value {
	if (ref.r0 === ref.r1 && ref.c0 === ref.c1) {
		const ax = ctx.axes(ref.sheet)
		if (!ax) return ERR['#REF!']
		const row = ax.rows.idAt(ref.r0)
		const col = ax.cols.idAt(ref.c0)
		return row && col ? ctx.getValue(ref.sheet, row, col) : null
	}
	// an OFFSET/INDIRECT can reach a huge range
	charge(ctx, (ref.r1 - ref.r0 + 1) * (ref.c1 - ref.c0 + 1))
	return ctx.getRange(ref.sheet, ref)
}

/** The `:` operator between two references: their bounding box */
function union(a: Ref | ErrValue | null, b: Ref | ErrValue | null): Ref | ErrValue {
	if (isErr(a)) return a
	if (isErr(b)) return b
	if (!a || !b || a.sheet !== b.sheet) return ERR['#VALUE!']
	return {
		sheet: a.sheet,
		r0: Math.min(a.r0, b.r0),
		c0: Math.min(a.c0, b.c0),
		r1: Math.max(a.r1, b.r1),
		c1: Math.max(a.c1, b.c1)
	}
}

// --- Operators (element-wise over matrices, with 1-row / 1-col broadcast) ---

function unary(op: UnaryOp, v: Value, ctx: EvalCtx): Value {
	if (!isMatrix(v)) return unary1(op, v)
	charge(ctx, v.length * (v[0]?.length ?? 0))
	return v.map((row) =>
		row.map((x) => {
			chargeText(ctx, [x])
			return unary1(op, x)
		})
	)
}

function unary1(op: UnaryOp, x: Scalar): Scalar {
	if (op === '+') return x
	const n = toNumber(x)
	if (isErr(n)) return n
	return op === '-' ? -n : n / 100
}

function pick(m: Matrix, r: number, c: number): Scalar {
	const row = m[m.length === 1 ? 0 : r]
	if (!row) return ERR['#N/A']
	const cc = row.length === 1 ? 0 : c
	return cc < row.length ? row[cc] : ERR['#N/A']
}

/** An array of more than one value */
const isArray = (v: Arg): boolean =>
	!isRef(v) && isMatrix(v) && (v.length > 1 || (v[0]?.length ?? 0) > 1)

/** `f` element by element, with 1-row / 1-col broadcast */
function broadcast(
	vals: readonly Value[],
	ctx: EvalCtx,
	f: (xs: readonly Scalar[]) => Scalar
): Matrix {
	const ms = vals.map((v) => (isMatrix(v) ? v : [[v]]))
	const rows = Math.max(...ms.map((m) => m.length))
	const cols = Math.max(...ms.map((m) => m[0]?.length ?? 0))
	charge(ctx, rows * cols)
	const out: Matrix = []
	for (let r = 0; r < rows; r++) {
		const line: Scalar[] = []
		for (let c = 0; c < cols; c++) line.push(f(ms.map((m) => pick(m, r, c))))
		out.push(line)
	}
	return out
}

function binary(op: Exclude<BinOp, ':'>, a: Value, b: Value, ctx: EvalCtx): Value {
	if (!isMatrix(a) && !isMatrix(b)) return binary1(op, a, b)
	const ma = isMatrix(a) ? a : [[a]]
	const mb = isMatrix(b) ? b : [[b]]
	const rows = Math.max(ma.length, mb.length)
	const cols = Math.max(ma[0]?.length ?? 0, mb[0]?.length ?? 0)
	charge(ctx, rows * cols) // a column times a row multiplies their sizes
	const out: Matrix = []
	for (let r = 0; r < rows; r++) {
		const line: Scalar[] = []
		for (let c = 0; c < cols; c++) {
			const x = pick(ma, r, c)
			const y = pick(mb, r, c)
			chargeText(ctx, [x, y])
			line.push(binary1(op, x, y))
		}
		out.push(line)
	}
	return out
}

function binary1(op: Exclude<BinOp, ':'>, a: Scalar, b: Scalar): Scalar {
	switch (op) {
		case '&': {
			const x = toText(a)
			if (isErr(x)) return x
			const y = toText(b)
			if (isErr(y)) return y
			return x.length + y.length > MAX_TEXT ? ERR['#VALUE!'] : x + y
		}
		case '=':
		case '<>':
		case '<':
		case '<=':
		case '>':
		case '>=': {
			const c = compare(a, b)
			if (isErr(c)) return c
			if (op === '=') return c === 0
			if (op === '<>') return c !== 0
			if (op === '<') return c < 0
			if (op === '<=') return c <= 0
			if (op === '>') return c > 0
			return c >= 0
		}
	}
	const x = toNumber(a)
	if (isErr(x)) return x
	const y = toNumber(b)
	if (isErr(y)) return y
	let r: number
	switch (op) {
		case '+':
			r = x + y
			break
		case '-':
			r = x - y
			break
		case '*':
			r = x * y
			break
		case '/':
			if (y === 0) return ERR['#DIV/0!']
			r = x / y
			break
		case '^':
			return power(x, y)
	}
	return Number.isFinite(r) ? r : ERR['#NUM!']
}

/** The `^` operator and POWER */
export function power(x: number, y: number): number | ErrValue {
	if (x === 0 && y < 0) return ERR['#DIV/0!']
	const r = x === 0 && y === 0 ? Number.NaN : x ** y
	return Number.isFinite(r) ? r : ERR['#NUM!']
}

function call(name: string, args: readonly AstNode[], cx: CallCtx): Value | Ref {
	const def = Object.hasOwn(CONTROL_FUNCS, name)
		? CONTROL_FUNCS[name]
		: Object.hasOwn(FUNCS, name)
			? FUNCS[name]
			: undefined
	if (!def) return ERR['#NAME?']
	if (args.length < def.minArgs || args.length > def.maxArgs) return ERR['#VALUE!']
	if (def.lazy) return checked(def.impl(args, cx))
	const { refArgs, scalarArgs } = def
	const vals = args.map((a, i) => (refArgs?.includes(i) ? raw(a, cx) : val(a, cx)))
	if (!scalarArgs || !vals.some((v, i) => isArray(v) && scalarArgs.includes(i))) {
		chargeText(cx.ctx, vals)
		return checked(def.impl(vals, cx))
	}
	const at = vals.flatMap((_, i) => (scalarArgs.includes(i) ? [i] : []))
	// every call walks the other arrays again
	let cost = 0
	vals.forEach((v, i) => {
		if (!scalarArgs.includes(i) && !isRef(v) && isMatrix(v)) {
			cost += v.length * (v[0]?.length ?? 0)
		}
	})
	return broadcast(
		at.map((i) => vals[i] as Value),
		cx.ctx,
		(xs) => {
			if (cost) charge(cx.ctx, cost)
			chargeText(cx.ctx, xs)
			const one = [...vals]
			at.forEach((i, k) => {
				one[i] = xs[k]
			})
			return topLeft(checked(def.impl(one, cx)) as Value)
		}
	)
}

/** A call's result, if it may be used further */
function checked(v: Value | Ref): Value | Ref {
	// nested calls must not build on ever longer text
	if (typeof v === 'string') return v.length > MAX_TEXT ? ERR['#VALUE!'] : v
	// past the safe integers `i++` no longer advances: such a range could never be walked
	return isRef(v) && ![v.r0, v.r1, v.c0, v.c1].every(Number.isSafeInteger) ? ERR['#REF!'] : v
}

const REF_KINDS: ReadonlySet<AstNode['kind']> = new Set([
	'ref',
	'range',
	'colrange',
	'rowrange',
	'name'
])

/** AND / OR: text and blanks read through references are skipped; no logical value → #VALUE! */
function logical(args: readonly AstNode[], cx: CallCtx, isAnd: boolean): Value {
	let seen = false
	let acc = isAnd
	for (const a of args) {
		const v = cx.eval(a)
		const fromRef = isMatrix(v) || REF_KINDS.has(a.kind)
		for (const x of flatten(v)) {
			if (isErr(x)) return x
			if (x === null || (fromRef && typeof x === 'string')) continue
			const b = toBool(x)
			if (isErr(b)) return b
			seen = true
			acc = isAnd ? acc && b : acc || b
		}
	}
	return seen ? acc : ERR['#VALUE!']
}

function catchErr(args: readonly AstNode[], cx: CallCtx, test: (e: ErrValue) => boolean): Value {
	const v = cx.eval(args[0])
	if (isMatrix(v)) {
		return v.map((row) => row.map((x) => (isErr(x) && test(x) ? topLeft(cx.eval(args[1])) : x)))
	}
	return isErr(v) && test(v) ? cx.eval(args[1]) : v
}

/** IF over an array condition: a branch is evaluated once, and only if some element takes it */
function ifArray(cond: Matrix, args: readonly AstNode[], cx: CallCtx): Value {
	const bools = cond.map((row) => row.map((x) => toBool(x)))
	const branch = (b: boolean): Value => {
		if (!bools.some((row) => row.includes(b))) return null
		const arg = args[b ? 1 : 2]
		return arg ? cx.eval(arg) : b
	}
	return broadcast([bools, branch(true), branch(false)], cx.ctx, ([c, yes, no]) =>
		isErr(c) ? c : c ? yes : no
	)
}

/** Lazy control flow: only the taken branch is evaluated */
// IFS, SWITCH and CHOOSE test only the top-left value of an array; give them what `ifArray`
// does if formulas need it inside aggregates
export const CONTROL_FUNCS: Readonly<Record<string, FuncDef>> = {
	IF: {
		minArgs: 1,
		maxArgs: 3,
		lazy: true,
		impl: (args, cx) => {
			const cond = cx.eval(args[0])
			if (isMatrix(cond) && isArray(cond)) return ifArray(cond, args, cx)
			const c = toBool(cond)
			if (isErr(c)) return c
			if (c) return args.length > 1 ? cx.eval(args[1]) : true
			return args.length > 2 ? cx.eval(args[2]) : false
		}
	},
	IFS: {
		minArgs: 2,
		maxArgs: 254,
		lazy: true,
		impl: (args, cx) => {
			for (let i = 0; i + 1 < args.length; i += 2) {
				const c = toBool(cx.eval(args[i]))
				if (isErr(c)) return c
				if (c) return cx.eval(args[i + 1])
			}
			return ERR['#N/A']
		}
	},
	IFERROR: {
		minArgs: 2,
		maxArgs: 2,
		lazy: true,
		impl: (args, cx) => catchErr(args, cx, () => true)
	},
	IFNA: {
		minArgs: 2,
		maxArgs: 2,
		lazy: true,
		impl: (args, cx) => catchErr(args, cx, (e) => e.err === '#N/A')
	},
	AND: { minArgs: 1, maxArgs: 255, lazy: true, impl: (args, cx) => logical(args, cx, true) },
	OR: { minArgs: 1, maxArgs: 255, lazy: true, impl: (args, cx) => logical(args, cx, false) },
	SWITCH: {
		minArgs: 3,
		maxArgs: 254,
		lazy: true,
		impl: (args, cx) => {
			const e = topLeft(cx.eval(args[0]))
			if (isErr(e)) return e
			let i = 1
			for (; i + 1 < args.length; i += 2) {
				const c = compare(e, topLeft(cx.eval(args[i])))
				if (isErr(c)) return c
				if (c === 0) return cx.eval(args[i + 1])
			}
			return i < args.length ? cx.eval(args[i]) : ERR['#N/A']
		}
	},
	CHOOSE: {
		minArgs: 2,
		maxArgs: 255,
		lazy: true,
		impl: (args, cx) => {
			const n = toNumber(cx.eval(args[0]))
			if (isErr(n)) return n
			const k = Math.trunc(n)
			if (k < 1 || k >= args.length) return ERR['#VALUE!']
			return cx.eval(args[k])
		}
	}
}

// vim: ts=4
