// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AstNode } from '../engine/ast'
import {
	type CodecCtx,
	formulaFromInput,
	formulaToDisplay,
	MAX_TAIL_IDS,
	serialize
} from '../engine/codec'
import { type EvalCtx, evaluate } from '../engine/eval'
import { MAX_DEPTH, MAX_OPS, parse } from '../engine/parser'
import { mapRefs, offsetRefs } from '../engine/refs'
import hu from '../i18n/hu/translation.json' with { type: 'json' }
import { RankMap } from '../model/axis'
import { type ColId, type RowId, toColId, toNameId, toRowId, toSheetId } from '../model/ids'
import type { NamedRange } from '../model/records'

const S1 = toSheetId('sheet1_00000')
const S2 = toSheetId('sheet2_00000')
const S3 = toSheetId('sheet3_00000')
const N1 = toNameId('name_total_1')
const pad = (i: number, n: number) => String(i).padStart(n, '0')
const rows = Array.from({ length: 10 }, (_, i) => toRowId(`row${pad(i, 6)}`))
const cols = Array.from({ length: 5 }, (_, i) => toColId(`c${pad(i, 4)}`))
const rows2 = Array.from({ length: 10 }, (_, i) => toRowId(`r2w${pad(i, 6)}`))
const cols2 = Array.from({ length: 5 }, (_, i) => toColId(`d${pad(i, 4)}`))
const total: NamedRange = {
	sheetId: S1,
	r0: rows[0],
	c0: cols[0],
	r1: rows[2],
	c1: cols[0],
	name: 'Total'
}

function ctx(
	over: Partial<CodecCtx> = {},
	r1: readonly RowId[] = rows,
	c1: readonly ColId[] = cols
): CodecCtx {
	const ax2 = { rows: new RankMap(rows2), cols: new RankMap(cols2) }
	return {
		sheetId: S1,
		sheets: new Map([
			[S1, 'Sheet1'],
			[S2, 'Sheet2'],
			[S3, 'My Sheet']
		]),
		axes: new Map([
			[S1, { rows: new RankMap(r1), cols: new RankMap(c1) }],
			[S2, ax2],
			[S3, ax2]
		]),
		names: new Map([[N1, total]]),
		...over
	}
}

function fromInput(text: string, c = ctx()) {
	const r = formulaFromInput(text, c)
	if ('error' in r) throw new Error(r.error)
	return r
}

function ast(f: string): AstNode {
	const r = parse(f)
	if ('error' in r) throw new Error(r.error)
	return r.ast
}

const lit = (value: number) => ({ kind: 'lit', value })

describe('formulaFromInput — stored token text', () => {
	it.each([
		[
			'=SUM(B2:B10)*$C$3',
			'=SUM(⟦r:row000001,c:c0001⟧:⟦r:row000009,c:c0001⟧)*⟦R:row000002,C:c0002⟧'
		],
		['=Sheet2!A1:B2', '=⟦s:sheet2_00000,r:r2w000000,c:d0000⟧:⟦r:r2w000001,c:d0001⟧'],
		['=SUM(A:A,$1:$2)', '=SUM(⟦c:c0000⟧:⟦c:c0000⟧,⟦R:row000000⟧:⟦R:row000001⟧)'],
		['=total*2', '=⟦n:name_total_1⟧*2'],
		['="⟦r:row000000,c:c0000⟧"&A1', '="⟦r:row000000,c:c0000⟧"&⟦r:row000000,c:c0000⟧'],
		['=foo+1', '=foo+1'],
		['=Nope!A1+1', '=⟦x:Nope!A1⟧+1'],
		['1+A1', '1+⟦r:row000000,c:c0000⟧']
	])('%s', (input, f) => {
		const r = fromInput(input)
		expect(r.f).toBe(f)
		expect(r.extend.size).toBe(0)
	})
})

describe('A1 → token → A1 round trip', () => {
	it.each([
		'=SUM(B2:B10)*$C$3',
		'=A1+Sheet2!B2',
		"='My Sheet'!A1:B3",
		'=SUM(A:A)+SUM($A:$C)+SUM(1:1)+SUM($2:$3)',
		'=IF(A1>=2,"yes","no")',
		'=-2^2',
		'=2^-1',
		'=(1+2)*3',
		'=1-(2-3)',
		'=A1%',
		'={1,2;3,-4}',
		'=IF(A1,,1)',
		'=#N/A',
		'="a""b"&C1',
		'=NOT(FALSE)=TRUE',
		'=SUM(Total)',
		'=unknownName+1',
		'=A$1+$A1',
		'=Nope!A1',
		'1+1'
	])('%s', (input) => {
		expect(formulaToDisplay(fromInput(input).f, ctx())).toBe(input)
	})

	it('normalizes case and whitespace', () => {
		expect(formulaToDisplay(fromInput('=sum( b2 , sheet2!a1 )+total').f, ctx())).toBe(
			'=SUM(B2,Sheet2!A1)+Total'
		)
	})
})

describe('token mode', () => {
	it('serialize reproduces stored text exactly', () => {
		const f =
			'SUM(⟦r:row000001,c:c0001⟧:⟦r:row000009,c:c0001⟧)*⟦s:sheet2_00000,R:r2w000000,C:d0000⟧&⟦x:a\\⟧b⟧'
		expect(serialize(ast(f))).toBe(f)
		expect(serialize(ast(`=${f}`))).toBe(f)
	})

	it('drops a redundant sheet on the second range end', () => {
		const f = '⟦s:sheet2_00000,r:r2w000000,c:d0000⟧:⟦s:sheet2_00000,r:r2w000001,c:d0001⟧'
		expect(serialize(ast(f))).toBe('⟦s:sheet2_00000,r:r2w000000,c:d0000⟧:⟦r:r2w000001,c:d0001⟧')
	})

	it('reads ⟦ inside a string as text', () => {
		expect(ast('"a⟦r:row000000,c:c0000⟧b"')).toEqual({
			kind: 'lit',
			value: 'a⟦r:row000000,c:c0000⟧b'
		})
	})

	it('keeps bare identifiers as unresolved names', () => {
		expect(ast('foo')).toEqual({ kind: 'name', text: 'foo' })
		expect(ast('⟦n:name_total_1⟧')).toEqual({ kind: 'name', id: N1 })
	})
})

describe('precedence', () => {
	it.each([
		['1+2*3', { kind: 'bin', op: '+', left: lit(1), right: { op: '*' } }],
		['-2^2', { kind: 'bin', op: '^', left: { kind: 'unary', op: '-' }, right: lit(2) }],
		['2^3^2', { kind: 'bin', op: '^', left: { op: '^' }, right: lit(2) }],
		['1&2=3', { kind: 'bin', op: '=', left: { op: '&' } }],
		['1+2%', { kind: 'bin', op: '+', right: { kind: 'unary', op: '%' } }],
		['1-2-3', { kind: 'bin', op: '-', left: { op: '-' }, right: lit(3) }]
	])('%s', (f, shape) => {
		expect(ast(f)).toMatchObject(shape)
	})
})

describe('errors', () => {
	it('gives messages the UI can translate', () => {
		const bad = [
			...[
				'1+',
				'SUM(1',
				'SUM(1;2)',
				'(1',
				'"abc',
				'{1,2;3}',
				'{A1}',
				'{1+2}',
				')',
				'1 2',
				'='
			],
			...['#FOO!', '⟦r:bad⟧', '⟦c:c0000⟧', '1e999', '1~2', `1${'+1'.repeat(MAX_OPS + 1)}`],
			...['('.repeat(MAX_DEPTH + 1)]
		].map((f) => parse(f))
		const a1 = ['=A0', '=A0:B2', '=0:3'].map((f) => formulaFromInput(f, ctx()))
		const messages = [...bad, ...a1].map((r) => ('error' in r ? r.error : 'parsed'))
		expect([...new Set(messages)].filter((m) => !Object.hasOwn(hu, m))).toEqual([])
		expect(new Set(messages).size).toBeGreaterThanOrEqual(15)
	})

	it('limits nesting depth', () => {
		const nest = (n: number) => `${'('.repeat(n)}1${')'.repeat(n)}`
		expect(parse(nest(MAX_DEPTH - 1))).toHaveProperty('ast')
		expect(parse(nest(MAX_DEPTH))).toHaveProperty('error')
	})
})

describe('nested functions', () => {
	it('takes the 64 levels Excel allows, with an operator in front of each', () => {
		const text = `=${'IF(TRUE,1+'.repeat(64)}1${')'.repeat(64)}`
		const r = fromInput(text)
		expect(formulaToDisplay(r.f, ctx())).toBe(text)
		const ectx = { budget: { left: 1e6 } } as unknown as EvalCtx
		expect(evaluate(ast(r.f), ectx)).toBe(65)
	})
})

describe('names', () => {
	const f = '=SUM(⟦n:name_total_1⟧)'

	it('resolves known names case-insensitively', () => {
		expect(fromInput('=SUM(TOTAL)').f).toBe(f)
	})

	it('shows the current name, or #REF! once it is gone', () => {
		expect(formulaToDisplay(f, ctx())).toBe('=SUM(Total)')
		const renamed = new Map([[N1, { ...total, name: 'Grand' }]])
		expect(formulaToDisplay(f, ctx({ names: renamed }))).toBe('=SUM(Grand)')
		expect(formulaToDisplay(f, ctx({ names: new Map() }))).toBe('=SUM(#REF!)')
	})
})

describe('missing ids', () => {
	const f = fromInput('=B2+Sheet2!A1+SUM(B1:B2)+SUM(A1:A3)').f

	it('renders a deleted row as #REF!, ranges with surviving ends shrink', () => {
		const without = rows.filter((_, i) => i !== 1)
		expect(formulaToDisplay(f, ctx({}, without))).toBe('=#REF!+Sheet2!A1+SUM(#REF!)+SUM(A1:A2)')
	})

	it('renders a deleted sheet as #REF!', () => {
		const sheets = new Map([[S1, 'Sheet1']])
		expect(formulaToDisplay(f, ctx({ sheets }))).toBe('=B2+#REF!+SUM(B1:B2)+SUM(A1:A3)')
	})
})

describe('tail references', () => {
	it('pre-generates ids shared across the formula, in rank order', () => {
		const r = fromInput('=A12+B11+F1+A12')
		const tail = r.extend.get(S1)
		expect(tail?.rows).toHaveLength(2)
		expect(tail?.cols).toHaveLength(1)
		const [t10, t11] = tail?.rows ?? []
		expect(r.f).toBe(
			`=⟦r:${t11},c:c0000⟧+⟦r:${t10},c:c0001⟧+⟦r:row000000,c:${tail?.cols[0]}⟧+⟦r:${t11},c:c0000⟧`
		)
		const grown = ctx({}, [...rows, ...(tail?.rows ?? [])], [...cols, ...(tail?.cols ?? [])])
		expect(formulaToDisplay(r.f, grown)).toBe('=A12+B11+F1+A12')
	})

	it('extends other sheets separately', () => {
		const r = fromInput('=Sheet2!A20')
		expect(r.extend.get(S2)?.rows).toHaveLength(10)
		expect(r.extend.has(S1)).toBe(false)
	})
})

describe('mapRefs / offsetRefs', () => {
	const shift = (input: string, dRow: number, dCol: number) => {
		const c = ctx()
		const r = offsetRefs(ast(fromInput(input, c).f), dRow, dCol, c)
		return { text: formulaToDisplay(`=${serialize(r.ast)}`, c), extend: r.extend }
	}

	it('visits reference nodes only', () => {
		const seen: string[] = []
		mapRefs(ast(fromInput('=SUM(A1:B2,C3)+Total').f), (n) => {
			seen.push(n.kind)
			return n
		})
		expect(seen).toEqual(['range', 'ref'])
	})

	it('shifts relative axes and keeps absolute ones', () => {
		expect(shift('=A1+$B$2+B$3+SUM(A1:B2)+SUM(A:A)', 1, 1).text).toBe(
			'=B2+$B$2+C$3+SUM(B2:C3)+SUM(B:B)'
		)
		expect(shift('=$A$1', -1, -1).text).toBe('=$A$1')
	})

	it('turns a negative rank into #REF!', () => {
		expect(shift('=A1+A2', -1, 0).text).toBe('=#REF!+A1')
	})

	it('pre-generates tail ids', () => {
		const r = shift('=A6', 5, 0)
		expect(r.extend.get(S1)?.rows).toHaveLength(1)
	})
})

describe('operator limit', () => {
	const sum = (ops: number) => `A1${'+A1'.repeat(ops)}`

	it('rejects long flat formulas instead of overflowing the stack', () => {
		for (const f of [sum(20_000), `1${'%'.repeat(20_000)}`, `A1${':A1'.repeat(20_000)}`]) {
			expect(formulaFromInput(f, ctx())).toEqual({ error: 'Formula is too long' })
		}
		expect(parse(`1${'+1'.repeat(20_000)}`)).toEqual({ error: 'Formula is too long' })
	})

	it('counts over the whole formula', () => {
		const half = `(${'1+'.repeat(MAX_OPS / 2)}1)`
		expect(parse(`SUM(${half},${half})`)).toHaveProperty('ast')
		expect(parse(`SUM(${half},${half}%)`)).toHaveProperty('error')
	})

	it('prints and shifts a formula at the limit', () => {
		const r = formulaFromInput(sum(MAX_OPS), ctx())
		if ('error' in r) throw new Error(r.error)
		expect(formulaToDisplay(r.f, ctx())).toBe(sum(MAX_OPS))
		const p = parse(r.f)
		if ('error' in p) throw new Error(p.error)
		const { ast } = offsetRefs(p.ast, 1, 0, ctx())
		expect(formulaToDisplay(serialize(ast), ctx())).toBe(sum(MAX_OPS).replaceAll('A1', 'A2'))
	})
})

describe('ranges past the growth limit', () => {
	it('clamps the far end, in either direction', () => {
		const r = fromInput('=SUM(A1:A20000)')
		expect(r.ext).toBe(false)
		const tail = r.extend.get(S1)?.rows ?? []
		expect(tail).toHaveLength(MAX_TAIL_IDS - rows.length)
		const grown = ctx({}, [...rows, ...tail])
		expect(formulaToDisplay(r.f, grown)).toBe(`=SUM(A1:A${MAX_TAIL_IDS})`)
		// the same formula on the grown sheet adds nothing
		expect(fromInput('=SUM(A1:A20001)', grown).extend.size).toBe(0)
		const back = fromInput('=SUM(A20000:$A$1)')
		const grown2 = ctx({}, [...rows, ...(back.extend.get(S1)?.rows ?? [])])
		expect(formulaToDisplay(back.f, grown2)).toBe(`=SUM(A${MAX_TAIL_IDS}:$A$1)`)
	})

	it('reads full-height and full-width ranges as whole columns and rows', () => {
		const show = (f: string) => {
			const r = fromInput(f)
			expect([r.ext, r.extend.size]).toEqual([false, 0])
			return formulaToDisplay(r.f, ctx())
		}
		expect(show('=SUM(A1:A1048576)')).toBe('=SUM(A:A)')
		expect(show('=SUM(B1048576:A1)')).toBe('=SUM(B:A)')
		expect(show('=SUM($A1:B$1048576)')).toBe('=SUM($A:B)')
		expect(show('=SUM(Sheet2!A1:A1048576)')).toBe('=SUM(Sheet2!A:A)')
		expect(show('=SUM(A1:XFD1)')).toBe('=SUM(1:1)')
		expect(show('=SUM(A$2:XFD3)')).toBe('=SUM($2:3)')
	})

	it('a shift moves only the other axis of a whole column', () => {
		const r = formulaFromInput('=SUM(A1:A1048576)', ctx(), { r: 3, c: 1 })
		if ('error' in r) throw new Error(r.error)
		expect(formulaToDisplay(r.f, ctx())).toBe('=SUM(B:B)')
	})

	it('keeps ends within the limit exact, and a range starting past the sheet', () => {
		const near = rows.length + MAX_TAIL_IDS
		for (const [ref, end] of [
			[`A${near - 5}:A${near}`, near],
			[`A${near - 5}:A${near + 50}`, near]
		] as const) {
			const r = fromInput(`=${ref}`)
			const grown = ctx({}, [...rows, ...(r.extend.get(S1)?.rows ?? [])])
			expect(formulaToDisplay(r.f, grown)).toBe(`=A${near - 5}:A${end}`)
		}
	})

	it('clamps row and column ranges, but not to the last possible line', () => {
		const limits = new Map([[S1, { rows: 10, cols: 5 }]])
		const c = ctx({ limits })
		expect(formulaToDisplay(fromInput('=SUM(2:500)', c).f, c)).toBe('=SUM(2:10)')
		expect(formulaToDisplay(fromInput('=SUM(B:XFD)', c).f, c)).toBe('=SUM(B:XFD)')
		expect(formulaToDisplay(fromInput('=SUM(B2:XFD500)', c).f, c)).toBe('=SUM(B2:XFD10)')
	})

	it('keeps single cells and ranges wholly past the limit inert', () => {
		for (const ref of ['A20000', 'A20000:B30000', '20000:20001', 'Nope!A1:A2']) {
			const r = fromInput(`=${ref}`)
			expect([r.f, r.ext, r.extend.size]).toEqual([`=⟦x:${ref}⟧`, true, 0])
		}
		expect(fromInput('="⟦x:A1⟧"').ext).toBe(false)
	})
})

// vim: ts=4
