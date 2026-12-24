// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { readCodecCtx } from '../crdt/doc'
import { insertRows } from '../crdt/mutations'
import hu from '../i18n/hu/translation.json' with { type: 'json' }
import type { ColId, RowId } from '../model/ids'
import type { ValidationRule } from '../model/records'
import {
	ALERTS,
	blankDraft,
	draftOf,
	OPS,
	ruleOf,
	syncDraft,
	TYPES,
	type ValidationDraft
} from '../ui/validation'
import { openSheet } from './helpers'

function setup(locale = 'en') {
	const { yDoc, s, sheet } = openSheet({ locale })
	const axes = s.axis(sheet)
	if (!axes) throw new Error('no axis')
	const row = (r: number) => axes.rows.idAt(r) as RowId
	const col = (c: number) => axes.cols.idAt(c) as ColId
	/** Column A, rows 1..3 */
	const ranges = [{ sheet, r0: row(0), c0: col(0), r1: row(2), c1: col(0) }]
	const ctx = () => readCodecCtx(yDoc, sheet)
	const out = (rule: Omit<ValidationRule, 'ranges'>) =>
		draftOf({ ...rule, ranges }, ctx(), s.locale())
	const save = (d: ValidationDraft | null) => {
		if (!d) throw new Error('unknown rule')
		const now = ctx()
		const r = ruleOf(syncDraft(d, now), s, sheet, now)
		if ('error' in r) return r
		const { ranges: _ranges, ...rule } = r.rule
		return rule
	}
	const draft = (p: Partial<ValidationDraft>) => ({ ...blankDraft('A1:A3', ctx()), ...p })
	const f1 = (p: Partial<ValidationDraft>) => {
		const r = save(draft(p))
		if (typeof r.error === 'string') throw new Error(r.error)
		return (r as ValidationRule).f1 as string
	}
	return { yDoc, sheet, out, save, draft, f1 }
}

describe('validation rule ⇄ draft', () => {
	it('gives back every type of rule', () => {
		const { out, save, f1 } = setup()
		const ref = f1({ type: 'custom', f: '=B1>$C$1' })
		const rules: Omit<ValidationRule, 'ranges'>[] = [
			{ type: 'list', f1: '"a,b"', hideDropdown: true },
			{ type: 'list', f1: f1({ listMode: 'range', source: '=$D$1:$D$9' }) },
			{ type: 'whole', op: 'between', f1: '1', f2: '10', allowBlank: true },
			{ type: 'decimal', op: 'notBetween', f1: '-0.5', f2: ref },
			{ type: 'decimal', op: 'between', f1: '-1e+307', f2: '1e+307' },
			{ type: 'date', op: 'ge', f1: '46000' },
			{ type: 'date', op: 'ge', f1: 'TODAY()' },
			{ type: 'time', op: 'lt', f1: '0.75' },
			{ type: 'time', op: 'lt', f1: '0.123456789' },
			{ type: 'textLength', op: 'le', f1: '20', noAlert: true },
			{ type: 'custom', f1: ref, prompt: { title: 'Hint', text: 'Bigger than C1' } },
			{
				type: 'whole',
				op: 'ne',
				f1: '0',
				error: { style: 'warning', title: 'Zero', text: 'Not zero' }
			}
		]
		for (const rule of rules) expect(save(out(rule))).toEqual(rule)
	})

	it('shows dates and times as such, in the locale of the document', () => {
		const { out, f1 } = setup('hu')
		expect(out({ type: 'time', op: 'lt', f1: '0.75' })?.a).toBe('18:00')
		const a = out({ type: 'date', op: 'ge', f1: '46000' })?.a ?? ''
		expect(a).toMatch(/2025/)
		expect(f1({ type: 'date', op: 'ge', a })).toBe('46000')
		expect(f1({ type: 'decimal', op: 'ge', a: '1,5' })).toBe('1.5')
	})

	it('writes list items so that commas and quotes survive', () => {
		const { out, save, draft, f1 } = setup()
		expect(f1({ items: ' yes \n\nno\n' })).toBe('"yes,no"')
		expect(f1({ items: 'say "hi"\nno' })).toBe('"say ""hi"",no"')
		expect(f1({ items: 'a,b\n"c"' })).toBe('{"a,b","""c"""}')
		for (const items of ['yes\nno', 'say "hi"\nno', 'a,b\n"c"']) {
			const back = out({ type: 'list', f1: f1({ items }) })
			expect(back).toMatchObject({ listMode: 'items', items })
		}
		expect(out({ type: 'list', f1: 'UPPER("a")' })).toMatchObject({
			listMode: 'range',
			source: '=UPPER("a")'
		})
		expect(save(draft({ items: ' \n' }))).toEqual({ error: 'Enter at least one item' })
	})

	it('reads a missing operator as between, and writes the second limit only for a range', () => {
		const { out, save } = setup()
		const d = out({ type: 'whole', f1: '1', f2: '5' })
		expect(d).toMatchObject({ op: 'between', a: '1', b: '5' })
		expect(save(d)).toEqual({ type: 'whole', op: 'between', f1: '1', f2: '5' })
		expect(save(d && { ...d, op: 'gt' })).toEqual({ type: 'whole', op: 'gt', f1: '1' })
	})

	it('refuses a limit that is no number, date or formula', () => {
		const { save, draft } = setup()
		for (const a of ['', 'abc', 'TRUE', '1/2/2026']) {
			expect(save(draft({ type: 'whole', op: 'gt', a }))).toEqual({
				error: 'Enter a number or a =formula'
			})
		}
		expect(save(draft({ type: 'date', op: 'gt', a: 'soon' }))).toHaveProperty('error')
		expect(save(draft({ type: 'date', a: '1/2/2026', b: '' }))).toHaveProperty('error')
	})

	it('does not know a type or operator from a newer version, and survives malformed parts', () => {
		const { out } = setup()
		expect(out({ type: 'colour' } as never)).toBeNull()
		expect(out({ type: 'constructor' } as never)).toBeNull()
		expect(out({ type: 'whole', op: 'near' } as never)).toBeNull()
		expect(out({ type: 'whole', error: null } as never)).not.toBeNull()
		expect(out({ type: 'whole', error: { style: 5, title: {} } } as never)).toMatchObject({
			errorStyle: 'stop',
			errorTitle: ''
		})
	})

	it('follows its cells when rows are inserted', () => {
		const { yDoc, sheet, draft } = setup()
		const d = draft({ a: '=B1', b: '5', source: '=$D$1:$D$3', f: 'A1>0' })
		insertRows(yDoc, sheet, 0, 2)
		expect(syncDraft(d, readCodecCtx(yDoc, sheet))).toMatchObject({
			ranges: 'A3:A5',
			a: '=B3',
			b: '5',
			source: '=$D$3:$D$5',
			f: 'A3>0'
		})
	})
})

it('every label has a Hungarian translation', () => {
	const labels = [...TYPES, ...OPS, ...ALERTS].map(([, l]) => l).filter((l) => /[a-z]/i.test(l))
	expect(labels.filter((l) => !(hu as Record<string, string>)[l])).toEqual([])
})

// vim: ts=4
