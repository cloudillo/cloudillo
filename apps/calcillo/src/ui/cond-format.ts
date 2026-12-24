// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Conditional formatting form state: rule ⇄ draft, and the draft following row and column changes.
// Pure (no React); the form itself is CondFormatPanel.tsx.

import type { NewCFRule } from '../crdt/mutations'
import { type CodecCtx, formulaFromInput, formulaToDisplay } from '../engine/codec'
import { parseInput } from '../format/input'
import { editNumber, formatValue } from '../format/numfmt'
import { rebaseRefs, sameAxes } from '../grid/ref-pointing'
import { toIdRange } from '../grid/sheet-range'
import { formatRangeA1 } from '../model/a1'
import { decodeCondFormatRule } from '../model/condfmt'
import type { RuleId, SheetId } from '../model/ids'
import { type IdRange, type RankRange, rankIn } from '../model/range'
import type { CfThreshold, CompareOp, CondFormatPatch, CondFormatRule } from '../model/records'
import { N_ } from '../n'
import type { SheetSession } from '../session/session'
import { PAST_END } from '../session/validate'
import { parseRangeText } from './names'

/** Comparisons and their labels (`between` is an i18n key) */
export const OPS: [CompareOp, string][] = [
	['gt', '>'],
	['lt', '<'],
	['ge', '≥'],
	['le', '≤'],
	['eq', '='],
	['ne', '≠'],
	['between', N_('between')]
]

export type Kind = CondFormatRule['kind']
export type TextOp = 'contains' | 'begins' | 'ends'
export type Stop = { at: CfThreshold; color: string }

/** Form state: every kind's fields at once, so switching kind keeps what was typed */
export interface Draft {
	/** What the A1 text (`ranges`, `a`, `b`, `f`) refers to */
	ctx: CodecCtx
	id?: RuleId
	kind: Kind
	ranges: string
	stopIfTrue: boolean
	op: CompareOp
	a: string
	b: string
	textOp: TextOp
	text: string
	f: string
	patch: CondFormatPatch
	stops: Stop[]
	barColor: string
	barMin: CfThreshold
	barMax: CfThreshold
	icons: '3arrows' | '3trafficLights'
	thresholds: [CfThreshold, CfThreshold]
	reverse: boolean
}

// CF colours stay hex: `mixColor` (colour scales) only blends hex
export const SCALE3 = ['#f8696b', '#ffeb84', '#63be7b']

export function blankDraft(ranges: string, ctx: CodecCtx): Draft {
	return {
		ctx,
		kind: 'value',
		ranges,
		stopIfTrue: false,
		op: 'gt',
		a: '0',
		b: '',
		textOp: 'contains',
		text: '',
		f: '',
		patch: { fill: '#ffc7ce', color: '#9c0006' },
		stops: [
			{ at: { type: 'min' }, color: SCALE3[0] as string },
			{ at: { type: 'max' }, color: SCALE3[2] as string }
		],
		barColor: '#638ec6',
		barMin: { type: 'min' },
		barMax: { type: 'max' },
		icons: '3arrows',
		thresholds: [
			{ type: 'percent', value: 33 },
			{ type: 'percent', value: 67 }
		],
		reverse: false
	}
}

export function rangeRank(ctx: CodecCtx, r: IdRange): RankRange | null {
	return rankIn(ctx.axes.get(r.sheet), r)
}

export function rangesText(ctx: CodecCtx, ranges: IdRange[]): string {
	return ranges
		.map((r) => {
			const rr = rangeRank(ctx, r)
			return rr ? formatRangeA1(rr) : '#REF!'
		})
		.join(', ')
}

/** Stored formula → A1 input text (with `=`) */
export const formulaOut = (f: string, ctx: CodecCtx) => `=${formulaToDisplay(f, ctx)}`

/**
 * Value operand in the document `locale`: a number and plain text show bare, anything else as `=formula`. So does a text
 * that would read back as something else: `"5"`, `"=x"`, `" x "`
 */
export function operandOut(f: string, ctx: CodecCtx, locale: string): string {
	if (f.trim() !== '' && Number.isFinite(Number(f))) return editNumber(Number(f), locale)
	const m = /^"((?:[^"]|"")*)"$/.exec(f)
	if (m) {
		const text = (m[1] as string).replace(/""/g, '"')
		const back = operandIn(text, ctx, locale)
		if ('f' in back && back.f === f) return text
	}
	return formulaOut(f, ctx)
}

/** A1 formula text (`=` optional) → stored token text; refs past the sheet end are rejected */
export function formulaIn(text: string, ctx: CodecCtx): { f: string } | { error: string } {
	const s = text.trim().replace(/^=/, '')
	if (!s) return { error: N_('Enter a formula') }
	const r = formulaFromInput(s, ctx)
	if ('error' in r) return r
	// no axis extension here; widen with `extendAxis` if CF refs past the end matter
	if (r.extend.size > 0) return { error: PAST_END }
	return { f: r.f }
}

/**
 * `=…` is a formula, anything else reads as if typed in a cell of a `locale` document: a number,
 * a boolean, a date (kept as `DATE(…)`, so that it stays readable) or a text literal
 */
function operandIn(text: string, ctx: CodecCtx, locale: string): { f: string } | { error: string } {
	const s = text.trim()
	if (s.startsWith('=')) return formulaIn(s, ctx)
	const p = parseInput(s, locale)
	const v = 'v' in p ? p.v : s
	if (typeof v === 'boolean') return { f: v ? 'TRUE' : 'FALSE' }
	if (typeof v === 'string') return { f: `"${v.replace(/"/g, '""')}"` }
	// below 1 it is a time
	if ('t' in p && p.t === 'd' && v >= 1 && Number.isInteger(v)) {
		return { f: `DATE(${formatValue('yyyy-m-d', v, 'en').replaceAll('-', ',')})` }
	}
	return { f: String(v) }
}

/** `stored` may come straight from the document: decoded here, as its colours end up in CSS */
export function draftOf(stored: CondFormatRule, ctx: CodecCtx, locale: string): Draft {
	const rule = decodeCondFormatRule(stored)
	if (!rule) return { ...blankDraft('', ctx), id: stored.id }
	const d: Draft = {
		...blankDraft(rangesText(ctx, rule.ranges), ctx),
		id: rule.id,
		kind: rule.kind,
		stopIfTrue: !!rule.stopIfTrue
	}
	switch (rule.kind) {
		case 'value':
			return {
				...d,
				op: rule.op,
				a: operandOut(rule.a, ctx, locale),
				b: rule.b === undefined ? '' : operandOut(rule.b, ctx, locale),
				patch: rule.patch
			}
		case 'text':
			return { ...d, textOp: rule.op, text: rule.text, patch: rule.patch }
		case 'formula':
			return { ...d, f: formulaOut(rule.f, ctx), patch: rule.patch }
		case 'colorScale':
			return { ...d, stops: rule.stops }
		case 'dataBar':
			return {
				...d,
				barColor: rule.color,
				barMin: rule.min ?? { type: 'min' },
				barMax: rule.max ?? { type: 'max' }
			}
		case 'iconSet':
			return {
				...d,
				icons: rule.icons,
				thresholds: rule.thresholds,
				reverse: !!rule.reverse
			}
	}
}

/** The text of "Applies to" → ranges of `sheetId` (error = English i18n key) */
export function rangesIn(
	text: string,
	session: SheetSession,
	sheetId: SheetId
): { ranges: IdRange[] } | { error: string } {
	const ranges: IdRange[] = []
	for (const part of text.split(',')) {
		if (!part.trim()) continue
		const r = parseRangeText(session, part, sheetId)
		const id = r && r.sheetId === sheetId ? toIdRange(session, r) : null
		if (!id) return { error: N_('Not a valid range on this sheet') }
		ranges.push(id)
	}
	if (ranges.length === 0) return { error: N_('Enter the range the rule applies to') }
	return { ranges }
}

/** Draft → rule (error = English i18n key) */
export function ruleOf(
	d: Draft,
	session: SheetSession,
	sheetId: SheetId,
	ctx: CodecCtx
): { rule: NewCFRule } | { error: string } {
	const to = rangesIn(d.ranges, session, sheetId)
	if ('error' in to) return to
	const base = { ranges: to.ranges, ...(d.stopIfTrue ? { stopIfTrue: true } : {}) }
	switch (d.kind) {
		case 'value': {
			const a = operandIn(d.a, ctx, session.locale())
			if ('error' in a) return a
			if (d.op !== 'between')
				return { rule: { ...base, kind: 'value', op: d.op, a: a.f, patch: d.patch } }
			const b = operandIn(d.b, ctx, session.locale())
			if ('error' in b) return b
			return { rule: { ...base, kind: 'value', op: d.op, a: a.f, b: b.f, patch: d.patch } }
		}
		case 'text':
			return { rule: { ...base, kind: 'text', op: d.textOp, text: d.text, patch: d.patch } }
		case 'formula': {
			const f = formulaIn(d.f, ctx)
			if ('error' in f) return f
			return { rule: { ...base, kind: 'formula', f: f.f, patch: d.patch } }
		}
		case 'colorScale':
			return {
				rule: {
					...base,
					kind: 'colorScale',
					stops: d.stops as [Stop, Stop] | [Stop, Stop, Stop]
				}
			}
		case 'dataBar':
			return {
				rule: { ...base, kind: 'dataBar', color: d.barColor, min: d.barMin, max: d.barMax }
			}
		case 'iconSet':
			return {
				rule: {
					...base,
					kind: 'iconSet',
					icons: d.icons,
					thresholds: d.thresholds,
					...(d.reverse ? { reverse: true } : {})
				}
			}
	}
}

/** Form texts after the axes changed: `bare` always holds references, `operand` only after a `=` */
export function rebaser(before: CodecCtx, now: CodecCtx) {
	// `rebaseRefs` only reads formulas: the `=` is added, then dropped
	const bare = (s: string) => rebaseRefs(`=${s}`, before, now).text.slice(1)
	return { bare, operand: (s: string) => (s.trimStart().startsWith('=') ? bare(s) : s) }
}

/**
 * The draft after rows, columns or sheets changed: its A1 text names the same cells as before.
 * `d` itself when nothing moved. A range with nothing left is `#REF!`, which `ruleOf` rejects.
 */
export function syncDraft(d: Draft, now: CodecCtx): Draft {
	if (sameAxes(d.ctx, now)) return d
	const { bare, operand } = rebaser(d.ctx, now)
	return {
		...d,
		ctx: now,
		ranges: bare(d.ranges),
		a: operand(d.a),
		b: operand(d.b),
		f: bare(d.f)
	}
}

// vim: ts=4
