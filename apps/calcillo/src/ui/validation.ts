// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Data validation form state: rule ⇄ draft, and the draft following row and column changes.
// Pure (no React); the form itself is ValidationPanel.tsx.

import type { CodecCtx } from '../engine/codec'
import { parse } from '../engine/parser'
import { parseInput } from '../format/input'
import { editDate } from '../format/numfmt'
import { sameAxes } from '../grid/ref-pointing'
import type { RuleId, SheetId } from '../model/ids'
import type { ValidationRule } from '../model/records'
import { N_ } from '../n'
import type { SheetSession } from '../session/session'
import {
	OPS as CF_OPS,
	formulaIn,
	formulaOut,
	operandOut,
	rangesIn,
	rangesText,
	rebaser
} from './cond-format'

export type ValidationType = ValidationRule['type']
export type ValidationOp = NonNullable<ValidationRule['op']>
export type AlertStyle = NonNullable<ValidationRule['error']>['style']

/** Labels are i18n keys */
export const TYPES: [ValidationType, string][] = [
	['list', N_('List')],
	['whole', N_('Whole number')],
	['decimal', N_('Number')],
	['date', N_('Date')],
	['time', N_('Time')],
	['textLength', N_('Text length')],
	['custom', N_('Custom formula')]
]
export const OPS: [ValidationOp, string][] = [...CF_OPS, ['notBetween', N_('not between')]]
export const ALERTS: [AlertStyle, string][] = [
	['stop', N_('Stop')],
	['warning', N_('Warning')],
	['information', N_('Information')]
]

/** Form state: every type's fields at once, so switching type keeps what was typed */
export interface ValidationDraft {
	/** What the A1 texts refer to */
	ctx: CodecCtx
	id?: RuleId
	/** The rule being edited, for what the form does not show */
	rule?: ValidationRule
	ranges: string
	type: ValidationType
	op: ValidationOp
	a: string
	b: string
	listMode: 'items' | 'range'
	/** One item per line */
	items: string
	source: string
	f: string
	allowBlank: boolean
	showDropdown: boolean
	alert: boolean
	errorStyle: AlertStyle
	errorTitle: string
	errorText: string
}

/** The types that compare with one or two operands */
export const hasOperands = (type: ValidationType) => type !== 'list' && type !== 'custom'
export const hasUpper = (op: ValidationOp) => op === 'between' || op === 'notBetween'

export function blankDraft(ranges: string, ctx: CodecCtx): ValidationDraft {
	return {
		ctx,
		ranges,
		type: 'list',
		op: 'between',
		a: '',
		b: '',
		listMode: 'items',
		items: '',
		source: '',
		f: '',
		allowBlank: true,
		showDropdown: true,
		alert: true,
		errorStyle: 'stop',
		errorTitle: '',
		errorText: ''
	}
}

/** Items of a list written as `"a,b"` or `{"a,b","c"}`; null for any other source */
function literalItems(f: string): string[] | null {
	const p = parse(f)
	if (!('ast' in p)) return null
	const { ast } = p
	let items: string[]
	if (ast.kind === 'lit' && typeof ast.value === 'string') items = ast.value.split(',')
	else if (ast.kind === 'array') {
		items = []
		for (const n of ast.rows.flat()) {
			if (n.kind !== 'lit' || typeof n.value !== 'string') return null
			items.push(n.value)
		}
	} else return null
	// the form has one item per line
	return items.some((s) => /[\r\n]/.test(s)) ? null : cleanItems(items)
}

const cleanItems = (items: string[]) => items.map((s) => s.trim()).filter((s) => s !== '')

const quoted = (s: string) => `"${s.replace(/"/g, '""')}"`

/** An array constant keeps the commas inside items, which a quoted list would split */
const itemsOut = (items: string[]) =>
	items.some((s) => s.includes(','))
		? `{${items.map(quoted).join(',')}}`
		: quoted(items.join(','))

const isDateType = (type: ValidationType) => type === 'date' || type === 'time'

/** Stored operand → input text; the serials of dates and times show as such */
function limitOut(
	f: string | undefined,
	type: ValidationType,
	ctx: CodecCtx,
	locale: string
): string {
	if (f === undefined) return ''
	const v = Number(f)
	if (isDateType(type) && f.trim() !== '' && Number.isFinite(v)) {
		const text = editDate(v, locale)
		const p = parseInput(text, locale)
		// text without the fraction of a second would change the limit
		if ('v' in p && p.v === v) return text
	}
	return operandOut(f, ctx, locale)
}

/** Input text → stored operand. Not plain text: a rule with it would allow everything */
function limitIn(
	text: string,
	type: ValidationType,
	ctx: CodecCtx,
	locale: string
): { f: string } | { error: string } {
	const s = text.trim()
	if (s.startsWith('=')) return formulaIn(s, ctx)
	const p = parseInput(s, locale)
	if (!('v' in p) || typeof p.v !== 'number' || (p.t === 'd' && !isDateType(type))) {
		return {
			error: isDateType(type)
				? N_('Enter a date, a time or a =formula')
				: N_('Enter a number or a =formula')
		}
	}
	return { f: String(p.v) }
}

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** Rule → draft; null when a peer stored a type or operator this version does not know */
export function draftOf(
	rule: ValidationRule,
	ctx: CodecCtx,
	locale: string
): ValidationDraft | null {
	const op = rule.op ?? 'between' // xlsx omits its default operator
	if (!TYPES.some(([k]) => k === rule.type) || !OPS.some(([k]) => k === op)) return null
	const d: ValidationDraft = {
		...blankDraft(rangesText(ctx, rule.ranges), ctx),
		rule,
		type: rule.type,
		op,
		allowBlank: !!rule.allowBlank,
		showDropdown: !rule.hideDropdown,
		alert: !rule.noAlert,
		errorStyle: ALERTS.find(([k]) => k === rule.error?.style)?.[0] ?? 'stop',
		errorTitle: str(rule.error?.title),
		errorText: str(rule.error?.text)
	}
	if (rule.type === 'list') {
		if (rule.f1 === undefined) return d
		const items = literalItems(rule.f1)
		return items
			? { ...d, items: items.join('\n') }
			: { ...d, listMode: 'range', source: formulaOut(rule.f1, ctx) }
	}
	if (rule.type === 'custom') {
		return rule.f1 === undefined ? d : { ...d, f: formulaOut(rule.f1, ctx) }
	}
	return {
		...d,
		a: limitOut(rule.f1, rule.type, ctx, locale),
		b: limitOut(rule.f2, rule.type, ctx, locale)
	}
}

/** Draft → rule (error = English i18n key) */
export function ruleOf(
	d: ValidationDraft,
	session: SheetSession,
	sheetId: SheetId,
	ctx: CodecCtx
): { rule: ValidationRule } | { error: string } {
	const to = rangesIn(d.ranges, session, sheetId)
	if ('error' in to) return to
	const rule: ValidationRule = { ranges: to.ranges, type: d.type }
	if (d.type === 'list') {
		if (d.listMode === 'items') {
			const items = cleanItems(d.items.split('\n'))
			if (!items.length) return { error: N_('Enter at least one item') }
			rule.f1 = itemsOut(items)
		} else {
			const f = formulaIn(d.source, ctx)
			if ('error' in f) return f
			rule.f1 = f.f
		}
		if (!d.showDropdown) rule.hideDropdown = true
	} else if (d.type === 'custom') {
		const f = formulaIn(d.f, ctx)
		if ('error' in f) return f
		rule.f1 = f.f
	} else {
		rule.op = d.op
		const a = limitIn(d.a, d.type, ctx, session.locale())
		if ('error' in a) return a
		rule.f1 = a.f
		if (hasUpper(d.op)) {
			const b = limitIn(d.b, d.type, ctx, session.locale())
			if ('error' in b) return b
			rule.f2 = b.f
		}
	}
	if (d.allowBlank) rule.allowBlank = true
	if (d.rule?.prompt) rule.prompt = d.rule.prompt
	if (!d.alert) rule.noAlert = true
	const title = d.errorTitle.trim()
	const text = d.errorText.trim()
	// kept without an alert too, for when it is turned on again
	if (d.errorStyle !== 'stop' || title || text) {
		rule.error = { style: d.errorStyle, ...(title && { title }), ...(text && { text }) }
	}
	return { rule }
}

/** The draft after rows, columns or sheets changed, as `syncDraft` of conditional formatting */
export function syncDraft(d: ValidationDraft, now: CodecCtx): ValidationDraft {
	if (sameAxes(d.ctx, now)) return d
	const { bare, operand } = rebaser(d.ctx, now)
	return {
		...d,
		ctx: now,
		ranges: bare(d.ranges),
		a: operand(d.a),
		b: operand(d.b),
		source: bare(d.source),
		f: bare(d.f)
	}
}

// vim: ts=4
