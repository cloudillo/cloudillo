// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The pure halves of the editor hints (React-free, so tests reach them): function autocomplete
// and argument-hint scanning for `FormulaHints.tsx`, and the selection aggregate for
// `StatusSum.tsx`. The formula scan is position-aware, like `grid/ref-pointing.ts`: the
// engine's lexer carries no offsets and throws on half-typed input.

import { CONTROL_FUNCS } from '../engine/eval'
import { FUNCS } from '../engine/funcs/index'
import { OPERAND_BEFORE, outsideString } from '../grid/ref-pointing'
import type { SheetId } from '../model/ids'
import { normalizeRange, type RankRange } from '../model/range'
import type { SheetSession } from '../session/session'

const MAX_SUGGESTIONS = 8
/** Optional arguments written out before the signature ends in "…" */
const MAX_OPTIONAL_SHOWN = 2

const NAMES = [...new Set([...Object.keys(FUNCS), ...Object.keys(CONTROL_FUNCS)])].sort()

function defOf(name: string) {
	return Object.hasOwn(CONTROL_FUNCS, name)
		? CONTROL_FUNCS[name]
		: Object.hasOwn(FUNCS, name)
			? FUNCS[name]
			: undefined
}

// The start of a whole-column range: `A:` is followed by a column, never by a function
const COLUMN_BEFORE = /(?:^|[^\p{L}\p{N}_.])\$?[A-Za-z]{1,3}\s*$/u

/** The identifier the caret ends, when it stands where a function name may: `=SU|` → `SU` */
export function nameToken(text: string, caret: number): { start: number; prefix: string } | null {
	if (!text.startsWith('=') || !outsideString(text, caret)) return null
	let start = caret
	while (start > 1 && /[A-Za-z0-9_.]/.test(text[start - 1] ?? '')) start--
	const prefix = text.slice(start, caret)
	if (!/^[A-Za-z_]/.test(prefix)) return null
	// an identifier char right after the caret: the caret is inside a word, not at its end
	if (/[A-Za-z0-9_.(]/.test(text[caret] ?? '')) return null
	let i = start - 1
	while (i > 0 && /\s/.test(text[i] ?? '')) i--
	if (text[i] === ':' && COLUMN_BEFORE.test(text.slice(0, i))) return null
	return OPERAND_BEFORE.includes(text[i] ?? '') ? { start, prefix } : null
}

/** Function names starting with `prefix` (case ignored); an exact, complete match offers none */
export function suggest(prefix: string): string[] {
	const p = prefix.toUpperCase()
	const out = NAMES.filter((n) => n.startsWith(p)).slice(0, MAX_SUGGESTIONS)
	return out.length === 1 && out[0] === p ? [] : out
}

/** The innermost unclosed `NAME(` before the caret and the argument index the caret is in */
export function callAt(text: string, caret: number): { name: string; arg: number } | null {
	if (!text.startsWith('=') || !outsideString(text, caret)) return null
	let depth = 0
	let arg = 0
	let quoted = false
	for (let i = caret - 1; i > 0; i--) {
		const ch = text[i]
		if (ch === '"') quoted = !quoted
		if (quoted) continue
		if (ch === ')' || ch === '}') depth++
		else if (ch === '{') depth--
		else if (ch === '(') {
			if (depth > 0) {
				depth--
				continue
			}
			const m = /[A-Za-z_][A-Za-z0-9_.]*$/.exec(text.slice(0, i))
			const name = m?.[0].toUpperCase()
			return name && defOf(name) ? { name, arg } : null
		} else if ((ch === ',' || ch === ';') && depth === 0) arg++
	}
	return null
}

/** `SUM(value1, [value2], …)` split into parts so the current argument can be emphasised */
export function signatureParts(name: string, label: string): string[] {
	const def = defOf(name)
	if (!def) return []
	const parts: string[] = []
	for (let i = 0; i < def.minArgs; i++) parts.push(`${label}${i + 1}`)
	const optional = Math.min(def.maxArgs - def.minArgs, MAX_OPTIONAL_SHOWN)
	for (let i = 0; i < optional; i++) parts.push(`[${label}${def.minArgs + i + 1}]`)
	if (def.maxArgs - def.minArgs > MAX_OPTIONAL_SHOWN) parts.push('…')
	return parts
}

/** Larger ranges show "—" instead of being scanned on every render */
export const STATS_CELL_CAP = 100_000

export interface RangeStats {
	sum: number
	count: number
}

/** Numbers in `range` (virtual-tail ranks clamped off); null when the range exceeds the cap */
export function rangeStats(
	session: Pick<SheetSession, 'axis' | 'value'>,
	sheetId: SheetId,
	range: RankRange
): RangeStats | null {
	const axis = session.axis(sheetId)
	if (!axis) return { sum: 0, count: 0 }
	const g = normalizeRange(range)
	const r1 = Math.min(g.r1, axis.rows.length - 1)
	const c1 = Math.min(g.c1, axis.cols.length - 1)
	if (r1 < g.r0 || c1 < g.c0) return { sum: 0, count: 0 }
	if ((r1 - g.r0 + 1) * (c1 - g.c0 + 1) > STATS_CELL_CAP) return null
	let sum = 0
	let count = 0
	for (let r = g.r0; r <= r1; r++) {
		const row = axis.rows.idAt(r)
		if (!row) continue
		for (let c = g.c0; c <= c1; c++) {
			const col = axis.cols.idAt(c)
			const v = col && session.value(sheetId, row, col)
			if (typeof v === 'number') {
				sum += v
				count++
			}
		}
	}
	return { sum, count }
}

// vim: ts=4
