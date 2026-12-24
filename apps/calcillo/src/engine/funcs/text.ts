// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Text functions that are ours; TRIM PROPER REPLACE FIND REPT are in `formulajs.ts`.

import { parseValue } from 'numfmt'

import { formatValue } from '../../format/numfmt'
import { MAX_NUM_FMT } from '../../model/style'
import type { Arg, CallCtx, FuncDef } from '../eval'
import {
	ERR,
	type ErrValue,
	isErr,
	MAX_TEXT,
	parseNumber,
	toBool,
	toNumber,
	topLeft,
	toText,
	type Value
} from '../value'
import { ALL_ARGS, argValue, fj, roundTo, scalars, validStart, wildcard } from './formulajs'

const txt = (a: Arg | undefined): string | ErrValue => toText((a ?? null) as Value)
const int = (a: Arg | undefined, dflt: number): number | ErrValue => {
	if (a === undefined) return dflt
	const n = toNumber(a as Value)
	return isErr(n) ? n : Math.trunc(n)
}

function joinTexts(items: readonly Arg[], cx: CallCtx, sep: string, skipEmpty: boolean): Value {
	const out: string[] = []
	let length = 0
	for (const x of scalars(items, cx)) {
		const t = toText(x)
		if (isErr(t)) return t
		if (skipEmpty && t === '') continue
		length += t.length + (out.length ? sep.length : 0)
		if (length > MAX_TEXT) return ERR['#VALUE!']
		out.push(t)
	}
	return out.join(sep)
}

/** f(text, n) for LEFT / RIGHT */
function side(f: (s: string, n: number) => string): FuncDef {
	return {
		minArgs: 1,
		maxArgs: 2,
		impl: ([a, b]) => {
			const s = txt(a)
			if (isErr(s)) return s
			const n = int(b, 1)
			if (isErr(n)) return n
			return n < 0 ? ERR['#VALUE!'] : f(s, n)
		}
	}
}

function str1(f: (s: string) => Value): FuncDef {
	return {
		minArgs: 1,
		maxArgs: 1,
		impl: ([a]) => {
			const s = txt(a)
			return isErr(s) ? s : f(s)
		}
	}
}

/** Windows-1252 characters 128-159 (CHAR / CODE); the five unassigned ones map to themselves */
const CP1252 = '€\x81‚ƒ„…†‡ˆ‰Š‹Œ\x8dŽ\x8f\x90‘’“”•–—˜™š›œ\x9džŸ'

function code(s: string): Value {
	if (s === '') return ERR['#VALUE!']
	const n = s.charCodeAt(0)
	const i = CP1252.indexOf(s[0])
	return i >= 0 ? 128 + i : n < 256 ? n : 63 // "?"
}

/** Excel-rounded fixed decimals; negative `decimals` round to the left of the point */
function fixed(n: number, decimals: number, grouped: boolean): string | ErrValue {
	const d = Math.trunc(decimals)
	if (d > 100) return ERR['#VALUE!']
	const [int, frac] = roundTo(Math.round)(n, d).toFixed(Math.max(d, 0)).split('.')
	const lead = grouped ? int.replace(/\B(?=(\d{3})+$)/g, ',') : int
	return frac ? `${lead}.${frac}` : lead
}

function numberValue(text: string, dec = '.', group = ','): Value {
	if (dec === '' || group === '') return ERR['#VALUE!']
	let s = text.replace(/\s/g, '')
	if (s === '') return 0
	let scale = 1
	for (; s.endsWith('%'); s = s.slice(0, -1)) scale *= 100
	const [int, ...rest] = s.split(dec[0])
	const parts = [int.split(group[0]).join(''), ...rest]
	if (parts.some((p) => p.includes('.'))) return ERR['#VALUE!']
	const n = parts.join('.')
	// a second decimal separator, or a group separator after the first, leaves a non-number
	return /^[+-]?(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(n) ? Number(n) / scale : ERR['#VALUE!']
}

export const TEXT_FUNCS: Readonly<Record<string, FuncDef>> = {
	CONCAT: {
		minArgs: 1,
		maxArgs: 255,
		refArgs: ALL_ARGS,
		impl: (args, cx) => joinTexts(args, cx, '', false)
	},
	CONCATENATE: {
		minArgs: 1,
		maxArgs: 255,
		impl: (args) => {
			let out = ''
			for (const a of args) {
				const t = txt(a)
				if (isErr(t)) return t
				if (out.length + t.length > MAX_TEXT) return ERR['#VALUE!']
				out += t
			}
			return out
		}
	},
	TEXTJOIN: {
		minArgs: 3,
		maxArgs: 255,
		refArgs: ALL_ARGS,
		impl: (args, cx) => {
			const [d, ig] = args.slice(0, 2).map((a) => topLeft(argValue(a, cx).v))
			const sep = toText(d)
			if (isErr(sep)) return sep
			const skip = toBool(ig)
			if (isErr(skip)) return skip
			return joinTexts(args.slice(2), cx, sep, skip)
		}
	},
	LEFT: side((s, n) => s.slice(0, n)),
	RIGHT: side((s, n) => (n === 0 ? '' : s.slice(-n))),
	MID: {
		minArgs: 3,
		maxArgs: 3,
		impl: ([a, b, c]) => {
			const s = txt(a)
			if (isErr(s)) return s
			const start = int(b, 1)
			if (isErr(start)) return start
			const n = int(c, 0)
			if (isErr(n)) return n
			return start < 1 || n < 0 ? ERR['#VALUE!'] : s.slice(start - 1, start - 1 + n)
		}
	},
	CHAR: fj(
		(x) => {
			const n = Math.trunc(x)
			if (n < 1 || n > 255) return ERR['#VALUE!']
			return n >= 128 && n < 160 ? CP1252[n - 128] : String.fromCharCode(n)
		},
		'n',
		1
	),
	CODE: str1(code),
	UNICHAR: fj(
		(x) => {
			const n = Math.trunc(x)
			if (n < 1 || n > 0x10ffff) return ERR['#VALUE!']
			return n >= 0xd800 && n < 0xe000 ? ERR['#N/A'] : String.fromCodePoint(n)
		},
		'n',
		1
	),
	UNICODE: str1((s) => s.codePointAt(0) ?? ERR['#VALUE!']),
	CLEAN: str1((s) => [...s].filter((ch) => ch >= ' ').join('')),
	T: {
		minArgs: 1,
		maxArgs: 1,
		impl: ([a]) => {
			const v = topLeft(a as Value)
			return typeof v === 'string' || isErr(v) ? v : ''
		}
	},
	FIXED: fj((n, d = 2, plain = 0) => fixed(n, d, plain === 0), 'n', 1, 3),
	DOLLAR: fj(
		(n, d = 2) => {
			const s = fixed(Math.abs(n), d, true)
			if (isErr(s)) return s
			return n < 0 && /[1-9]/.test(s) ? `($${s})` : `$${s}`
		},
		'n',
		1,
		2
	),
	NUMBERVALUE: fj(numberValue, 's', 1, 3),
	LEN: str1((s) => s.length),
	UPPER: str1((s) => s.toUpperCase()),
	LOWER: str1((s) => s.toLowerCase()),
	EXACT: {
		minArgs: 2,
		maxArgs: 2,
		impl: ([a, b]) => {
			const x = txt(a)
			if (isErr(x)) return x
			const y = txt(b)
			return isErr(y) ? y : x === y
		}
	},
	// own: formulajs 4.6.1 never matches an instance at index 0 (SUBSTITUTE("aaa","a","b",2) → "aab")
	SUBSTITUTE: {
		minArgs: 3,
		maxArgs: 4,
		impl: ([a, b, c, d]) => {
			const s = txt(a)
			if (isErr(s)) return s
			const old = txt(b)
			if (isErr(old)) return old
			const rep = txt(c)
			if (isErr(rep)) return rep
			if (d === undefined) {
				if (old === '') return s
				const parts = s.split(old)
				const length = s.length + (parts.length - 1) * (rep.length - old.length)
				return length > MAX_TEXT ? ERR['#VALUE!'] : parts.join(rep)
			}
			const n = int(d, 0)
			if (isErr(n)) return n
			if (n < 1) return ERR['#VALUE!']
			if (old === '') return s
			let i = -old.length
			for (let k = 0; k < n; k++) {
				i = s.indexOf(old, i + old.length)
				if (i < 0) return s
			}
			return s.slice(0, i) + rep + s.slice(i + old.length)
		}
	},
	SEARCH: {
		minArgs: 2,
		maxArgs: 3,
		impl: ([a, b, c], cx) => {
			const find = txt(a)
			if (isErr(find)) return find
			const within = txt(b)
			if (isErr(within)) return within
			const start = int(c, 1)
			if (isErr(start)) return start
			if (!validStart(start, within)) return ERR['#VALUE!']
			if (find === '') return start
			const i = wildcard(find, cx.ctx).search(within.slice(start - 1))
			return i < 0 ? ERR['#VALUE!'] : i + start
		}
	},
	TEXT: {
		minArgs: 2,
		maxArgs: 2,
		impl: ([a, b]) => {
			let v = topLeft(a as Value)
			if (isErr(v)) return v
			const pattern = txt(b)
			if (isErr(pattern)) return pattern
			// `numfmt` takes ever longer for a longer one
			if (pattern.length > MAX_NUM_FMT) return ERR['#VALUE!']
			if (typeof v === 'string') v = parseNumber(v) ?? v
			// `numfmt` would read an empty pattern as General
			if (pattern === '' && (v === null || typeof v === 'number')) return ''
			try {
				// canonical syntax: TEXT patterns are read in the `en` locale
				return formatValue(pattern, v, 'en')
			} catch {
				return ERR['#VALUE!']
			}
		}
	},
	VALUE: {
		minArgs: 1,
		maxArgs: 1,
		impl: ([a]) => {
			const v = topLeft(a as Value)
			if (isErr(v) || typeof v === 'number') return v
			if (v === null) return 0
			if (typeof v === 'boolean') return ERR['#VALUE!']
			const n = parseNumber(v) ?? parseValue(v, { locale: 'en' })?.value
			return typeof n === 'number' ? n : ERR['#VALUE!']
		}
	}
}

// vim: ts=4
