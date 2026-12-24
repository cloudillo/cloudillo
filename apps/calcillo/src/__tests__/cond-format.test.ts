// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { readCodecCtx } from '../crdt/doc'
import { addSheet, deleteRows, insertRows, type NewCFRule } from '../crdt/mutations'
import type { ColId, RowId, RuleId } from '../model/ids'
import type { CondFormatRule } from '../model/records'
import { blankDraft, type Draft, draftOf, ruleOf, syncDraft } from '../ui/cond-format'
import { openSheet } from './helpers'

function setup(locale = 'en') {
	const { yDoc, s, sheet } = openSheet({ locale })
	const axes = s.axis(sheet)
	if (!axes) throw new Error('no axis')
	const row = (r: number) => axes.rows.idAt(r) as RowId
	const col = (c: number) => axes.cols.idAt(c) as ColId
	/** Column A, rows r0..r1 */
	const colA = (r0: number, r1: number) => [
		{ sheet, r0: row(r0), c0: col(0), r1: row(r1), c1: col(0) }
	]
	const ctx = () => readCodecCtx(yDoc, sheet)
	const out = (rule: NewCFRule) =>
		draftOf({ ...rule, id: 'r' as RuleId } as CondFormatRule, ctx(), s.locale())
	/** What Save does */
	const save = (d: Draft) => {
		const now = ctx()
		return ruleOf(syncDraft(d, now), s, sheet, now)
	}
	const draft = (p: Partial<Draft>): Draft => ({ ...blankDraft('A5:A10', ctx()), ...p })
	/** Stored text of an operand typed now */
	const stored = (a: string) => {
		const r = save(draft({ a }))
		if ('error' in r || r.rule.kind !== 'value') throw new Error('not saved')
		return r.rule.a
	}
	return { yDoc, sheet, colA, out, save, draft, stored }
}

describe('rule ⇄ draft', () => {
	it('gives back every kind of rule', () => {
		const { colA, out, save, stored } = setup()
		const ranges = [...colA(0, 2), ...colA(5, 9)]
		const patch = { fill: '#ff0000', bold: true }
		const f = stored('=B5>$C$1')
		const rules: NewCFRule[] = [
			{ kind: 'value', op: 'gt', a: '5', ranges, patch, stopIfTrue: true },
			{ kind: 'value', op: 'between', a: '1', b: f, ranges, patch },
			{ kind: 'text', op: 'begins', text: ' =x', ranges, patch },
			{ kind: 'formula', f, ranges, patch },
			{
				kind: 'colorScale',
				ranges,
				stops: [
					{ at: { type: 'min' }, color: '#000000' },
					{ at: { type: 'percentile', value: 50 }, color: '#888888' },
					{ at: { type: 'max' }, color: '#ffffff' }
				]
			},
			{
				kind: 'dataBar',
				color: '#638ec6',
				min: { type: 'num', value: 3 },
				max: { type: 'max' },
				ranges
			},
			{
				kind: 'iconSet',
				icons: '3trafficLights',
				thresholds: [
					{ type: 'percent', value: 20 },
					{ type: 'num', value: 9 }
				],
				reverse: true,
				ranges
			}
		]
		for (const rule of rules) expect(save(out(rule))).toEqual({ rule })
	})

	it('gives back every operand', () => {
		const { colA, out, save, stored } = setup()
		const operands = [
			['5', '5'],
			['-1.5', '-1.5'],
			['"abc"', 'abc'],
			['"say ""hi"""', 'say "hi"'],
			['""', ''],
			['"5"', '="5"'],
			['"=x"', '="=x"'],
			['" x "', '=" x "'],
			[stored('=B5+1'), '=B5+1']
		] as const
		for (const [a, shown] of operands) {
			const rule: NewCFRule = {
				kind: 'value',
				op: 'eq',
				a,
				ranges: colA(0, 0),
				patch: { bold: true }
			}
			const d = out(rule)
			expect(d.a).toBe(shown)
			expect(save(d)).toEqual({ rule })
		}
	})

	it.each([
		['hu', '1,5', '1.5', '1,5'],
		['en', '1.5', '1.5', '1.5'],
		['en', '12/31/2024', 'DATE(2024,12,31)', '=DATE(2024,12,31)'],
		['hu', '2024.12.31', 'DATE(2024,12,31)', '=DATE(2024,12,31)'],
		['en', '12:00', '0.5', '0.5'],
		['en', 'true', 'TRUE', '=TRUE'],
		['en', '1,5x', '"1,5x"', '1,5x']
	])('reads an operand in the document locale: %s %s', (locale, typed, a, shown) => {
		const { colA, out, stored } = setup(locale)
		expect(stored(typed)).toBe(a)
		const patch = { bold: true }
		expect(out({ kind: 'value', op: 'eq', a, ranges: colA(0, 0), patch }).a).toBe(shown)
		expect(stored(shown)).toBe(a)
	})

	it('takes only colours for colours', () => {
		const { colA, out } = setup()
		const bad = 'url(https://x.example/a)'
		const ranges = colA(0, 0)
		const at = { type: 'min' } as const
		const patch = { fill: bad, color: bad }
		const drafts = [
			out({ kind: 'value', op: 'eq', a: '1', ranges, patch }),
			out({ kind: 'text', op: 'begins', text: 'x', ranges, patch }),
			out({ kind: 'formula', f: 'TRUE', ranges, patch }),
			out({
				kind: 'colorScale',
				ranges,
				stops: [
					{ at, color: bad },
					{ at, color: bad },
					{ at, color: bad }
				]
			}),
			out({ kind: 'dataBar', ranges, color: bad })
		].map(({ patch, stops, barColor }) => ({ patch, stops, barColor }))
		expect(JSON.stringify(drafts)).not.toContain('url(')
		const { patch: kept } = out({
			kind: 'formula',
			f: 'TRUE',
			ranges,
			patch: { fill: '#123456' }
		})
		expect(Object.keys(kept)).toEqual(['fill'])
		expect(kept.fill).toBe('#123456')
	})

	it('rejects bad input', () => {
		const { yDoc, draft, save } = setup()
		addSheet(yDoc, 'Other')
		const bad = { error: 'Not a valid range on this sheet' }
		expect(save(draft({ ranges: 'A1:B2, nope' }))).toEqual(bad)
		expect(save(draft({ ranges: 'Other!A1' }))).toEqual(bad)
		expect(save(draft({ ranges: ' , ' }))).toEqual({
			error: 'Enter the range the rule applies to'
		})
		expect(save(draft({ kind: 'formula', f: ' = ' }))).toEqual({ error: 'Enter a formula' })
	})
})

describe('syncDraft', () => {
	it('is the same draft when nothing moved', () => {
		const { yDoc, sheet, draft } = setup()
		const d = draft({})
		expect(syncDraft(d, readCodecCtx(yDoc, sheet))).toBe(d)
	})

	it('keeps the cells of the ranges and formulas when a row is inserted above', () => {
		const { yDoc, sheet, draft, save } = setup()
		const drafts = [
			draft({ a: '=B5' }),
			draft({ op: 'between', a: 'B5', b: ' =B5' }),
			draft({ kind: 'formula', f: 'B5>1' }),
			draft({ kind: 'formula', f: '=B5>1' })
		]
		const before = drafts.map(save)
		expect(before.every((r) => 'rule' in r)).toBe(true)
		insertRows(yDoc, sheet, 0, 1)
		expect(drafts.map(save)).toEqual(before)
		const [a, b, c, d] = drafts.map((x) => syncDraft(x, readCodecCtx(yDoc, sheet)))
		expect(a).toMatchObject({ ranges: 'A6:A11', a: '=B6' })
		expect(b).toMatchObject({ a: 'B5', b: ' =B6' }) // `a` is a text here
		expect([c?.f, d?.f]).toEqual(['B6>1', '=B6>1'])
	})

	it('a range with no rows left is an error', () => {
		const { yDoc, sheet, draft, save } = setup()
		const d = draft({})
		deleteRows(yDoc, sheet, 4, 6)
		expect(save(d)).toEqual({ error: 'Not a valid range on this sheet' })
	})
})

// vim: ts=4
