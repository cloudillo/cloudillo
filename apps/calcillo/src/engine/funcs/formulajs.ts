// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Shared argument helpers and the `@formulajs/formulajs` adapter: pure scalar bodies are
// delegated, but coercion, error propagation and range flattening stay ours.

import * as F from '@formulajs/formulajs'

import { type Arg, type CallCtx, charge, type EvalCtx, type FuncDef, isRef, power } from '../eval'
import {
	ERR,
	type ErrValue,
	flatten,
	isErr,
	isErrCode,
	isMatrix,
	MAX_TEXT,
	type Matrix,
	type Scalar,
	toNumber,
	topLeft,
	toText,
	type Value
} from '../value'

/** `refArgs` covering every argument position */
export const ALL_ARGS: readonly number[] = Array.from({ length: 255 }, (_, i) => i)

/** An argument's value, and whether it came through a reference (or is an array) */
export function argValue(a: Arg, cx: CallCtx): { v: Value; fromRef: boolean } {
	if (isRef(a)) return { v: cx.deref(a), fromRef: true }
	return { v: a, fromRef: isMatrix(a) }
}

/** A scalar argument as a number; `dflt` when it is missing or empty */
export function num(a: Arg | undefined, dflt = 0): number | ErrValue {
	return a === undefined || a === null ? dflt : toNumber(a as Value)
}

/** Any argument as a matrix (scalars become 1×1) */
export function toMatrix(v: Value): Matrix {
	return isMatrix(v) ? v : [[v]]
}

/**
 * SUM-style numbers: direct scalars are coerced (bad text → #VALUE!), references and arrays
 * contribute only their numbers; any error propagates. Expects `refArgs: ALL_ARGS`.
 */
export function numbers(args: readonly Arg[], cx: CallCtx): number[] | ErrValue {
	const out: number[] = []
	for (const a of args) {
		const { v, fromRef } = argValue(a, cx)
		if (isErr(v)) return v
		if (fromRef) {
			for (const x of flatten(v)) {
				if (isErr(x)) return x
				if (typeof x === 'number') out.push(x)
			}
		} else {
			const n = toNumber(v)
			if (isErr(n)) return n
			out.push(n)
		}
	}
	return out
}

/** Every scalar of every argument, references dereferenced */
export function scalars(args: readonly Arg[], cx: CallCtx): Scalar[] {
	return args.flatMap((a) => flatten(argValue(a, cx).v))
}

/** An aggregate over SUM-style numbers (see `numbers`) */
export function numAgg(agg: (ns: number[]) => Value): FuncDef {
	return {
		minArgs: 1,
		maxArgs: 255,
		refArgs: ALL_ARGS,
		impl: (args, cx) => {
			const ns = numbers(args, cx)
			return isErr(ns) ? ns : agg(ns)
		}
	}
}

/**
 * Two equally long ranges as pairs, dropping a pair when either side is not a number; different
 * sizes are #N/A and errors propagate. `strict` (XNPV, XIRR) drops nothing: a non-number is
 * #VALUE! and different sizes are #NUM!.
 */
export function pairedNumbers(
	a: Arg,
	b: Arg,
	cx: CallCtx,
	strict = false
): [number[], number[]] | ErrValue {
	const xs = flatten(argValue(a, cx).v)
	const ys = flatten(argValue(b, cx).v)
	const err = [...xs, ...ys].find(isErr)
	if (err) return err
	if (xs.length !== ys.length) return ERR[strict ? '#NUM!' : '#N/A']
	const out: [number[], number[]] = [[], []]
	for (let i = 0; i < xs.length; i++) {
		const x = xs[i]
		const y = ys[i]
		if (typeof x === 'number' && typeof y === 'number') {
			out[0].push(x)
			out[1].push(y)
		} else if (strict) return ERR['#VALUE!']
	}
	return out
}

/** Upper case that never shifts an index (`ß`, whose upper case is longer, stays) */
function fold(s: string): string {
	const u = s.toUpperCase()
	if (u.length === s.length) return u
	let out = ''
	for (let i = 0; i < s.length; i++) {
		const c = s[i].toUpperCase()
		out += c.length === 1 ? c : s[i]
	}
	return out
}

/** Excel's longest wildcard pattern */
const MAX_PATTERN = 255

/**
 * `*` `?` wildcards with `~` escape, case-insensitive. `test` matches the whole string; `search`
 * gives the index of the first match anywhere, or -1. A pattern over 255 units never matches.
 * O(text × pattern) worst case, charged up front. A comparison is far cheaper than an
 * AST step, so 100 of them cost one: a COUNTIF over 100k short texts stays well inside `MAX_STEPS`.
 */
export function wildcard(
	pattern: string,
	ctx: EvalCtx
): {
	test(s: string): boolean
	search(s: string): number
} {
	if (pattern.length > MAX_PATTERN) return { test: () => false, search: () => -1 }
	// the literal runs between the `*`s; null is a `?`
	const segs: (string | null)[][] = [[]]
	const p = fold(pattern)
	for (let i = 0; i < p.length; i++) {
		if (p[i] === '*') segs.push([])
		else if (p[i] === '?') segs[segs.length - 1].push(null)
		else {
			if (p[i] === '~' && i + 1 < p.length) i++
			segs[segs.length - 1].push(p[i])
		}
	}
	const min = segs.reduce((n, seg) => n + seg.length, 0)
	const matchAt = (s: string, seg: (string | null)[], at: number) => {
		for (let j = 0; j < seg.length; j++) {
			if (seg[j] !== null && seg[j] !== s[at + j]) return false
		}
		return true
	}
	const find = (s: string, seg: (string | null)[], from: number, end: number) => {
		for (let i = from; i + seg.length <= end; i++) if (matchAt(s, seg, i)) return i
		return -1
	}
	const pay = (text: string) => charge(ctx, Math.ceil((text.length * pattern.length) / 100))
	const first = segs[0]
	const last = segs[segs.length - 1]
	// taking every segment leftmost leaves the most room for the next: no backtracking needed
	return {
		test: (text) => {
			pay(text)
			if (text.length < min || (segs.length === 1 && text.length > min)) return false
			const s = fold(text)
			if (!matchAt(s, first, 0)) return false
			if (segs.length === 1) return true
			const end = s.length - last.length
			let at = first.length
			for (const seg of segs.slice(1, -1)) {
				const i = find(s, seg, at, end)
				if (i < 0) return false
				at = i + seg.length
			}
			return matchAt(s, last, end)
		},
		search: (text) => {
			pay(text)
			const s = fold(text)
			let start = -1
			let at = 0
			for (const seg of segs) {
				const i = find(s, seg, at, s.length)
				if (i < 0) return -1
				if (start < 0) start = i
				at = i + seg.length
			}
			return start
		}
	}
}

/** A formulajs result (or one of our own error values) as a spreadsheet value */
export function fromFormulajs(r: unknown): Value {
	if (r instanceof Error) return isErrCode(r.message) ? ERR[r.message] : ERR['#VALUE!']
	if (isErr(r)) return r
	// + 0 turns -0 into 0
	if (typeof r === 'number') return Number.isFinite(r) ? r + 0 : ERR['#NUM!']
	if (typeof r === 'string' || typeof r === 'boolean') return r
	return ERR['#VALUE!']
}

// biome-ignore lint/suspicious/noExplicitAny: formulajs functions are untyped variadics
type FjFn = (...args: any[]) => unknown

/**
 * Wrap a formulajs function, or our own over plain numbers and texts. `sig` gives each argument's coercion, its last letter repeating:
 * `n` number, `s` text, `a` number array (SUM-style, see `numbers`).
 */
export function fj(fn: FjFn, sig: string, minArgs: number, maxArgs = minArgs): FuncDef {
	const kindAt = (i: number) => sig[Math.min(i, sig.length - 1)]
	return {
		minArgs,
		maxArgs,
		refArgs: ALL_ARGS.filter((i) => kindAt(i) === 'a'),
		scalarArgs: ALL_ARGS.filter((i) => kindAt(i) !== 'a'),
		impl: (args, cx) => {
			const conv: unknown[] = []
			for (let i = 0; i < args.length; i++) {
				const kind = kindAt(i)
				let x: number | string | number[] | ErrValue
				if (kind === 'a') x = numbers([args[i]], cx)
				else {
					const v = topLeft(argValue(args[i], cx).v)
					x = kind === 's' ? toText(v) : toNumber(v)
				}
				if (isErr(x)) return x
				conv.push(x)
			}
			try {
				return fromFormulajs(fn(...conv))
			} catch {
				return ERR['#VALUE!']
			}
		}
	}
}

const shift = (x: number, d: number) => {
	const [m, e = '0'] = String(x).split('e')
	return Number(`${m}e${Number(e) + d}`)
}

/** Decimal shift by text, as `1.005 * 100` is 100.499…; a fractional digit count is truncated */
export const roundTo =
	(fn: (x: number) => number) =>
	(x: number, digits = 0): number => {
		const d = Math.trunc(digits)
		const s = shift(Math.abs(x), d)
		return Number.isFinite(s) ? Math.sign(x) * shift(fn(s), -d) : x
	}

/** CEILING / FLOOR for `s` other than 0; `0.7 / 0.1` is 6.999…, so a near-integer quotient counts as one */
const toMultiple = (fn: (x: number) => number) => (n: number, s: number) => {
	if (n > 0 && s < 0) return ERR['#NUM!']
	const q = n / s
	const r = Math.round(q)
	const v = (Math.abs(q - r) <= 4 * Number.EPSILON * Math.abs(q) ? r : fn(q)) * s
	return Number.isInteger(v) ? v : Number(v.toPrecision(15))
}
const ceiling = toMultiple(Math.ceil)
const floor = toMultiple(Math.floor)

/** The exact remainder, with the divisor's sign */
function mod(n: number, d: number): number | ErrValue {
	if (d === 0) return ERR['#DIV/0!']
	const r = n % d
	return r !== 0 && r < 0 !== d < 0 ? r + d : r
}

/** LARGE / SMALL; a fractional k rounds up for LARGE and down for SMALL */
const nth = (large: boolean): FuncDef =>
	fj(
		(ns: number[], k: number) => {
			const i = large ? Math.ceil(k) : Math.floor(k)
			if (i < 1 || i > ns.length) return ERR['#NUM!']
			return [...ns].sort((a, b) => (large ? b - a : a - b))[i - 1]
		},
		'an',
		2
	)

function rept(s: string, times: number): string | ErrValue {
	const n = Math.trunc(times)
	return n < 0 || s.length * n > MAX_TEXT ? ERR['#VALUE!'] : s.repeat(n)
}

function replace(s: string, start: number, count: number, by: string): string | ErrValue {
	const at = Math.trunc(start) - 1
	const n = Math.trunc(count)
	return at < 0 || n < 0 ? ERR['#VALUE!'] : s.slice(0, at) + by + s.slice(at + n)
}

/** FIND / SEARCH may start at any character of the text (at 1 in an empty one) */
export const validStart = (start: number, text: string): boolean =>
	start >= 1 && start <= Math.max(text.length, 1)

function find(what: string, text: string, start = 1): number | ErrValue {
	const from = Math.trunc(start)
	const i = validStart(from, text) ? text.indexOf(what, from - 1) : -1
	return i < 0 ? ERR['#VALUE!'] : i + 1
}

/** Only the plain space: Excel keeps tabs, newlines and non-breaking spaces */
const trim = (s: string) => s.replace(/ +/g, ' ').replace(/^ | $/g, '')

/** Every letter that does not follow a letter is a capital */
const proper = (s: string) =>
	s.toLowerCase().replace(/(?<![\p{L}\p{M}])\p{L}/gu, (ch) => ch.toUpperCase())

/** Delegated to formulajs, or small enough to sit here; own implementations take precedence in `FUNCS` */
export const FORMULAJS_FUNCS: Readonly<Record<string, FuncDef>> = {
	ROUND: fj(roundTo(Math.round), 'n', 2),
	ROUNDUP: fj(roundTo(Math.ceil), 'n', 2),
	ROUNDDOWN: fj(roundTo(Math.floor), 'n', 2),
	INT: fj(F.INT, 'n', 1),
	TRUNC: fj(roundTo(Math.floor), 'n', 1, 2),
	MOD: fj(mod, 'n', 2),
	POWER: fj(power, 'n', 2),
	SQRT: fj(F.SQRT, 'n', 1),
	EXP: fj(F.EXP, 'n', 1),
	LN: fj(F.LN, 'n', 1),
	LOG: fj(
		(n, base = 10) => (base === 10 ? Math.log10(n) : base <= 0 ? ERR['#NUM!'] : F.LOG(n, base)),
		'n',
		1,
		2
	),
	LOG10: fj(Math.log10, 'n', 1),
	SIGN: fj(F.SIGN, 'n', 1),
	CEILING: fj((n, s) => (s === 0 ? 0 : ceiling(n, s)), 'n', 2),
	FLOOR: fj((n, s) => (s === 0 ? ERR['#DIV/0!'] : floor(n, s)), 'n', 2),
	MEDIAN: fj(F.MEDIAN, 'a', 1, 255),
	LARGE: nth(true),
	SMALL: nth(false),
	TRIM: fj(trim, 's', 1),
	PROPER: fj(proper, 's', 1),
	REPLACE: fj(replace, 'snns', 4),
	FIND: fj(find, 'ssn', 2, 3),
	REPT: fj(rept, 'sn', 2)
}

// vim: ts=4
