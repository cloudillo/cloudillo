// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { readCodecCtx } from '../crdt/doc'
import { formulaFromInput } from '../engine/codec'
import { parse } from '../engine/parser'
import { mapRefs } from '../engine/refs'
import { canPoint, formulaRefs, pointRef, REF_COLORS } from '../grid/ref-pointing'
import { formatRangeA1 } from '../model/a1'
import { rankIn } from '../model/range'
import { openSheet } from './helpers'

describe('canPoint', () => {
	it.each(['=', '=SUM(', '=SUM(A1,', '=A1+', '=A1*', '=A1&', '=A1<', '=A1:', '=A1+  ', '=IF( '])(
		'an operand can follow %j',
		(text) => {
			expect(canPoint(text, text.length)).toBe(true)
		}
	)
	it.each(['', 'A1+', '="a+', '=A1', '=A1 ', '=SUM(A1)', '=1', '="a"'])(
		'none can follow %j',
		(text) => {
			expect(canPoint(text, text.length)).toBe(false)
		}
	)
	it('looks only at the text before the caret', () => {
		expect(canPoint('=A1+B1', 0)).toBe(false)
		expect(canPoint('=A1+B1', 4)).toBe(true)
		expect(canPoint('=A1+B1', 3)).toBe(false)
	})
})

describe('pointRef', () => {
	const cell = (r: number, c: number) => ({ r0: r, c0: c, r1: r, c1: c })

	it('inserts at an empty span, then replaces what it inserted', () => {
		let text = '=SUM()+1'
		let span = { start: 5, end: 5 }
		const steps = [
			[cell(0, 0), 'A1'],
			[{ r0: 0, c0: 0, r1: 9, c1: 27 }, 'A1:AB10'],
			[cell(1, 1), 'B2']
		] as const
		for (const [range, ref] of steps) {
			const out = pointRef(text, span, range)
			expect(out.text).toBe(`=SUM(${ref})+1`)
			expect(out.text.slice(out.span.start, out.span.end)).toBe(ref)
			text = out.text
			span = out.span
		}
	})
})

describe('formulaRefs', () => {
	/** `[text, A1 of the range]` of each reference */
	const found = (text: string) =>
		formulaRefs(text).map((m) => [text.slice(m.start, m.end), formatRangeA1(m.range)])
	const colors = (text: string) => formulaRefs(text).map((m) => m.color)

	it('finds offsets and normalized ranges', () => {
		expect(formulaRefs('=A1+SUM(B2:C4)')).toEqual([
			{ range: { r0: 0, c0: 0, r1: 0, c1: 0 }, color: REF_COLORS[0], start: 1, end: 3 },
			{ range: { r0: 1, c0: 1, r1: 3, c1: 2 }, color: REF_COLORS[1], start: 8, end: 13 }
		])
		expect(found('=B2:A1+$a$1')).toEqual([
			['B2:A1', 'A1:B2'],
			['$a$1', 'A1']
		])
	})

	it('gives a range one colour, and each other range the next one', () => {
		const [a, b, c, d] = colors('=A1+B1+$A$1+A1:A1')
		expect([c, d]).toEqual([a, a])
		expect(b).not.toBe(a)
	})

	it('starts over after the last colour', () => {
		const n = REF_COLORS.length
		const text = `=${Array.from({ length: n + 1 }, (_, i) => `A${i + 1}`).join('+')}`
		expect(colors(text)).toEqual([...REF_COLORS, REF_COLORS[0]])
	})

	it.each([
		'A1+B1',
		'="A1"&"B2"',
		'=Sheet2!A1',
		"='My A1'!B2",
		'=LOG10(2)',
		'=A1x+x_A1',
		'=A0+A0:A2'
	])('finds nothing in %j', (text) => {
		expect(found(text)).toEqual([])
	})

	it.each([
		'=A1+$B$2*C$3-$D4',
		'=SUM(A1:B2,C3)&"D4"',
		'=IF(A1>=LOG10(B2),B2:A1,-C1%)',
		'=E5^2+Z26+unknown_1+E5'
	])('finds the references that the engine reads in %s', (text) => {
		const { s, yDoc, sheet } = openSheet()
		const input = formulaFromInput(text, readCodecCtx(yDoc, sheet))
		const parsed = 'f' in input ? parse(input.f) : input
		if ('error' in parsed) throw new Error(parsed.error)
		const engine: string[] = []
		mapRefs(parsed.ast, (n) => {
			if (n.kind !== 'ref' && n.kind !== 'range') return n
			const [from, to] = n.kind === 'ref' ? [n, n] : [n.from, n.to]
			const ids = { sheet, r0: from.row, c0: from.col, r1: to.row, c1: to.col }
			const rank = rankIn(s.axis(sheet), ids)
			engine.push(rank ? formatRangeA1(rank) : '?')
			return n
		})
		expect(engine.length).toBeGreaterThan(0)
		expect(found(text).map(([, a1]) => a1)).toEqual(engine)
	})
})

// vim: ts=4
