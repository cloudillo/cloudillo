// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Lookup and reference functions (ours). INDEX, OFFSET and INDIRECT return a `Ref`, which the
// evaluator dereferences unless the caller wants a reference (`A1:INDEX(…)`, `SUM(OFFSET(…))`).

import { formatCellA1, quoteSheetName } from '../../model/a1'
import { edgeRank, MAX_COLS, MAX_ROWS } from '../../model/axis'
import type { ColId, RowId, SheetId } from '../../model/ids'
import { normalizeRange } from '../../model/range'
import type { AstNode } from '../ast'
import {
	type Arg,
	type CallCtx,
	clampOpen,
	type EvalCtx,
	type FuncDef,
	fullCols,
	fullRows,
	isRef,
	type Ref
} from '../eval'
import type { A1Resolver } from '../lexer'
import { parse } from '../parser'
import {
	compareFolded,
	ERR,
	type ErrValue,
	fold,
	isErr,
	type Matrix,
	type Scalar,
	toBool,
	toNumber,
	topLeft,
	toText,
	type Value
} from '../value'
import { num, toMatrix, wildcard } from './formulajs'

const kind = (x: Scalar): string => (x === null || isErr(x) ? '' : typeof x)

/** Exact match (with wildcards for text when `wild`); -1 when absent */
function exact(vec: Scalar[], v: Scalar, wild: boolean, ctx: EvalCtx, reverse = false): number {
	const pat = wild && typeof v === 'string' && /[*?~]/.test(v) ? wildcard(v, ctx) : null
	const fv = fold(v)
	const n = vec.length
	for (let k = 0; k < n; k++) {
		const i = reverse ? n - 1 - k : k
		const x = vec[i]
		if (
			pat
				? typeof x === 'string' && pat.test(x)
				: kind(x) === kind(v) && compareFolded(fold(x), fv) === 0
		)
			return i
	}
	return -1
}

/** Sorted approximate match: last x ≤ v (dir 1, ascending) or last x ≥ v (dir -1, descending) */
function approx(vec: Scalar[], v: Scalar, dir: 1 | -1): number {
	const fv = fold(v)
	let best = -1
	for (let i = 0; i < vec.length; i++) {
		const x = vec[i]
		if (kind(x) !== kind(v)) continue
		const c = compareFolded(fold(x), fv) as number
		if (c * dir <= 0) best = i
		else break
	}
	return best
}

/** Unsorted: exact, else the closest smaller (dir -1) or larger (dir 1) value */
function closest(vec: Scalar[], v: Scalar, dir: 1 | -1, reverse: boolean, ctx: EvalCtx): number {
	const e = exact(vec, v, false, ctx, reverse)
	if (e >= 0) return e
	const fv = fold(v)
	let best = -1
	let bestValue: Scalar = null // folded
	const n = vec.length
	for (let k = 0; k < n; k++) {
		const i = reverse ? n - 1 - k : k // the first one met wins among duplicates
		if (kind(vec[i]) !== kind(v)) continue
		const x = fold(vec[i])
		const c = compareFolded(x, fv) as number
		if (c * dir > 0 && (best < 0 || (compareFolded(x, bestValue) as number) * dir < 0)) {
			best = i
			bestValue = x
		}
	}
	return best
}

const width = (m: Matrix): number => m[0]?.length ?? 0
const column = (m: Matrix, c: number): Scalar[] => m.map((row) => row[c] ?? null)
/** A 1-D matrix as a vector; null when it is 2-D */
const vector = (m: Matrix): Scalar[] | null =>
	m.length === 1 ? m[0] : width(m) === 1 ? column(m, 0) : null

/** VLOOKUP / HLOOKUP over rows (`m`) */
function vlookup(args: readonly Arg[], cx: CallCtx, transpose: boolean): Value {
	const v = topLeft(args[0] as Value)
	if (isErr(v)) return v
	if (isErr(args[1])) return args[1]
	let m = toMatrix(args[1] as Value)
	if (transpose) m = Array.from({ length: width(m) }, (_, c) => column(m, c))
	const idx = toNumber(args[2] as Value)
	if (isErr(idx)) return idx
	const k = Math.trunc(idx)
	if (k < 1) return ERR['#VALUE!']
	if (k > width(m)) return ERR['#REF!']
	const sorted = args.length > 3 ? toBool(args[3] as Value) : true
	if (isErr(sorted)) return sorted
	if (v === null) return ERR['#N/A'] // unlike XLOOKUP, a blank finds nothing
	const keys = column(m, 0)
	const i = sorted ? approx(keys, v, 1) : exact(keys, v, true, cx.ctx)
	return i < 0 ? ERR['#N/A'] : m[i][k - 1]
}

function refOrMatrix(a: Arg, cx: CallCtx): { ref?: Ref; m: Matrix } | ErrValue {
	if (isErr(a)) return a
	if (isRef(a)) {
		const v = cx.deref(a)
		return isErr(v) ? v : { ref: a, m: toMatrix(v) }
	}
	return { m: toMatrix(a) }
}

/** Ranks encoded as fake ids, so INDIRECT can reach past the axis end (reads as blank) */
const MARK = '\u0001'
const rankOf = (id: string): number => (id[0] === MARK ? Number(id.slice(1)) : edgeRank(id))

function indirect(text: string, cx: CallCtx): Ref | ErrValue {
	const ctx = cx.ctx
	const resolver: A1Resolver = {
		sheet: (name) => ctx.findSheet(name),
		row: (_s, rank) => (MARK + rank) as RowId,
		col: (_s, rank) => (MARK + rank) as ColId,
		name: (t) => ctx.findName(t) ?? null,
		limit: () => Number.POSITIVE_INFINITY,
		endLimit: () => Number.POSITIVE_INFINITY
	}
	const r = parse(text, resolver)
	if ('error' in r) return ERR['#REF!']
	const n: AstNode = r.ast
	if (n.kind === 'name') return n.id ? ctx.resolveName(n.id) : ERR['#REF!']
	if (n.kind !== 'ref' && n.kind !== 'range' && n.kind !== 'colrange' && n.kind !== 'rowrange') {
		return ERR['#REF!']
	}
	const sheet: SheetId = n.sheet ?? ctx.sheet
	const ax = ctx.axes(sheet)
	if (!ax) return ERR['#REF!']
	switch (n.kind) {
		case 'ref': {
			const row = rankOf(n.row)
			const col = rankOf(n.col)
			return { sheet, r0: row, r1: row, c0: col, c1: col }
		}
		case 'range': {
			const [a, b] = [rankOf(n.from.row), rankOf(n.to.row)]
			const [c, d] = [rankOf(n.from.col), rankOf(n.to.col)]
			return clampOpen(sheet, normalizeRange({ r0: a, r1: b, c0: c, c1: d }), ax)
		}
		case 'colrange': {
			const [c, d] = [rankOf(n.from.id), rankOf(n.to.id)]
			return clampOpen(sheet, normalizeRange({ r0: 0, r1: MAX_ROWS - 1, c0: c, c1: d }), ax)
		}
		case 'rowrange': {
			const [a, b] = [rankOf(n.from.id), rankOf(n.to.id)]
			return clampOpen(sheet, normalizeRange({ r0: a, r1: b, c0: 0, c1: MAX_COLS - 1 }), ax)
		}
	}
}

function rowCol(axis: 'rows' | 'cols'): FuncDef {
	return {
		minArgs: 0,
		maxArgs: 1,
		refArgs: [0],
		impl: (args, cx) => {
			if (args.length === 0) {
				const ax = cx.ctx.axes(cx.ctx.sheet)
				if (!ax) return ERR['#REF!']
				const rank =
					axis === 'rows' ? ax.rows.rankOf(cx.ctx.row) : ax.cols.rankOf(cx.ctx.col)
				return rank < 0 ? ERR['#REF!'] : rank + 1
			}
			const a = args[0]
			if (isErr(a)) return a
			if (!isRef(a)) return ERR['#VALUE!']
			return (axis === 'rows' ? a.r0 : a.c0) + 1
		}
	}
}

function size(axis: 'rows' | 'cols'): FuncDef {
	return {
		minArgs: 1,
		maxArgs: 1,
		refArgs: [0],
		impl: ([a]) => {
			if (isErr(a)) return a
			if (isRef(a)) return axis === 'rows' ? fullRows(a) : fullCols(a)
			const m = toMatrix(a)
			return axis === 'rows' ? m.length : width(m)
		}
	}
}

export const LOOKUP_FUNCS: Readonly<Record<string, FuncDef>> = {
	VLOOKUP: { minArgs: 3, maxArgs: 4, impl: (args, cx) => vlookup(args, cx, false) },
	HLOOKUP: { minArgs: 3, maxArgs: 4, impl: (args, cx) => vlookup(args, cx, true) },
	LOOKUP: {
		minArgs: 2,
		maxArgs: 3,
		impl: (args) => {
			const v = topLeft(args[0] as Value)
			if (isErr(v)) return v
			if (isErr(args[1])) return args[1]
			const m = toMatrix(args[1] as Value)
			let keys: Scalar[]
			let results: Scalar[]
			if (args.length > 2) {
				if (isErr(args[2])) return args[2]
				keys = vector(m) ?? column(m, 0)
				results = toMatrix(args[2] as Value).flat()
			} else if (width(m) > m.length) {
				keys = m[0]
				results = m[m.length - 1]
			} else {
				keys = column(m, 0)
				results = column(m, width(m) - 1)
			}
			if (v === null) return ERR['#N/A']
			const i = approx(keys, v, 1)
			return i < 0 || i >= results.length ? ERR['#N/A'] : results[i]
		}
	},
	MATCH: {
		minArgs: 2,
		maxArgs: 3,
		impl: (args, cx) => {
			const v = topLeft(args[0] as Value)
			if (isErr(v)) return v
			if (isErr(args[1])) return args[1]
			const vec = vector(toMatrix(args[1] as Value))
			if (!vec) return ERR['#N/A']
			const t = num(args[2], 1)
			if (isErr(t)) return t
			if (v === null) return ERR['#N/A']
			const i = t === 0 ? exact(vec, v, true, cx.ctx) : approx(vec, v, t > 0 ? 1 : -1)
			return i < 0 ? ERR['#N/A'] : i + 1
		}
	},
	XLOOKUP: {
		minArgs: 3,
		maxArgs: 6,
		impl: (args, cx) => {
			const v = topLeft(args[0] as Value)
			if (isErr(v)) return v
			if (isErr(args[1])) return args[1]
			if (isErr(args[2])) return args[2]
			const lm = toMatrix(args[1] as Value)
			const keys = vector(lm)
			if (!keys) return ERR['#VALUE!']
			const ret = toMatrix(args[2] as Value)
			// a single key has no direction of its own: the return range decides
			const byRow = keys.length === 1 ? ret.length === 1 : width(lm) === 1
			if (byRow ? ret.length !== keys.length : width(ret) !== keys.length)
				return ERR['#VALUE!']
			const mm = num(args[4], 0)
			if (isErr(mm)) return mm
			const sm = num(args[5], 1)
			if (isErr(sm)) return sm
			const reverse = sm < 0
			const i =
				mm === 0 || mm === 2
					? exact(keys, v, mm === 2, cx.ctx, reverse)
					: mm === -1 || mm === 1
						? closest(keys, v, mm, reverse, cx.ctx)
						: -2
			if (i === -2) return ERR['#VALUE!']
			if (i < 0) return args.length > 3 && args[3] !== null ? (args[3] as Value) : ERR['#N/A']
			const out: Matrix = byRow ? [ret[i]] : ret.map((row) => [row[i]])
			return out.length === 1 && out[0].length === 1 ? out[0][0] : out
		}
	},
	INDEX: {
		minArgs: 2,
		maxArgs: 3,
		refArgs: [0],
		impl: (args, cx) => {
			const src = refOrMatrix(args[0], cx)
			if (isErr(src)) return src
			const rows = src.m.length
			const cols = width(src.m)
			let r = num(args[1], 0)
			if (isErr(r)) return r
			let c = num(args[2], args.length > 2 ? 0 : cols === 1 ? 1 : 0)
			if (isErr(c)) return c
			if (args.length < 3 && rows === 1 && cols > 1) {
				c = r
				r = 1
			}
			r = Math.trunc(r)
			c = Math.trunc(c)
			// an open range covers the existing rows only, but the rows past them are just blank
			const maxR = src.ref ? fullRows(src.ref) : rows
			const maxC = src.ref ? fullCols(src.ref) : cols
			if (r < 0 || c < 0 || r > maxR || c > maxC) return ERR['#REF!']
			const [r0, r1] = r === 0 ? [0, rows - 1] : [r - 1, r - 1]
			const [c0, c1] = c === 0 ? [0, cols - 1] : [c - 1, c - 1]
			if (src.ref) {
				const b = src.ref
				return {
					sheet: b.sheet,
					r0: b.r0 + r0,
					r1: b.r0 + r1,
					c0: b.c0 + c0,
					c1: b.c0 + c1
				}
			}
			const out = src.m.slice(r0, r1 + 1).map((row) => row.slice(c0, c1 + 1))
			return out.length === 1 && out[0].length === 1 ? out[0][0] : out
		}
	},
	ROW: rowCol('rows'),
	COLUMN: rowCol('cols'),
	ROWS: size('rows'),
	COLUMNS: size('cols'),
	OFFSET: {
		minArgs: 3,
		maxArgs: 5,
		refArgs: [0],
		impl: (args) => {
			const ref = args[0]
			if (isErr(ref)) return ref
			if (!isRef(ref)) return ERR['#VALUE!']
			const nums: number[] = []
			for (let i = 1; i < 5; i++) {
				const d = i < 3 ? 0 : i === 3 ? ref.r1 - ref.r0 + 1 : ref.c1 - ref.c0 + 1
				const n = num(args[i], d)
				if (isErr(n)) return n
				nums.push(Math.trunc(n))
			}
			const [dr, dc, h, w] = nums
			const r0 = ref.r0 + dr
			const c0 = ref.c0 + dc
			if (h === 0 || w === 0) return ERR['#REF!']
			// A negative size extends up / left from the offset cell (Excel)
			const [ra, rb] = h > 0 ? [r0, r0 + h - 1] : [r0 + h + 1, r0]
			const [ca, cb] = w > 0 ? [c0, c0 + w - 1] : [c0 + w + 1, c0]
			if (ra < 0 || ca < 0) return ERR['#REF!']
			return { sheet: ref.sheet, r0: ra, c0: ca, r1: rb, c1: cb }
		}
	},
	INDIRECT: {
		minArgs: 1,
		maxArgs: 2,
		impl: (args, cx) => {
			const t = toText(args[0] as Value)
			if (isErr(t)) return t
			const a1 = args.length > 1 ? toBool(args[1] as Value) : true
			if (isErr(a1)) return a1
			// R1C1 text is not supported (→ #REF!); add an R1C1 lexer mode if needed
			return a1 ? indirect(t, cx) : ERR['#REF!']
		}
	},
	ADDRESS: {
		minArgs: 2,
		maxArgs: 5,
		impl: (args) => {
			const row = num(args[0], 0)
			if (isErr(row)) return row
			const col = num(args[1], 0)
			if (isErr(col)) return col
			const abs = num(args[2], 1)
			if (isErr(abs)) return abs
			const a1 = args.length > 3 && args[3] !== null ? toBool(args[3] as Value) : true
			if (isErr(a1)) return a1
			const r = Math.trunc(row)
			const c = Math.trunc(col)
			if (r < 1 || c < 1 || abs < 1 || abs > 4) return ERR['#VALUE!']
			const absRow = abs === 1 || abs === 2
			const absCol = abs === 1 || abs === 3
			const addr = a1
				? formatCellA1({ row: r - 1, col: c - 1, absRow, absCol })
				: `R${absRow ? r : `[${r}]`}C${absCol ? c : `[${c}]`}`
			if (args.length < 5 || args[4] === null) return addr
			const sheet = toText(args[4] as Value)
			return isErr(sheet) ? sheet : `${quoteSheetName(sheet)}!${addr}`
		}
	}
}

// vim: ts=4
