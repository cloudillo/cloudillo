// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Computed values: never stored in the document, only held by the engine.

import { type CellInput, plainText } from '../model/cell'
import { ERR_CODES, type ErrCode } from './ast'

export interface ErrValue {
	readonly err: ErrCode
}
/** `null` is a blank cell (distinct from the empty string `""`) */
export type Scalar = number | string | boolean | null | ErrValue
/** Row-major; may be empty (a range over an empty axis) */
export type Matrix = Scalar[][]
export type Value = Scalar | Matrix

/** One frozen instance per code, so callers can return them without allocating */
export const ERR = Object.fromEntries(
	ERR_CODES.map((code) => [code, Object.freeze({ err: code })])
) as Readonly<Record<ErrCode, ErrValue>>

export function isErrCode(s: string): s is ErrCode {
	return (ERR_CODES as readonly string[]).includes(s)
}

export function isErr(v: unknown): v is ErrValue {
	return typeof v === 'object' && v !== null && !Array.isArray(v) && 'err' in v
}

export function isMatrix(v: Value): v is Matrix {
	return Array.isArray(v)
}

/** A matrix's top-left value (blank when empty); scalars as is */
export function topLeft(v: Value): Scalar {
	return isMatrix(v) ? (v[0]?.[0] ?? null) : v
}

export function flatten(v: Value): Scalar[] {
	return isMatrix(v) ? v.flat() : [v]
}

/** Excel's longest cell text */
export const MAX_TEXT = 32767

const NUM_RE = /^[+-]?(\d+(?:\.\d*)?|\.\d+)(e[+-]?\d+)?%?$/i

/** Canonical (non-localized) number text, incl. a trailing `%`; undefined when not a finite number */
export function parseNumber(s: string): number | undefined {
	const t = s.trim()
	if (!NUM_RE.test(t)) return undefined
	const n = t.endsWith('%') ? Number(t.slice(0, -1)) / 100 : Number(t)
	return Number.isFinite(n) ? n : undefined
}

/** Blank → 0, booleans → 1/0, numeric text → number, other text (incl. `""`) → #VALUE! */
export function toNumber(v: Value): number | ErrValue {
	const s = topLeft(v)
	if (typeof s === 'number') return s
	if (typeof s === 'boolean') return s ? 1 : 0
	if (s === null) return 0
	if (typeof s === 'string') return parseNumber(s) ?? ERR['#VALUE!']
	return s
}

/** General-format number text: up to 15 significant digits */
export function numberToText(n: number): string {
	if (Number.isInteger(n) && Math.abs(n) < 1e21) return String(n)
	return String(Number(n.toPrecision(15))).replace('e', 'E')
}

/** Blank → `""`, booleans → `TRUE`/`FALSE` */
export function toText(v: Value): string | ErrValue {
	const s = topLeft(v)
	if (typeof s === 'string') return s
	if (typeof s === 'number') return numberToText(s)
	if (typeof s === 'boolean') return s ? 'TRUE' : 'FALSE'
	if (s === null) return ''
	return s
}

/** Blank → FALSE, numbers → ≠ 0, text only `TRUE`/`FALSE` (case-insensitive), else #VALUE! */
export function toBool(v: Value): boolean | ErrValue {
	const s = topLeft(v)
	if (typeof s === 'boolean') return s
	if (typeof s === 'number') return s !== 0
	if (s === null) return false
	if (typeof s === 'string') {
		const u = s.toUpperCase()
		return u === 'TRUE' ? true : u === 'FALSE' ? false : ERR['#VALUE!']
	}
	return s
}

const typeRank = (x: number | string | boolean): number =>
	typeof x === 'number' ? 0 : typeof x === 'string' ? 1 : 2
const blankLike = (x: number | string | boolean): number | string | boolean =>
	typeof x === 'number' ? 0 : typeof x === 'string' ? '' : false

/** Text in the case that `compareFolded` compares; anything else as is */
export const fold = (x: Scalar): Scalar => (typeof x === 'string' ? x.toLowerCase() : x)

/**
 * Spreadsheet ordering: numbers < text < booleans, text case-insensitive, blank takes the other
 * side's type. Returns <0, 0 or >0; an operand error propagates (left first).
 */
export function compare(a: Scalar, b: Scalar): number | ErrValue {
	return compareFolded(fold(a), fold(b))
}

/** `compare` of operands already `fold`ed, for a loop with one side fixed: it may be a long text */
export function compareFolded(a: Scalar, b: Scalar): number | ErrValue {
	if (isErr(a)) return a
	if (isErr(b)) return b
	if (a === null && b === null) return 0
	const x = a === null ? blankLike(b as number | string | boolean) : a
	const y = b === null ? blankLike(x) : b
	const rx = typeRank(x)
	const ry = typeRank(y)
	if (rx !== ry) return rx - ry
	if (typeof x === 'string' && typeof y === 'string') return x < y ? -1 : x > y ? 1 : 0
	const nx = Number(x)
	const ny = Number(y)
	const d = nx - ny
	// Excel compares at 15 significant digits: 0.1+0.2=0.3 is TRUE
	return Math.abs(d) <= Math.max(Math.abs(nx), Math.abs(ny)) * 1e-15 ? 0 : d
}

export function sameScalar(a: Scalar | undefined, b: Scalar | undefined): boolean {
	if (isErr(a) && isErr(b)) return a.err === b.err
	return a === b
}

/** Linear interpolation at the fractional index `at` of `sorted`, which must be in range */
export function interpolate(sorted: readonly number[], at: number): number {
	const i = Math.floor(at)
	return i === at ? sorted[i] : sorted[i] + (at - i) * (sorted[i + 1] - sorted[i])
}

/** The value a stored literal reads as (formulas are the engine's business) */
export function inputValue(input: CellInput | undefined): Scalar {
	if (!input || 'f' in input) return null
	if ('rt' in input) return plainText(input)
	if (input.t === 'e' && typeof input.v === 'string' && isErrCode(input.v)) return ERR[input.v]
	// only a peer can have stored one
	if (typeof input.v === 'number' && !Number.isFinite(input.v)) return ERR['#NUM!']
	return input.v
}

// --- Dates: 1900 system, including Excel's phantom 1900-02-29 (serial 60) ---

const EPOCH = Date.UTC(1899, 11, 31) // serial 0
const DAY_MS = 86_400_000

/** Serial of a calendar date (month 1-based; out-of-range months/days roll over like DATE) */
export function dateToSerial(year: number, month: number, day: number): number {
	const days = Math.round((Date.UTC(year, month - 1, day) - EPOCH) / DAY_MS)
	return days >= 60 ? days + 1 : days
}

/** Calendar date of a serial's integer part (60 → 1900-02-29) */
export function serialToDate(serial: number): { year: number; month: number; day: number } {
	const s = Math.floor(serial)
	if (s === 60) return { year: 1900, month: 2, day: 29 }
	const d = new Date(EPOCH + (s > 60 ? s - 1 : s) * DAY_MS)
	return { year: d.getUTCFullYear(), month: d.getUTCMonth() + 1, day: d.getUTCDate() }
}

/** Time of day of a serial's fractional part, rounded to the second */
export function serialToTime(serial: number): { hour: number; minute: number; second: number } {
	const secs = Math.round((serial - Math.floor(serial)) * 86_400) % 86_400
	return { hour: Math.floor(secs / 3600), minute: Math.floor(secs / 60) % 60, second: secs % 60 }
}

/** Serial of an epoch-ms instant in the local time zone (what NOW() shows) */
export function msToSerial(ms: number): number {
	const t = new Date(ms)
	const secs =
		t.getHours() * 3600 + t.getMinutes() * 60 + t.getSeconds() + t.getMilliseconds() / 1000
	return dateToSerial(t.getFullYear(), t.getMonth() + 1, t.getDate()) + secs / 86_400
}

// vim: ts=4
