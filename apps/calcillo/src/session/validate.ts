// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Data validation of typed input: which rule covers a cell, what its list offers, and whether a
// parsed literal is allowed. Paste, fill and replace are not checked, as in Excel.

import { isTextFormat } from 'numfmt'

import { fromTopLeft } from '../crdt/anchor'
import { getSheet } from '../crdt/doc'
import { isErr, isMatrix, type Scalar, toNumber, toText } from '../engine/value'
import { type ParsedLiteral, parseInput } from '../format/input'
import { formatValue } from '../format/numfmt'
import type { ColId, RowId, SheetId } from '../model/ids'
import { idRangeToRank, rangeContains } from '../model/range'
import { isReadableRule, type ValidationRule } from '../model/records'
import { N_ } from '../n'
import type { SheetSession } from './session'

/** Message of a rule without its own text */
export const INVALID_INPUT = N_('This value is not allowed in this cell')
/** Error of a formula that may not grow the sheet */
export const PAST_END = N_('The formula refers past the end of the sheet')

export interface Violation {
	style: 'stop' | 'warning' | 'information'
	message: string
	/** The rule's own text: shown as it is, never translated */
	verbatim?: true
}

/** The first rule covering the cell; `row`/`col` are ids or ranks (no rule reaches the tail) */
export function ruleAt(
	session: SheetSession,
	sheetId: SheetId,
	row: RowId | number,
	col: ColId | number
): ValidationRule | undefined {
	const rules = getSheet(session.yDoc, sheetId)?.validations
	if (!rules?.size) return undefined
	const ax = session.axis(sheetId)
	if (!ax) return undefined
	const r = typeof row === 'number' ? row : ax.rows.rankOf(row)
	const c = typeof col === 'number' ? col : ax.cols.rankOf(col)
	for (const rule of rules.values()) {
		if (!isReadableRule(rule)) continue
		for (const id of rule.ranges) {
			const range = idRangeToRank(id, ax.rows, ax.cols)
			if (range && rangeContains(range, r, c)) return fromTopLeft(rule, sheetId, ax)
		}
	}
	return undefined
}

interface ListEntry {
	text: string
	/** The value typed input may also equal */
	v: Scalar
}

/** null = not a list, or its source cannot be evaluated */
function listEntries(
	session: SheetSession,
	sheetId: SheetId,
	row: RowId | number,
	col: ColId | number,
	rule: ValidationRule
): ListEntry[] | null {
	if (rule.type !== 'list' || rule.f1 === undefined) return null
	const loc = session.locale()
	const literal = /^\s*"((?:[^"]|"")*)"\s*$/.exec(rule.f1)
	if (literal) {
		return (literal[1] ?? '')
			.replace(/""/g, '"')
			.split(',')
			.map((s) => s.trim())
			.filter((text) => text !== '')
			.map((text) => {
				const p = parseInput(text, loc)
				return { text, v: 'formula' in p ? text : p.v }
			})
	}
	const value = session.evalRule(rule.f1, rule, sheetId, row, col)
	if (isErr(value)) return null
	const texts = isMatrix(value) ? session.rangeTexts(value) : undefined
	const out: ListEntry[] = []
	for (const [i, line] of (isMatrix(value) ? value : [[value]]).entries()) {
		for (const [j, v] of line.entries()) {
			if (v === null || v === '' || isErr(v)) continue
			out.push({ text: texts?.[i]?.[j] || formatValue('General', v, loc), v })
		}
	}
	return out
}

/** The distinct items a list rule offers in the cell; null when it is no (working) list */
export function listItems(
	session: SheetSession,
	sheetId: SheetId,
	row: RowId | number,
	col: ColId | number,
	rule: ValidationRule
): string[] | null {
	const entries = listEntries(session, sheetId, row, col, rule)
	return entries && [...new Set(entries.map((e) => e.text))]
}

/**
 * What to commit for a picked item: one that would read as a formula or a quote prefix is text.
 * `numFmt` is the target cell's number format (a Text cell takes the item as it is).
 */
export function itemInput(item: string, numFmt?: string): string {
	return /^[=']/.test(item) && !(numFmt && isTextFormat(numFmt)) ? `'${item}` : item
}

/**
 * Whether the cell's rule rejects a typed literal (`text` and its `parseInput` result); null =
 * allowed. An operand or list that cannot be evaluated allows everything: a broken rule must not
 * lock the cell.
 */
export function checkInput(
	session: SheetSession,
	sheetId: SheetId,
	row: RowId | number,
	col: ColId | number,
	text: string,
	parsed: ParsedLiteral
): Violation | null {
	const rule = ruleAt(session, sheetId, row, col)
	if (!rule || rule.noAlert || rule.type === 'custom') return null
	const trimmed = text.trim()

	const ok = (): boolean => {
		if (!trimmed) return !!rule.allowBlank
		const { v } = parsed
		if (rule.type === 'list') {
			const entries = listEntries(session, sheetId, row, col, rule)
			return !entries || entries.some((e) => e.text === trimmed || e.text === v || e.v === v)
		}
		let n: number
		if (rule.type === 'textLength') n = String(toText(v)).length
		else if (typeof v !== 'number') return false
		else n = v
		if (rule.type === 'whole' && !Number.isInteger(n)) return false

		const operand = (expr: string | undefined): number | null => {
			if (expr === undefined) return null
			const x = toNumber(session.evalRule(expr, rule, sheetId, row, col))
			return isErr(x) ? null : x
		}
		const a = operand(rule.f1)
		if (a === null) return true
		const op = rule.op ?? 'between' // xlsx omits its default operator
		if (op === 'between' || op === 'notBetween') {
			const b = operand(rule.f2)
			if (b === null) return true
			return (n >= a && n <= b) === (op === 'between')
		}
		return { gt: n > a, lt: n < a, ge: n >= a, le: n <= a, eq: n === a, ne: n !== a }[op]
	}

	if (ok()) return null
	const style = rule.error?.style ?? 'stop'
	// a peer may have stored anything
	const own = [rule.error?.title, rule.error?.text]
		.filter((s) => typeof s === 'string' && s !== '')
		.join(': ')
	return own ? { style, message: own, verbatim: true } : { style, message: INVALID_INPUT }
}

// vim: ts=4
