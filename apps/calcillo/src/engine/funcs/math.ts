// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Math functions that are ours; the rest of the math list comes from `formulajs.ts`.

import type { FuncDef } from '../eval'
import { ERR, isErr, type Matrix, toNumber, type Value } from '../value'
import { ALL_ARGS, argValue, fj, numAgg, numbers, pairedNumbers, toMatrix } from './formulajs'

const NUM = ERR['#NUM!']
const DIV0 = ERR['#DIV/0!']
const MAX_INT = 2 ** 53

/** n! / (n - k)!; stops once it overflows */
function falling(n: number, k: number): number {
	let r = 1
	for (let i = 0; i < k && r < Number.POSITIVE_INFINITY; i++) r *= n - i
	return r
}

function combin(a: number, b: number): Value {
	const n = Math.trunc(a)
	const k = Math.trunc(b)
	if (n < 0 || k < 0 || k > n) return NUM
	let r = 1
	const m = Math.min(k, n - k)
	for (let i = 1; i <= m && r < Number.POSITIVE_INFINITY; i++) r = (r * (n - m + i)) / i
	return r < MAX_INT ? Math.round(r) : r
}

const gcd2 = (a: number, b: number): number => (b ? gcd2(b, a % b) : a)

/** GCD / LCM over truncated non-negative integers */
const integers = (f: (ns: number[]) => number): FuncDef =>
	numAgg((xs) => {
		const ns = xs.map(Math.trunc)
		if (ns.some((n) => n < 0 || n >= MAX_INT)) return NUM
		const r = f(ns)
		return r < MAX_INT ? r : NUM
	})

/** Σ f(x, y) over the paired numbers of two ranges */
const pairSum = (f: (x: number, y: number) => number): FuncDef => ({
	minArgs: 2,
	maxArgs: 2,
	refArgs: ALL_ARGS,
	impl: ([a, b], cx) => {
		const p = pairedNumbers(a, b, cx)
		return isErr(p) ? p : p[0].reduce((s, x, i) => s + f(x, p[1][i]), 0)
	}
})

const ROMAN = { M: 1000, D: 500, C: 100, L: 50, X: 10, V: 5, I: 1 }
const ROMAN_CHARS = Object.keys(ROMAN)
const ROMAN_VALUES = Object.values(ROMAN)

/** `form` 0 is classic; each step up to 4 allows a wider subtraction (499 = CDXCIX … ID) */
function roman(a: number, b = 0): Value {
	let n = Math.trunc(a)
	const form = Math.trunc(b)
	if (n < 0 || n > 3999 || form < 0 || form > 4) return ERR['#VALUE!']
	let out = ''
	for (let i = 0; i < 7; i += 2) {
		const digit = Math.floor(n / ROMAN_VALUES[i])
		if (digit % 5 === 4) {
			const big = digit === 4 ? i - 1 : i - 2
			let small = i
			for (let k = 0; k < form && small < 6; k++) {
				if (ROMAN_VALUES[big] - ROMAN_VALUES[small + 1] > n) break
				small++
			}
			out += ROMAN_CHARS[small] + ROMAN_CHARS[big]
			n += ROMAN_VALUES[small] - ROMAN_VALUES[big]
		} else {
			if (digit > 4) out += ROMAN_CHARS[i - 1]
			out += ROMAN_CHARS[i].repeat(digit % 5)
			n %= ROMAN_VALUES[i]
		}
	}
	return out
}

function arabic(text: string): Value {
	const m = /^(-?)([MDCLXVI]*)$/.exec(text.trim().toUpperCase())
	if (!m) return ERR['#VALUE!']
	const vs = [...m[2]].map((c) => ROMAN[c as keyof typeof ROMAN])
	const n = vs.reduce((s, v, i) => s + (v < (vs[i + 1] ?? 0) ? -v : v), 0)
	return m[1] ? -n : n
}

const badRadix = (r: number) => r < 2 || r > 36

function base(a: number, b: number, len = 0): Value {
	const n = Math.trunc(a)
	const radix = Math.trunc(b)
	if (n < 0 || n >= MAX_INT || badRadix(radix) || len < 0 || len > 255) return NUM
	return n.toString(radix).toUpperCase().padStart(Math.trunc(len), '0')
}

function decimal(text: string, b: number): Value {
	const radix = Math.trunc(b)
	if (badRadix(radix)) return NUM
	let n = 0
	for (const ch of text.trim()) {
		const d = /[0-9a-z]/i.test(ch) ? Number.parseInt(ch, 36) : radix
		if (d >= radix) return NUM
		n = n * radix + d
	}
	return n
}

export const MATH_FUNCS: Readonly<Record<string, FuncDef>> = {
	SUM: {
		minArgs: 1,
		maxArgs: 255,
		refArgs: ALL_ARGS,
		impl: (args, cx) => {
			const ns = numbers(args, cx)
			return isErr(ns) ? ns : ns.reduce((s, n) => s + n, 0)
		}
	},
	PRODUCT: {
		minArgs: 1,
		maxArgs: 255,
		refArgs: ALL_ARGS,
		impl: (args, cx) => {
			const ns = numbers(args, cx)
			if (isErr(ns)) return ns
			return ns.length ? ns.reduce((p, n) => p * n, 1) : 0
		}
	},
	SUMPRODUCT: {
		minArgs: 1,
		maxArgs: 255,
		refArgs: ALL_ARGS,
		impl: (args, cx) => {
			const ms: Matrix[] = args.map((a) => toMatrix(argValue(a, cx).v))
			const rows = ms[0].length
			const cols = ms[0][0]?.length ?? 0
			if (ms.some((m) => m.length !== rows || (m[0]?.length ?? 0) !== cols))
				return ERR['#VALUE!']
			let sum = 0
			for (let r = 0; r < rows; r++) {
				for (let c = 0; c < cols; c++) {
					let p = 1
					for (const m of ms) {
						const x = m[r][c]
						if (isErr(x)) return x
						p *= typeof x === 'number' ? x : 0
					}
					sum += p
				}
			}
			return sum
		}
	},
	ABS: {
		minArgs: 1,
		maxArgs: 1,
		impl: ([v]) => {
			const n = toNumber(v as Value)
			return isErr(n) ? n : Math.abs(n)
		}
	},
	SIN: fj(Math.sin, 'n', 1),
	COS: fj(Math.cos, 'n', 1),
	TAN: fj(Math.tan, 'n', 1),
	ASIN: fj(Math.asin, 'n', 1),
	ACOS: fj(Math.acos, 'n', 1),
	ATAN: fj(Math.atan, 'n', 1),
	// Excel's argument order is (x, y)
	ATAN2: fj((x, y) => (x === 0 && y === 0 ? DIV0 : Math.atan2(y, x)), 'n', 2),
	SINH: fj(Math.sinh, 'n', 1),
	COSH: fj(Math.cosh, 'n', 1),
	TANH: fj(Math.tanh, 'n', 1),
	COT: fj((x) => (x === 0 ? DIV0 : 1 / Math.tan(x)), 'n', 1),
	SEC: fj((x) => 1 / Math.cos(x), 'n', 1),
	CSC: fj((x) => (x === 0 ? DIV0 : 1 / Math.sin(x)), 'n', 1),
	DEGREES: fj((x) => (x * 180) / Math.PI, 'n', 1),
	RADIANS: fj((x) => (x * Math.PI) / 180, 'n', 1),
	FACT: fj((x) => (x < 0 ? NUM : falling(Math.trunc(x), Math.trunc(x))), 'n', 1),
	COMBIN: fj(combin, 'n', 2),
	PERMUT: fj(
		(a, b) => {
			const [n, k] = [Math.trunc(a), Math.trunc(b)]
			return n < 0 || k < 0 || k > n ? NUM : falling(n, k)
		},
		'n',
		2
	),
	GCD: integers((ns) => ns.reduce(gcd2, 0)),
	LCM: integers((ns) => ns.reduce((a, b) => (a && b ? (a / gcd2(a, b)) * b : 0), 1)),
	EVEN: fj((x) => Math.sign(x) * Math.ceil(Math.abs(x) / 2) * 2, 'n', 1),
	ODD: fj(
		(x) => (x < 0 ? -1 : 1) * (Math.ceil((Math.max(Math.abs(x), 1) - 1) / 2) * 2 + 1),
		'n',
		1
	),
	MROUND: fj(
		(x, m) => (x === 0 || m === 0 ? 0 : x * m < 0 ? NUM : Math.round(x / m) * m),
		'n',
		2
	),
	QUOTIENT: fj((a, b) => (b === 0 ? DIV0 : Math.trunc(a / b)), 'n', 2),
	SUMSQ: numAgg((ns) => ns.reduce((s, n) => s + n * n, 0)),
	SUMX2MY2: pairSum((x, y) => x * x - y * y),
	SUMX2PY2: pairSum((x, y) => x * x + y * y),
	SUMXMY2: pairSum((x, y) => (x - y) ** 2),
	ROMAN: fj(roman, 'n', 1, 2),
	ARABIC: fj(arabic, 's', 1),
	BASE: fj(base, 'n', 2, 3),
	DECIMAL: fj(decimal, 'sn', 2),
	PI: { minArgs: 0, maxArgs: 0, impl: () => Math.PI },
	RAND: { minArgs: 0, maxArgs: 0, impl: (_, cx) => cx.ctx.random() },
	RANDBETWEEN: {
		minArgs: 2,
		maxArgs: 2,
		impl: ([a, b], cx) => {
			const lo = toNumber(a as Value)
			if (isErr(lo)) return lo
			const hi = toNumber(b as Value)
			if (isErr(hi)) return hi
			const l = Math.ceil(lo)
			const h = Math.floor(hi)
			if (l > h) return ERR['#NUM!']
			return l + Math.floor(cx.ctx.random() * (h - l + 1))
		}
	}
}

// vim: ts=4
