// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Typed cell input → what a cell stores. No Yjs, React or DOM here.

import { getFormatFromId, isDateFormat, isPercentFormat, isTextFormat, parseValue } from 'numfmt'

import type { CellType } from '../model/cell'

/** A parsed literal plus the number format its typing implies (`12%` → `0%`), if any */
export interface ParsedLiteral {
	v: string | number | boolean
	t?: CellType
	numFmt?: string
}

/**
 * Parse what the user typed, in the document locale. `=…` returns the formula text unchanged
 * for `formulaFromInput`; a leading `'` forces text; otherwise numbers, percents, currencies,
 * dates, times and booleans go through `numfmt.parseValue`, and anything else stays a string.
 * `numFmt` is the target cell's number format: a Text (`@`) cell keeps everything as typed, and a
 * plain number in a percent cell is a percentage (15 → 0.15).
 */
export function parseInput(
	text: string,
	locale: string,
	numFmt?: string
): ParsedLiteral | { formula: string } {
	if (numFmt && isTextFormat(numFmt)) return { v: text }
	if (text.startsWith('=') && text.length > 1) return { formula: text }
	if (text.startsWith("'")) return { v: text.slice(1) }
	const p = text.trim() ? parseValue(text, { locale }) : undefined
	if (!p) return { v: text }
	if (typeof p.value === 'boolean') return { v: p.value, t: 'b' }
	if (p.formatId == null) {
		const percent = numFmt && typeof p.value === 'number' && isPercentFormat(numFmt)
		return { v: percent ? (p.value as number) / 100 : p.value }
	}
	const implied = getFormatFromId(p.formatId, locale)
	if (isDateFormat(implied)) return { v: p.value, t: 'd', numFmt: implied }
	return { v: p.value, numFmt: implied }
}

/** Edit text of a string literal: with a leading `'` when `parseInput` would read it otherwise */
export function quoteText(v: string, locale: string, numFmt?: string): string {
	const p = parseInput(v, locale, numFmt)
	return 'v' in p && p.v === v ? v : `'${v}`
}

// vim: ts=4
