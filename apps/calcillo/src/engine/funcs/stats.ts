// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Statistics and the conditional aggregates (*IF / *IFS, which are reference-aware).

import * as F from '@formulajs/formulajs'
import { parseValue } from 'numfmt'

import {
	type Arg,
	type CallCtx,
	charge,
	type EvalCtx,
	type FuncDef,
	fullCols,
	fullRows,
	isRef,
	type Ref
} from '../eval'
import {
	compareFolded,
	ERR,
	type ErrValue,
	flatten,
	fold,
	interpolate,
	isErr,
	type Matrix,
	parseNumber,
	type Scalar,
	toNumber,
	topLeft,
	type Value
} from '../value'
import { ALL_ARGS, argValue, fj, numAgg, pairedNumbers, toMatrix, wildcard } from './formulajs'
import { MATH_FUNCS } from './math'

/** A *IF criterion (`">=3"`, `"<>"`, `"a*"`, `5`, `TRUE`) as a predicate over cell values */
export function criterion(crit: Scalar, ctx: EvalCtx): (x: Scalar) => boolean {
	const c = crit ?? 0 // an empty criterion cell counts as 0 (Excel); `""` matches blanks
	if (isErr(c)) return (x) => isErr(x) && x.err === c.err
	if (typeof c === 'boolean') return (x) => x === c
	// Excel's rule: digits stored as text equal the number, whatever their form ("0123" = 123)
	const equals = (x: Scalar, n: number) => (typeof x === 'string' ? parseNumber(x) : x) === n
	if (typeof c === 'number') return (x) => equals(x, c)
	const m = /^(<=|>=|<>|=|<|>)?([\s\S]*)$/.exec(c) as RegExpExecArray
	const op = m[1] ?? '='
	const rest = m[2]
	const test = (d: number): boolean =>
		op === '='
			? d === 0
			: op === '<>'
				? d !== 0
				: op === '<'
					? d < 0
					: op === '<='
						? d <= 0
						: op === '>'
							? d > 0
							: d >= 0
	const n = parseNumber(rest)
	if (n !== undefined) {
		if (op === '=') return (x) => equals(x, n)
		if (op === '<>') return (x) => !equals(x, n)
		return (x) => typeof x === 'number' && test(x - n)
	}
	// a date, time, currency… as VALUE reads it; a text cell can still equal the text as written
	const parsed = parseValue(rest, { locale: 'en' })?.value
	if (typeof parsed === 'number') {
		const pat = wildcard(rest, ctx)
		return (x) => {
			if (typeof x === 'number') return test(x - parsed)
			if (op !== '=' && op !== '<>') return false
			return (typeof x === 'string' && pat.test(x)) === (op === '=')
		}
	}
	const u = rest.toUpperCase()
	if (u === 'TRUE' || u === 'FALSE') {
		const b = u === 'TRUE'
		return (x) => (typeof x === 'boolean' ? test(Number(x) - Number(b)) : op === '<>')
	}
	if (rest === '') {
		const blank = (x: Scalar) => x === null || x === ''
		return op === '=' ? blank : op === '<>' ? (x) => !blank(x) : () => false
	}
	if (op === '=' || op === '<>') {
		const pat = wildcard(rest, ctx)
		const eq = (x: Scalar) => typeof x === 'string' && pat.test(x)
		return op === '=' ? eq : (x) => !eq(x)
	}
	const folded = fold(rest)
	return (x) => {
		if (typeof x !== 'string') return false
		const d = compareFolded(fold(x), folded)
		return !isErr(d) && test(d)
	}
}

function matrixOf(a: Arg, cx: CallCtx): Matrix | ErrValue {
	const { v } = argValue(a, cx)
	return isErr(v) ? v : toMatrix(v)
}

/** `a` resized to rows × cols from its top-left when it is a reference (SUMIF's sum_range) */
function sizedLike(a: Arg, rows: number, cols: number, cx: CallCtx): Matrix | ErrValue {
	if (!isRef(a) || rows === 0 || cols === 0) return matrixOf(a, cx)
	return toMatrix(cx.deref({ ...a, r1: a.r0 + rows - 1, c1: a.c0 + cols - 1 }))
}

/**
 * Cells matching every (range, criterion) pair in args[from..]. All ranges must share a shape as
 * written, and so must `target`, the matrix of args[0]. `A:A` ends at its own sheet's last row, so
 * the matrices may differ in size: the rest of a shorter one is blank, and may match
 */
function matches(
	args: readonly Arg[],
	from: number,
	cx: CallCtx,
	target?: Matrix
): [number, number][] | ErrValue {
	if ((args.length - from) % 2 !== 0) return ERR['#VALUE!']
	const ranges: { a: Arg; m: Matrix }[] = target ? [{ a: args[0], m: target }] : []
	const tests: { m: Matrix; p: (x: Scalar) => boolean }[] = []
	for (let i = from; i < args.length; i += 2) {
		const m = matrixOf(args[i], cx)
		if (isErr(m)) return m
		ranges.push({ a: args[i], m })
		tests.push({ m, p: criterion(topLeft(argValue(args[i + 1], cx).v), cx.ctx) })
	}
	let rows = 0
	let cols = 0
	let largest = 0
	const shapes = new Set<string>()
	for (const { a, m } of ranges) {
		const r = m.length
		const c = m[0]?.length ?? 0
		shapes.add(isRef(a) ? `${fullRows(a)}:${fullCols(a)}` : `${r}:${c}`)
		rows = Math.max(rows, r)
		cols = Math.max(cols, c)
		largest = Math.max(largest, r * c)
	}
	if (shapes.size > 1) return ERR['#VALUE!']
	// each matrix is paid for already, but not their bounding box
	if (rows * cols > largest) charge(cx.ctx, rows * cols)
	const hits: [number, number][] = []
	for (let y = 0; y < rows; y++) {
		for (let x = 0; x < cols; x++) {
			if (tests.every(({ m, p }) => p(m[y]?.[x] ?? null))) hits.push([y, x])
		}
	}
	return hits
}

/** Numbers of `target` at the hit positions; an error at a hit propagates */
function picked(target: Matrix, hits: [number, number][]): number[] | ErrValue {
	const out: number[] = []
	for (const [y, x] of hits) {
		const v = target[y]?.[x] ?? null
		if (isErr(v)) return v
		if (typeof v === 'number') out.push(v)
	}
	return out
}

type Agg = (ns: number[]) => Value
const sum: Agg = (ns) => ns.reduce((s, n) => s + n, 0)
const avg: Agg = (ns) => (ns.length ? (sum(ns) as number) / ns.length : ERR['#DIV/0!'])

/** SUMIF / AVERAGEIF: (range, criterion, [target]) */
function ifOne(agg: Agg): FuncDef {
	return {
		minArgs: 2,
		maxArgs: 3,
		refArgs: ALL_ARGS,
		impl: (args, cx) => {
			const hits = matches(args.slice(0, 2), 0, cx)
			if (isErr(hits)) return hits
			const range = matrixOf(args[0], cx) as Matrix
			const target =
				args.length > 2
					? sizedLike(args[2], range.length, range[0]?.length ?? 0, cx)
					: range
			if (isErr(target)) return target
			const ns = picked(target, hits)
			return isErr(ns) ? ns : agg(ns)
		}
	}
}

/** SUMIFS / AVERAGEIFS: (target, range1, crit1, ...) */
function ifMany(agg: Agg): FuncDef {
	return {
		minArgs: 3,
		maxArgs: 255,
		refArgs: ALL_ARGS,
		impl: (args, cx) => {
			const target = matrixOf(args[0], cx)
			if (isErr(target)) return target
			const hits = matches(args, 1, cx, target)
			if (isErr(hits)) return hits
			const ns = picked(target, hits)
			return isErr(ns) ? ns : agg(ns)
		}
	}
}

function countHits(from: number) {
	return (args: readonly Arg[], cx: CallCtx) => {
		const hits = matches(args, from, cx)
		return isErr(hits) ? hits : hits.length
	}
}

const NUM = ERR['#NUM!']
const NA = ERR['#N/A']
const DIV0 = ERR['#DIV/0!']

const total = (ns: readonly number[]) => ns.reduce((s, n) => s + n, 0)
const mean = (ns: readonly number[]) => total(ns) / ns.length
/** Σ (x - mean)^k */
const moment = (ns: readonly number[], k: number) => {
	const m = mean(ns)
	return total(ns.map((n) => (n - m) ** k))
}

/** Variance with `ddof` 1 (sample) or 0 (population) */
const variance = (ddof: number, f = (v: number) => v): FuncDef =>
	numAgg((ns) => (ns.length <= ddof ? DIV0 : f(moment(ns, 2) / (ns.length - ddof))))

/** MODE: the most frequent number, the first one met on a tie */
const mode = numAgg((ns) => {
	const counts = new Map<number, number>()
	for (const n of ns) counts.set(n, (counts.get(n) ?? 0) + 1)
	let best: number | undefined
	let most = 1
	for (const [n, c] of counts) {
		if (c > most) {
			best = n
			most = c
		}
	}
	return best ?? NA
})

/** The k-th percentile; `exc` is the (n + 1)-based exclusive variant */
function percentile(ns: readonly number[], k: number, exc: boolean): Value {
	const s = [...ns].sort((x, y) => x - y)
	const at = exc ? k * (s.length + 1) - 1 : k * (s.length - 1)
	if (!s.length || !(k >= 0 && k <= 1) || at < 0 || at > s.length - 1) return NUM
	return interpolate(s, at)
}

const percentiles = (exc: boolean): FuncDef => fj((ns, k) => percentile(ns, k, exc), 'an', 2)
const quartiles = (exc: boolean): FuncDef =>
	fj((ns, q) => percentile(ns, Math.trunc(q) / 4, exc), 'an', 2)

function percentRank(ns: number[], x: number, digits = 3): Value {
	if (!ns.length || digits < 1) return NUM
	const s = [...ns].sort((p, q) => p - q)
	const i = s.findIndex((n) => n >= x)
	if (i < 0 || x < s[0]) return NA
	if (s.length === 1) return 1
	const rank = s[i] === x ? i : i - 1 + (x - s[i - 1]) / (s[i] - s[i - 1])
	const p = 10 ** Math.trunc(digits)
	// truncated, not rounded; the epsilon keeps 0.29 from becoming 0.289
	return Math.floor((rank / (s.length - 1)) * p + 1e-9) / p
}

/** RANK.EQ, or RANK.AVG (the mean rank of equal numbers) */
const rank = (average: boolean): FuncDef =>
	fj(
		(x: number, ns: number[], order = 0) => {
			const ties = ns.filter((n) => n === x).length
			if (!ties) return NA
			const before = ns.filter((n) => (order ? n < x : n > x)).length
			return before + 1 + (average ? (ties - 1) / 2 : 0)
		},
		'nan',
		2,
		3
	)

/** A statistic over the pairs of two ranges, in argument order */
const paired = (f: (a: number[], b: number[]) => Value): FuncDef => ({
	minArgs: 2,
	maxArgs: 2,
	refArgs: ALL_ARGS,
	impl: ([a, b], cx) => {
		const p = pairedNumbers(a, b, cx)
		return isErr(p) ? p : f(p[0], p[1])
	}
})

/** Σ (a - mean a)(b - mean b) */
const cross = (a: number[], b: number[]) => {
	const ma = mean(a)
	const mb = mean(b)
	return total(a.map((x, i) => (x - ma) * (b[i] - mb)))
}
const covariance = (ddof: number): FuncDef =>
	paired((a, b) => (a.length <= ddof ? DIV0 : cross(a, b) / (a.length - ddof)))

const correl = (a: number[], b: number[]): number =>
	cross(a, b) / Math.sqrt(moment(a, 2) * moment(b, 2))
const orDiv0 = (n: number): Value => (Number.isFinite(n) ? n : DIV0)

/** Least-squares line: [slope, intercept] (not finite when the x values do not vary) */
const line = (ys: number[], xs: number[]): [number, number] => {
	const slope = cross(ys, xs) / moment(xs, 2)
	return [slope, mean(ys) - slope * mean(xs)]
}

/** AVERAGEA & co: like `numbers`, but a referenced text counts as 0 and a boolean as 1 / 0 */
const numAggA = (agg: Agg): FuncDef => ({
	minArgs: 1,
	maxArgs: 255,
	refArgs: ALL_ARGS,
	impl: (args, cx) => {
		const ns: number[] = []
		for (const a of args) {
			const { v, fromRef } = argValue(a, cx)
			for (const x of flatten(v)) {
				if (fromRef && x === null) continue
				const n = fromRef && typeof x === 'string' ? 0 : toNumber(x)
				if (isErr(n)) return n
				ns.push(n)
			}
		}
		return agg(ns)
	}
})

const min: Agg = (ns) => (ns.length ? ns.reduce((a, b) => Math.min(a, b)) : 0)
const max: Agg = (ns) => (ns.length ? ns.reduce((a, b) => Math.max(a, b)) : 0)

const normDist = fj(
	(x, m, sd, cumulative) => (sd <= 0 ? NUM : F.NORMDIST(x, m, sd, cumulative !== 0)),
	'n',
	4
)
const normInv = (p: number, m: number, sd: number) =>
	p <= 0 || p >= 1 || sd <= 0 ? NUM : F.NORMINV(p, m, sd)
const confidence = fj(
	(alpha, sd, n) =>
		alpha <= 0 || alpha >= 1 || sd <= 0 || n < 1
			? NUM
			: (-F.NORMSINV(alpha / 2) * sd) / Math.sqrt(Math.trunc(n)),
	'n',
	3
)

/** SUBTOTAL's functions by code - 1; 101-111 are the same ones without hidden rows */
const SUBTOTALS = [
	'AVERAGE',
	'COUNT',
	'COUNTA',
	'MAX',
	'MIN',
	'PRODUCT',
	'STDEV',
	'STDEVP',
	'SUM',
	'VAR',
	'VARP'
]

const isSubtotal = (f: string | undefined): boolean =>
	f !== undefined && /\bSUBTOTAL\(/.test(f.replace(/"[^"]*"/g, ''))

/** The cells a SUBTOTAL sees in `ref`: no other SUBTOTALs and, optionally, no hidden rows */
function subtotalCells(ref: Ref, cx: CallCtx, skipHidden: boolean): Scalar[] {
	const ax = cx.ctx.axes(ref.sheet)
	return toMatrix(cx.deref(ref)).flatMap((cells, i) => {
		const row = ax?.rows.idAt(ref.r0 + i)
		if (!ax || !row || (skipHidden && cx.ctx.rowHidden(ref.sheet, row))) return []
		return cells.filter((_, j) => {
			const col = ax.cols.idAt(ref.c0 + j)
			return col && !isSubtotal(cx.ctx.getFormula(ref.sheet, row, col))
		})
	})
}

export const STATS_FUNCS: Readonly<Record<string, FuncDef>> = {
	AVERAGE: numAgg(avg),
	MIN: numAgg(min),
	MAX: numAgg(max),
	COUNT: {
		minArgs: 1,
		maxArgs: 255,
		refArgs: ALL_ARGS,
		impl: (args, cx) => {
			let n = 0
			for (const a of args) {
				const { v, fromRef } = argValue(a, cx)
				for (const x of flatten(v)) {
					if (typeof x === 'number') n++
					else if (!fromRef && x !== null && !isErr(x) && !isErr(toNumber(x))) n++
				}
			}
			return n
		}
	},
	COUNTA: {
		minArgs: 1,
		maxArgs: 255,
		refArgs: ALL_ARGS,
		impl: (args, cx) => {
			let n = 0
			for (const a of args) {
				const { v, fromRef } = argValue(a, cx)
				for (const x of flatten(v)) if (x !== null || !fromRef) n++
			}
			return n
		}
	},
	COUNTBLANK: {
		minArgs: 1,
		maxArgs: 1,
		refArgs: [0],
		impl: ([a], cx) => {
			const m = matrixOf(a, cx)
			if (isErr(m)) return m
			return m.flat().filter((x) => x === null || x === '').length
		}
	},
	COUNTIF: { minArgs: 2, maxArgs: 2, refArgs: ALL_ARGS, impl: countHits(0) },
	COUNTIFS: { minArgs: 2, maxArgs: 254, refArgs: ALL_ARGS, impl: countHits(0) },
	SUMIF: ifOne(sum),
	SUMIFS: ifMany(sum),
	AVERAGEIF: ifOne(avg),
	AVERAGEIFS: ifMany(avg),
	MAXIFS: ifMany(max),
	MINIFS: ifMany(min),
	AVERAGEA: numAggA(avg),
	MAXA: numAggA(max),
	MINA: numAggA(min),
	RANK: rank(false),
	'RANK.EQ': rank(false),
	'RANK.AVG': rank(true),
	VAR: variance(1),
	'VAR.S': variance(1),
	VARP: variance(0),
	'VAR.P': variance(0),
	STDEV: variance(1, Math.sqrt),
	'STDEV.S': variance(1, Math.sqrt),
	STDEVP: variance(0, Math.sqrt),
	'STDEV.P': variance(0, Math.sqrt),
	MODE: mode,
	'MODE.SNGL': mode,
	PERCENTILE: percentiles(false),
	'PERCENTILE.INC': percentiles(false),
	'PERCENTILE.EXC': percentiles(true),
	QUARTILE: quartiles(false),
	'QUARTILE.INC': quartiles(false),
	'QUARTILE.EXC': quartiles(true),
	PERCENTRANK: fj(percentRank, 'ann', 2, 3),
	'PERCENTRANK.INC': fj(percentRank, 'ann', 2, 3),
	CORREL: paired((a, b) => orDiv0(correl(a, b))),
	PEARSON: paired((a, b) => orDiv0(correl(a, b))),
	RSQ: paired((a, b) => orDiv0(correl(a, b) ** 2)),
	COVAR: covariance(0),
	'COVARIANCE.P': covariance(0),
	'COVARIANCE.S': covariance(1),
	SLOPE: paired((ys, xs) => orDiv0(line(ys, xs)[0])),
	INTERCEPT: paired((ys, xs) => orDiv0(line(ys, xs)[1])),
	FORECAST: {
		minArgs: 3,
		maxArgs: 3,
		refArgs: ALL_ARGS,
		impl: ([a, ys, xs], cx) => {
			const x = toNumber(argValue(a, cx).v)
			if (isErr(x)) return x
			const p = pairedNumbers(ys, xs, cx)
			if (isErr(p)) return p
			const [slope, intercept] = line(p[0], p[1])
			return orDiv0(intercept + slope * x)
		}
	},
	GEOMEAN: numAgg((ns) =>
		!ns.length || ns.some((n) => n <= 0) ? NUM : Math.exp(mean(ns.map(Math.log)))
	),
	HARMEAN: numAgg((ns) =>
		!ns.length || ns.some((n) => n <= 0) ? NUM : 1 / mean(ns.map((n) => 1 / n))
	),
	TRIMMEAN: fj(
		(ns: number[], part) => {
			if (!ns.length || part < 0 || part >= 1) return NUM
			const cut = Math.floor((ns.length * part) / 2)
			return mean([...ns].sort((a, b) => a - b).slice(cut, ns.length - cut))
		},
		'an',
		2
	),
	AVEDEV: numAgg((ns) => {
		const m = mean(ns)
		return ns.length ? mean(ns.map((n) => Math.abs(n - m))) : NUM
	}),
	DEVSQ: numAgg((ns) => (ns.length ? moment(ns, 2) : NUM)),
	SKEW: numAgg((ns) => {
		const n = ns.length
		const sd = Math.sqrt(moment(ns, 2) / (n - 1))
		return n < 3 || sd === 0 ? DIV0 : (n * moment(ns, 3)) / ((n - 1) * (n - 2) * sd ** 3)
	}),
	KURT: numAgg((ns) => {
		const n = ns.length
		const v = moment(ns, 2) / (n - 1)
		if (n < 4 || v === 0) return DIV0
		const scale = (n * (n + 1)) / ((n - 1) * (n - 2) * (n - 3))
		return (scale * moment(ns, 4)) / v ** 2 - (3 * (n - 1) ** 2) / ((n - 2) * (n - 3))
	}),
	STANDARDIZE: fj((x, m, sd) => (sd <= 0 ? NUM : (x - m) / sd), 'n', 3),
	NORMDIST: normDist,
	'NORM.DIST': normDist,
	NORMSDIST: fj((z) => F.NORMSDIST(z, true), 'n', 1),
	'NORM.S.DIST': fj((z, cumulative) => F.NORMSDIST(z, cumulative !== 0), 'n', 2),
	NORMINV: fj(normInv, 'n', 3),
	'NORM.INV': fj(normInv, 'n', 3),
	NORMSINV: fj((p) => normInv(p, 0, 1), 'n', 1),
	'NORM.S.INV': fj((p) => normInv(p, 0, 1), 'n', 1),
	CONFIDENCE: confidence,
	'CONFIDENCE.NORM': confidence,
	SUBTOTAL: {
		minArgs: 2,
		maxArgs: 255,
		refArgs: ALL_ARGS,
		impl: ([c, ...refs], cx) => {
			const n = toNumber(argValue(c, cx).v)
			if (isErr(n)) return n
			const code = Math.trunc(n)
			const name = SUBTOTALS[(code > 100 ? code - 100 : code) - 1]
			if (!name) return ERR['#VALUE!']
			const cells: Scalar[] = []
			for (const r of refs) {
				if (!isRef(r)) return isErr(r) ? r : ERR['#VALUE!']
				for (const x of subtotalCells(r, cx, code > 100)) cells.push(x)
			}
			const def = MATH_FUNCS[name] ?? STATS_FUNCS[name]
			return def.lazy ? ERR['#VALUE!'] : def.impl([[cells]], cx)
		}
	}
}

// vim: ts=4
