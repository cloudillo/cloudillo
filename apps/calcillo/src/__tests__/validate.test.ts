// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type * as Y from 'yjs'

import { getSheet } from '../crdt/doc'
import { applyStyle } from '../crdt/mutations'
import { hitTest } from '../grid/hit-test'
import { keyAction } from '../grid/keyboard'
import { computeView, HEADER_H, HEADER_W } from '../grid/viewport'
import { AxisLayout } from '../layout/geometry'
import { MergeIndex } from '../layout/merges'
import { RankMap } from '../model/axis'
import { type ColId, generateRuleId, type RowId } from '../model/ids'
import type { ValidationRule } from '../model/records'
import { INVALID_INPUT, itemInput, listItems, ruleAt } from '../session/validate'
import { openSheet } from './helpers'

function setup() {
	const { yDoc, s, sheet, put } = openSheet()
	const type = (r: number, c: number, text: string) =>
		s.commitInput(sheet, r, c, text, { validate: true })
	const input = (r: number, c: number) => {
		const ax = s.axis(sheet)
		const row = ax?.rows.idAt(r)
		const col = ax?.cols.idAt(c)
		return row && col ? s.input(sheet, row, col) : undefined
	}
	/** Token text of a formula, relative to nothing in particular (encoded in a far cell) */
	const expr = (text: string): string => {
		put(9, 5, `=${text}`)
		const inp = input(9, 5)
		put(9, 5, '')
		if (!inp || !('f' in inp)) throw new Error('no formula')
		return inp.f
	}
	/** Adds a rule on column A, rows r0..r1 */
	const rule = (def: Omit<ValidationRule, 'ranges'>, r0 = 0, r1 = 0): ValidationRule => {
		const ax = s.axis(sheet)
		const out: ValidationRule = {
			...def,
			ranges: [
				{
					sheet,
					r0: ax?.rows.idAt(r0) as RowId,
					c0: ax?.cols.idAt(0) as ColId,
					r1: ax?.rows.idAt(r1) as RowId,
					c1: ax?.cols.idAt(0) as ColId
				}
			]
		}
		getSheet(yDoc, sheet)?.validations.set(generateRuleId(), out)
		return out
	}
	const items = (r = 0) => {
		const found = ruleAt(s, sheet, r, 0)
		return found ? listItems(s, sheet, r, 0, found) : undefined
	}
	return { yDoc, s, sheet, put, type, input, expr, rule, items }
}

describe('validation', () => {
	it('ignores a rule with a malformed expression', () => {
		const { type, rule, items } = setup()
		rule({ type: 'list', f1: 5 as unknown as string })
		expect(type(0, 0, 'anything')).toEqual({})
		expect(items()).toBeUndefined()
	})

	it('checks only when asked, and skips formulas and clearing', () => {
		const { put, type, input, rule } = setup()
		rule({ type: 'whole', op: 'between', f1: '1', f2: '10' })
		expect(type(0, 0, '11')).toEqual({ error: INVALID_INPUT })
		expect(input(0, 0)).toBeUndefined()
		expect(type(0, 0, '1.5').error).toBeDefined()
		expect(type(0, 0, 'abc').error).toBeDefined()
		expect(type(0, 0, '10')).toEqual({})
		expect(put(0, 0, '11')).toEqual({})
		expect(input(0, 0)).toEqual({ v: 11 })
		expect(type(0, 0, '=5*5')).toEqual({})
		expect(type(0, 0, '')).toEqual({})
		expect(type(1, 0, '99')).toEqual({}) // outside the rule
		expect(type(5000, 0, '99')).toEqual({}) // virtual tail
	})

	it.each([
		['gt', '5', '6', '5'],
		['lt', '5', '4', '5'],
		['ge', '5', '5', '4'],
		['le', '5', '5', '6'],
		['eq', '5', '5', '4'],
		['ne', '5', '4', '5'],
		['notBetween', '5', '9', '6']
	] as const)('operator %s', (op, f1, good, bad) => {
		const { type, rule } = setup()
		rule({ type: 'decimal', op, f1, f2: '8' })
		expect(type(0, 0, bad).error).toBe(INVALID_INPUT)
		expect(type(0, 0, good)).toEqual({})
	})

	it('a missing operator is between; dates, times and text length compare as numbers', () => {
		const { type, rule } = setup()
		rule({ type: 'date', f1: '45292', f2: '45322' }) // January 2024
		rule({ type: 'time', op: 'le', f1: '0.5' }, 1, 1)
		rule({ type: 'textLength', op: 'le', f1: '3' }, 2, 2)
		expect(type(0, 0, '2024-01-15')).toEqual({})
		expect(type(0, 0, '2024-02-15').error).toBeDefined()
		expect(type(1, 0, '10:30')).toEqual({})
		expect(type(1, 0, '13:30').error).toBeDefined()
		expect(type(2, 0, 'abc')).toEqual({})
		expect(type(2, 0, '1234').error).toBeDefined()
	})

	it('error style and text, allowBlank, custom and broken rules', () => {
		const { type, rule } = setup()
		rule({ type: 'whole', op: 'gt', f1: '5', error: { style: 'stop', text: 'Too small' } })
		rule({ type: 'whole', op: 'gt', f1: '5', error: { style: 'warning' } }, 1, 1)
		rule({ type: 'whole', op: 'gt', f1: '5', allowBlank: true }, 2, 2)
		rule({ type: 'custom', f1: 'FALSE' }, 3, 3)
		rule({ type: 'whole', op: 'gt', f1: '1/0' }, 4, 4)
		expect(type(0, 0, '1')).toEqual({ error: 'Too small', verbatim: true })
		expect(type(0, 0, ' ').error).toBe('Too small')
		expect(type(1, 0, '1')).toEqual({ notice: { style: 'warning', message: INVALID_INPUT } })
		expect(type(2, 0, ' ')).toEqual({})
		expect(type(3, 0, 'x')).toEqual({})
		expect(type(4, 0, '1')).toEqual({})
	})

	it('a warning or information stores the value and says so; the title is part of the message', () => {
		const { type, input, rule } = setup()
		const num = { type: 'whole', op: 'gt', f1: '5' } as const
		rule({ ...num, error: { style: 'warning', title: 'Low', text: 'Too small' } })
		rule({ ...num, error: { style: 'information', title: 'Low' } }, 1, 1)
		rule({ ...num, error: { style: 'stop', title: 'Low', text: 'Too small' } }, 2, 2)
		expect(type(0, 0, '1')).toEqual({
			notice: { style: 'warning', message: 'Low: Too small', verbatim: true }
		})
		expect(input(0, 0)).toEqual({ v: 1 })
		expect(type(0, 0, '6')).toEqual({})
		expect(type(1, 0, '1')).toEqual({
			notice: { style: 'information', message: 'Low', verbatim: true }
		})
		expect(input(1, 0)).toEqual({ v: 1 })
		expect(type(2, 0, '1')).toEqual({ error: 'Low: Too small', verbatim: true })
		expect(input(2, 0)).toBeUndefined()
	})

	it('a rule with its alert off allows everything and keeps its list', () => {
		const { type, input, rule, items } = setup()
		rule({ type: 'whole', op: 'gt', f1: '5', noAlert: true })
		rule({ type: 'list', f1: '"a,b"', noAlert: true }, 1, 1)
		expect(type(0, 0, '1')).toEqual({})
		expect(type(1, 0, 'c')).toEqual({})
		expect(input(1, 0)).toEqual({ v: 'c' })
		expect(items(1)).toEqual(['a', 'b'])
	})

	it('the first matching rule wins', () => {
		const { s, sheet, rule } = setup()
		const first = rule({ type: 'whole', op: 'gt', f1: '5' }, 0, 2)
		rule({ type: 'list', f1: '"a,b"' }, 1, 3)
		expect(ruleAt(s, sheet, 1, 0)).toEqual(first)
		expect(ruleAt(s, sheet, 3, 0)?.type).toBe('list')
		expect(ruleAt(s, sheet, 4, 0)).toBeUndefined()
	})

	it('relative references shift with the cell', () => {
		const { put, type, expr, rule } = setup()
		put(0, 1, '10')
		put(1, 1, '20')
		rule({ type: 'decimal', op: 'le', f1: expr('B1') }, 0, 1)
		expect(type(0, 0, '15').error).toBeDefined()
		expect(type(1, 0, '15')).toEqual({})
		expect(type(1, 0, '25').error).toBeDefined()
	})

	it.each([
		['"1,2,3"', ['1', '2', '3'], '2.0', { v: 2 }, '4'],
		['"TRUE,FALSE"', ['TRUE', 'FALSE'], 'true', { v: true, t: 'b' }, 'maybe'],
		[
			'"1/15/2024,later"',
			['1/15/2024', 'later'],
			'2024-01-15',
			{ v: 45306, t: 'd' },
			'1/16/2024'
		],
		['"say ""hi"", bye"', ['say "hi"', 'bye'], 'bye', { v: 'bye' }, 'hi']
	])('literal list %s, typed and picked', (f1, want, typed, stored, bad) => {
		const { type, input, rule, items } = setup()
		rule({ type: 'list', f1 })
		expect(items()).toEqual(want)
		expect(type(0, 0, bad).error).toBe(INVALID_INPUT)
		expect(type(0, 0, typed)).toEqual({})
		expect(input(0, 0)).toEqual(stored)
		for (const item of want) expect(type(0, 0, itemInput(item))).toEqual({})
	})

	it('an item that looks like a formula is picked as text', () => {
		const { type, input, rule } = setup()
		rule({ type: 'list', f1: '"=1+1,x"' })
		expect(type(0, 0, itemInput('=1+1'))).toEqual({})
		expect(input(0, 0)).toEqual({ v: '=1+1' })
	})

	it('a range list offers display texts and accepts values too', () => {
		const { yDoc, sheet, put, type, expr, rule, items } = setup()
		for (const [i, v] of ['red', '0.25', '', 'red'].entries()) put(i, 1, v)
		applyStyle(yDoc, sheet, { r0: 1, c0: 1, r1: 1, c1: 1 }, { numFmt: '0%' })
		rule({ type: 'list', f1: expr('$B$1:$B$4') }, 0, 1)
		expect(items(0)).toEqual(['red', '25%'])
		expect(items(1)).toEqual(['red', '25%'])
		// 25% last: it makes the cell a percent cell, where 0.25 means 0.25%
		for (const ok of ['red', '0.25', '25%']) expect(type(1, 0, ok)).toEqual({})
		expect(type(1, 0, 'blue').error).toBe(INVALID_INPUT)
	})
})

describe('dropdown button', () => {
	const rows = new RankMap(['r0', 'r1'] as RowId[])
	const cols = new RankMap(['c0', 'c1'] as ColId[])
	const geom = {
		rows: new AxisLayout(rows, new Map(), new Set(), 21),
		cols: new AxisLayout(cols, new Map(), new Set(), 100),
		merges: new MergeIndex([], rows, cols)
	}
	const view = computeView(geom, 0, 0, 0, 0, 600, 200)
	const cell = { r0: 0, c0: 0, r1: 0, c1: 0 }
	const at = (x: number, y: number, opts = {}) =>
		hitTest(view, HEADER_W + x, HEADER_H + y, cell, { dropdown: cell, ...opts }).zone

	it('sits at the right inner edge and leaves the fill handle to the mouse', () => {
		expect(at(90, 8)).toBe('dropdown')
		expect(at(50, 8)).toBe('cell')
		expect(at(99, 20)).toBe('fill-handle')
		expect(at(105, 8)).toBe('cell')
	})

	it('wins over the touch handles inside the cell only', () => {
		const touch = { coarse: true, handles: true }
		expect(at(90, 12, touch)).toBe('dropdown')
		expect(at(104, 25, touch)).toBe('sel-end')
	})

	it('Alt+ArrowDown opens the list', () => {
		const key = { shiftKey: false, ctrlKey: false, metaKey: false, altKey: true }
		expect(keyAction({ ...key, key: 'ArrowDown' })).toEqual({ type: 'dropdown' })
		expect(keyAction({ ...key, key: 'ArrowUp' })).toBeNull()
	})
})

it('malformed rules of a peer are skipped', () => {
	const { yDoc, s, sheet, type, rule, items } = setup()
	const sh = getSheet(yDoc, sheet)
	if (!sh) throw new Error('no sheet')
	yDoc.transact(() => {
		const val = sh.validations as Y.Map<unknown>
		val.set('a', null)
		val.set('b', { type: 'list' })
		;(sh.condFormats as Y.Array<unknown>).push([null, { id: 'x', kind: 'formula', f: 'TRUE' }])
	})
	rule({ type: 'list', f1: '"a,b"' })
	expect(items()).toEqual(['a', 'b'])
	expect(type(0, 0, 'a')).toEqual({})
	const row = sh.rowOrder.get(0)
	const col = sh.colOrder.get(0)
	expect(s.condFormat(sheet, row, col)).toBeUndefined()
	expect(s.display(sheet, row, col).text).toBe('a')
})

it('picks a formula-like item in a Text cell as it is', () => {
	const { yDoc, sheet, type, input, rule } = setup()
	applyStyle(yDoc, sheet, { r0: 0, c0: 0, r1: 0, c1: 0 }, { numFmt: '@' })
	rule({ type: 'list', f1: '"=1+1,x"' })
	expect(type(0, 0, itemInput('=1+1', '@'))).toEqual({})
	expect(input(0, 0)).toEqual({ v: '=1+1' })
})

// vim: ts=4
