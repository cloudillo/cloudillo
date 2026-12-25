// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getSheet, readCondFormats } from '../crdt/doc'
import {
	addCFRule,
	deleteCFRule,
	insertRows,
	moveCFRule,
	type NewCFRule,
	updateCFRule
} from '../crdt/mutations'
import { renderRangeSvg } from '../embed/svg'
import { thresholdValue } from '../format/condfmt'
import { layoutCell, type SheetGeometry } from '../layout/cells'
import { AxisLayout, DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT } from '../layout/geometry'
import { MergeIndex } from '../layout/merges'
import { DEFAULT_ROWS } from '../model/axis'
import { decodeCondFormatRule } from '../model/condfmt'
import type { ColId, RowId, RuleId } from '../model/ids'
import type { IdRange } from '../model/range'
import type { CondFormatRule } from '../model/records'
import type { Scheduler } from '../session/session'
import { openSheet } from './helpers'

function setup(schedule?: Scheduler) {
	const { yDoc, s, sheet, put } = openSheet({ schedule })
	const axes = s.axis(sheet)
	if (!axes) throw new Error('no axis')
	const geom: SheetGeometry = {
		rows: new AxisLayout(axes.rows, new Map(), new Set(), DEFAULT_ROW_HEIGHT),
		cols: new AxisLayout(axes.cols, new Map(), new Set(), DEFAULT_COL_WIDTH),
		merges: new MergeIndex([], axes.rows, axes.cols)
	}
	const row = (r: number) => axes.rows.idAt(r) as RowId
	const col = (c: number) => axes.cols.idAt(c) as ColId
	/** Column A, rows r0..r1 */
	const colA = (r0: number, r1: number) => [
		{ sheet, r0: row(r0), c0: col(0), r1: row(r1), c1: col(0) }
	]
	const box = (r: number, c = 0) => layoutCell(s, sheet, r, c, geom)
	const add = (rule: NewCFRule) => addCFRule(yDoc, sheet, rule)
	return { yDoc, s, sheet, put, colA, box, add }
}

describe('conditional formatting', () => {
	it('value rules patch the style; priority and stopIfTrue hold', () => {
		const { put, colA, box, add } = setup()
		for (const [i, v] of ['1', '5', '10'].entries()) put(i, 0, v)
		add({ kind: 'value', op: 'ge', a: '5', ranges: colA(0, 2), patch: { fill: '#ff0000' } })
		add({
			kind: 'value',
			op: 'between',
			a: '10',
			b: '4',
			ranges: colA(0, 2),
			patch: { fill: '#00ff00', bold: true }
		})
		expect(box(0)?.style.fill).toBeUndefined()
		expect(box(1)?.style).toMatchObject({ fill: '#ff0000', bold: true })
		expect(box(2)?.cf?.patch).toEqual({ fill: '#ff0000', bold: true })
	})

	it('a formula rule formats an error, and stops lower rules; other kinds ignore it', () => {
		const { put, colA, box, add, s, sheet } = setup()
		put(0, 0, '=1/0')
		put(1, 0, '1')
		const ranges = colA(0, 1)
		const red = { fill: '#ff0000' }
		for (const op of ['ne', 'eq', 'gt'] as const) {
			add({ kind: 'value', op, a: '5', ranges, patch: red })
		}
		add({ kind: 'text', op: 'contains', text: 'DIV', ranges, patch: red })
		add({
			kind: 'colorScale',
			stops: [
				{ at: { type: 'min' }, color: '#ff0000' },
				{ at: { type: 'max' }, color: '#00ff00' }
			],
			ranges
		})
		expect(box(0)?.cf).toBeUndefined()
		expect(box(1)?.cf?.patch).toEqual(red)

		put(9, 9, '=ISERROR(A1)')
		const ax = s.axis(sheet)
		const tok = s.input(sheet, ax?.rows.idAt(9) as RowId, ax?.cols.idAt(9) as ColId)
		const f = tok && 'f' in tok ? tok.f : ''
		add({ kind: 'formula', f, ranges, patch: { bold: true }, stopIfTrue: true })
		add({ kind: 'formula', f: 'TRUE', ranges, patch: { italic: true } })
		expect(box(0)?.cf?.patch).toEqual({ bold: true })
		expect(box(1)?.cf?.patch).toEqual({ ...red, italic: true })
	})

	it('text rules match case-insensitively', () => {
		const { put, colA, box, add } = setup()
		put(0, 0, 'Hello World')
		add({
			kind: 'text',
			op: 'contains',
			text: 'WORLD',
			ranges: colA(0, 0),
			patch: { strike: true }
		})
		add({ kind: 'text', op: 'begins', text: 'x', ranges: colA(0, 0), patch: { bold: true } })
		expect(box(0)?.style).toMatchObject({ strike: true })
		expect(box(0)?.style.bold).toBeUndefined()
	})

	it('formula rules shift relative refs per cell and win over the number-format colour', () => {
		const { put, colA, box, add, s, sheet } = setup()
		for (const [i, v] of ['3', '8', '2'].entries()) put(i, 0, v)
		put(0, 1, '5')
		put(1, 1, '5')
		put(2, 1, '5')
		// type `=A1>B1` at J10 to get its token text; the tokens carry A1/B1's ids, so the
		// stored text already reads relative to the range top-left
		put(9, 9, '=A1>B1')
		const tok = s.input(
			sheet,
			s.axis(sheet)?.rows.idAt(9) as RowId,
			s.axis(sheet)?.cols.idAt(9) as ColId
		)
		const expr = tok && 'f' in tok ? tok.f : ''
		add({ kind: 'formula', f: expr, ranges: colA(0, 2), patch: { color: '#123456' } })
		expect(box(0)?.color).toBeUndefined()
		expect(box(1)?.color).toBe('#123456')
		expect(box(2)?.color).toBeUndefined()
	})

	it('a reference past the end of the sheet reads as blank', () => {
		const { put, colA, box, add, s, sheet } = setup()
		const last = DEFAULT_ROWS - 1
		put(last, 0, '5')
		put(9, 9, '=A1<>A2')
		const ax = s.axis(sheet)
		const tok = s.input(sheet, ax?.rows.idAt(9) as RowId, ax?.cols.idAt(9) as ColId)
		const expr = tok && 'f' in tok ? tok.f : ''
		add({ kind: 'formula', f: expr, ranges: colA(0, last), patch: { bold: true } })
		expect(box(last)?.style.bold).toBe(true)
		put(last, 0, '')
		expect(box(last)?.style.bold).toBeUndefined()
	})

	it('colour scale, data bar and icon set use the range min/max and refresh on edits', () => {
		const { put, colA, box, add } = setup()
		for (const [i, v] of ['0', '5', '10'].entries()) put(i, 0, v)
		add({
			kind: 'colorScale',
			ranges: colA(0, 2),
			stops: [
				{ at: { type: 'min' }, color: '#000000' },
				{ at: { type: 'max' }, color: '#ffffff' }
			]
		})
		add({ kind: 'dataBar', color: '#638ec6', ranges: colA(0, 2) })
		add({
			kind: 'iconSet',
			icons: '3arrows',
			ranges: colA(0, 2),
			thresholds: [
				{ type: 'percent', value: 33 },
				{ type: 'percent', value: 67 }
			]
		})
		expect(box(1)?.style.fill).toBe('#808080')
		expect(box(1)?.cf?.bar).toEqual({ ratio: 0.5, color: '#638ec6' })
		expect([0, 1, 2].map((r) => box(r)?.cf?.icon)).toEqual([
			'arrowDown',
			'arrowSide',
			'arrowUp'
		])
		put(2, 0, '20') // new max: the cache must drop
		expect(box(1)?.cf?.bar?.ratio).toBe(0.25)
	})

	it('rules with an empty id keep their own ranges and numbers', () => {
		const { yDoc, put, colA, box, sheet } = setup()
		for (const [i, v] of ['0', '5', '10', '0', '1', '4'].entries()) put(i, 0, v)
		yDoc.transact(() => {
			getSheet(yDoc, sheet)?.condFormats.push([
				{ id: '' as RuleId, kind: 'dataBar', color: '#111111', ranges: colA(0, 2) },
				{ id: '' as RuleId, kind: 'dataBar', color: '#222222', ranges: colA(3, 5) }
			])
		})
		expect(box(1)?.cf?.bar).toEqual({ ratio: 0.5, color: '#111111' })
		expect(box(4)?.cf?.bar).toEqual({ ratio: 0.25, color: '#222222' })
	})

	it('of two copies of a rule the first readable one counts', () => {
		const { yDoc, colA, sheet } = setup()
		const bar = (id: string, color: string) =>
			({ id: id as RuleId, kind: 'dataBar', color, ranges: colA(0, 2) }) as const
		const sh = getSheet(yDoc, sheet)
		if (!sh) throw new Error('no sheet')
		sh.condFormats.push([
			{ id: 'a', kind: 'dataBar' } as unknown as CondFormatRule,
			bar('a', '#111111'),
			bar('b', '#222222'),
			bar('a', '#333333'),
			bar('', '#444444'),
			bar('', '#555555')
		])
		const colors = readCondFormats(sh).map((r) => r.kind === 'dataBar' && r.color)
		expect(colors).toEqual(['#111111', '#222222', '#444444', '#555555'])
	})

	it('mutations add, update, move and delete; nothing derived is written', () => {
		const { yDoc, sheet, colA, add } = setup()
		const a = add({ kind: 'formula', f: 'TRUE', ranges: colA(0, 0), patch: { bold: true } })
		const b = add({ kind: 'formula', f: 'FALSE', ranges: colA(0, 0), patch: { bold: true } })
		const cfs = () => getSheet(yDoc, sheet)?.condFormats.toArray() ?? []
		moveCFRule(yDoc, sheet, b, 0)
		expect(cfs().map((r) => r.id)).toEqual([b, a])
		updateCFRule(yDoc, sheet, a, {
			kind: 'formula',
			f: '1=1',
			ranges: colA(0, 1),
			patch: { italic: true }
		})
		expect(cfs()[1]).toMatchObject({ id: a, f: '1=1', patch: { italic: true } })
		deleteCFRule(yDoc, sheet, b)
		expect(cfs().map((r) => r.id)).toEqual([a])
		expect(decodeCondFormatRule(cfs()[0])).not.toBeNull()
		expect(decodeCondFormatRule({ ...cfs()[0], kind: 'nope' })).toBeNull()
		expect(Object.keys(getSheet(yDoc, sheet)?.styles.toJSON() ?? {})).toEqual([])
	})

	describe('a rule stored more than once', () => {
		/** `x!` is a malformed copy, which readers skip */
		function stored(...ids: string[]) {
			const { yDoc, sheet, colA } = setup()
			const sh = getSheet(yDoc, sheet)
			if (!sh) throw new Error('no sheet')
			sh.condFormats.push(
				ids.map((id, i) =>
					id.endsWith('!')
						? ({ id: id[0], kind: 'dataBar' } as unknown as CondFormatRule)
						: {
								id: id as RuleId,
								kind: 'dataBar',
								color: `#00000${i}`,
								ranges: colA(0, 0)
							}
				)
			)
			/** Id and original index of each rule left */
			const left = () =>
				sh.condFormats
					.toArray()
					.map((r) => r.id + (r.kind === 'dataBar' && r.color?.at(-1)))
			return { yDoc, sheet, colA, left }
		}
		const A = 'a' as RuleId

		it('is deleted with all its copies', () => {
			const { yDoc, sheet, left } = stored('a!', 'b', 'a', 'c', 'a')
			deleteCFRule(yDoc, sheet, A)
			expect(left()).toEqual(['b1', 'c3'])
		})

		it('is updated where it shows, and its copies go', () => {
			const { yDoc, sheet, colA, left } = stored('a!', 'b', 'a', 'c', 'a')
			updateCFRule(yDoc, sheet, A, { kind: 'dataBar', color: '#000009', ranges: colA(0, 0) })
			expect(left()).toEqual(['b1', 'a9', 'c3'])
		})

		it.each([
			// down to `c`, past a hidden copy
			[['a', 'b', 'a', 'c'], 3, ['b1', 'c3', 'a0']],
			// down to `b`, before the hidden copy
			[['a', 'b', 'a', 'c'], 1, ['b1', 'a0', 'c3']],
			// a malformed first copy: the second one shows and moves up to `b`
			[['a!', 'b', 'c', 'a'], 1, ['a3', 'b1', 'c2']],
			[['b', 'a', 'a'], 99, ['b0', 'a1']]
		])('moves with its copies dropped: %j to %i', (ids, index, expected) => {
			const { yDoc, sheet, left } = stored(...ids)
			moveCFRule(yDoc, sheet, A, index)
			expect(left()).toEqual(expected)
		})

		it('is not one with an empty id', () => {
			const { yDoc, sheet, left } = stored('', 'b', '')
			deleteCFRule(yDoc, sheet, '' as RuleId)
			expect(left()).toEqual(['b1', '2'])
		})
	})

	describe('expensive formula rules', () => {
		/** 25 × 3000 cells per evaluation, most of them past the axis: two fit one pass */
		const BIG = '=SUM(OFFSET($B$1,0,0,3000,25))=1'
		const N = 6

		function big() {
			const queue: (() => void)[] = []
			const t = setup((fn) => {
				queue.push(fn)
				return () => {
					const i = queue.indexOf(fn)
					if (i >= 0) queue.splice(i, 1)
				}
			})
			const { s, sheet, put, add, box, colA } = t
			const pump = () => {
				for (const fn of queue.splice(0)) fn()
			}
			put(9, 0, BIG)
			pump()
			const ax = s.axis(sheet)
			const tok = ax && s.input(sheet, ax.rows.idAt(9) as RowId, ax.cols.idAt(0) as ColId)
			put(9, 0, '')
			for (let r = 0; r < N; r++) put(r, 0, '5')
			add({
				kind: 'formula',
				f: tok && 'f' in tok ? tok.f : '',
				ranges: colA(0, N - 1),
				patch: { bold: true }
			})
			pump()
			const count = () =>
				Array.from({ length: N }, (_, r) => box(r)).filter((b) => b?.style.bold).length
			return { ...t, queue, pump, count }
		}

		it('finish over several passes, then are read from the cache', () => {
			const { put, pump, count, queue, s } = big()
			put(0, 1, '1')
			pump()
			expect(queue).toHaveLength(0)
			const seen: number[] = []
			for (let i = 0; i < 10; i++) {
				seen.push(count())
				if (!queue.length) break
				expect(queue).toHaveLength(1)
				pump()
			}
			expect(seen[0]).toBeGreaterThan(0)
			expect(seen[0]).toBeLessThan(N)
			expect(seen.at(-1)).toBe(N)
			let reads = 0
			const { value } = s.engine
			s.engine.value = (...args) => {
				reads++
				return value.apply(s.engine, args)
			}
			expect(count()).toBe(N)
			// only each cell's own value and display
			expect(reads).toBeLessThan(10 * N)
		})

		it('refresh after an edit', () => {
			const { put, pump, count, queue } = big()
			const settle = () => {
				pump()
				count()
				for (let i = 0; i < 10 && queue.length; i++) {
					pump()
					count()
				}
				return count()
			}
			put(0, 1, '1')
			expect(settle()).toBe(N)
			put(0, 1, '2')
			expect(settle()).toBe(0)
			put(0, 1, '1')
			expect(settle()).toBe(N)
		})

		it('a volatile cell on the sheet does not keep them ticking', () => {
			const { put, pump, count, queue } = big()
			put(0, 1, '1')
			put(20, 0, '=RAND()')
			pump()
			let passes = 0
			count()
			for (; passes < 20 && queue.length; passes++) {
				pump()
				count()
			}
			expect(passes).toBeLessThan(N)
			expect(count()).toBe(N)
			expect(queue).toHaveLength(0)
		})

		it('are complete in one static render', () => {
			const { s, put, pump, colA, queue } = big()
			put(0, 1, '1')
			pump()
			const [range] = colA(0, N - 1)
			const [svg] = renderRangeSvg(s, range as IdRange)
			expect(svg.match(/font-weight="bold"/g)).toHaveLength(N)
			expect(queue).toHaveLength(0)
		})
	})

	it('a rule with a numeric operand is ignored, by painting and by edits', () => {
		const { yDoc, sheet, put, colA, box, add } = setup()
		put(0, 0, '7')
		add({ kind: 'value', op: 'gt', a: 5 as never, ranges: colA(0, 2), patch: { bold: true } })
		add({ kind: 'value', op: 'gt', a: '5', ranges: colA(0, 2), patch: { italic: true } })
		insertRows(yDoc, sheet, 1, 1)
		expect(box(0)?.style).toEqual({ italic: true })
	})

	it('a percentile interpolates', () => {
		expect(thresholdValue({ type: 'percentile', value: 50 }, [1, 2, 3, 10])).toBe(2.5)
	})
})

// vim: ts=4
