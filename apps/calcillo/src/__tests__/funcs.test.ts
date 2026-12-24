// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type CodecCtx, formulaFromInput } from '../engine/codec'
import { Engine, type WorkbookInput } from '../engine/engine'
import { CONTROL_FUNCS } from '../engine/eval'
import { FUNCS } from '../engine/funcs/index'
import { XLFN } from '../io/xlfn'
import { parseCellA1 } from '../model/a1'
import { RankMap } from '../model/axis'
import type { CellInput } from '../model/cell'
import {
	type CellKey,
	type ColId,
	cellKey,
	type RowId,
	toColId,
	toRowId,
	toSheetId
} from '../model/ids'
import type { NamedRange } from '../model/records'

const S1 = toSheetId('sheet1_00000')
const pad = (i: number, n: number) => String(i).padStart(n, '0')
const ROWS: RowId[] = Array.from({ length: 10 }, (_, i) => toRowId(`aro${pad(i, 6)}`))
const COLS: ColId[] = Array.from({ length: 6 }, (_, i) => toColId(`a${pad(i, 4)}`))
const OUT = 'F10'

/** Evaluates `formula` in F10 of a 10×6 sheet holding `cells` */
function calc(formula: string, cells: Record<string, string | number | boolean> = {}, now = 0) {
	const map = new Map<CellKey, CellInput>()
	const axes = { rows: new RankMap(ROWS), cols: new RankMap(COLS) }
	const ctx: CodecCtx = {
		sheetId: S1,
		sheets: new Map([[S1, 'Sheet1']]),
		axes: new Map([[S1, axes]]),
		names: new Map()
	}
	const key = (a1: string) => {
		const p = parseCellA1(a1)
		if (!p) throw new Error(a1)
		return cellKey(ROWS[p.row], COLS[p.col])
	}
	for (const [a1, v] of Object.entries({ ...cells, [OUT]: formula })) {
		if (typeof v === 'string' && v.startsWith('=')) {
			const r = formulaFromInput(v, ctx)
			if ('error' in r) throw new Error(r.error)
			map.set(key(a1), { f: r.f })
		} else map.set(key(a1), { v } as CellInput)
	}
	const book: WorkbookInput = {
		sheetIds: () => [S1],
		sheetName: () => 'Sheet1',
		axes: () => axes,
		cells: () => map,
		input: (_s, k) => map.get(k),
		names: () => new Map<never, NamedRange>()
	}
	const engine = new Engine({ now: () => now, random: () => 0.5 })
	engine.load(book)
	engine.recalc()
	const p = parseCellA1(OUT) as { row: number; col: number }
	return engine.value(S1, ROWS[p.row], COLS[p.col])
}

const err = (code: string) => ({ err: code })

describe('function registry', () => {
	it('unknown function → #NAME?', () => {
		expect(calc('=NOPE(1)')).toEqual(err('#NAME?'))
	})
})

describe('math', () => {
	it('SUM skips text and booleans in a range, but not a text argument', () => {
		expect(calc('=SUM(A1:A4)', { A1: 1, A2: 2, A3: 'x', A4: true })).toBe(3)
		expect(calc('=SUM("x")')).toEqual(err('#VALUE!'))
	})
	it('RANDBETWEEN uses the random source', () => {
		expect(calc('=RANDBETWEEN(1,10)')).toBe(6)
	})
})

describe('rounding is decimal, not binary', () => {
	it.each([
		['FLOOR(0.6,0.2)', 0.6],
		['FLOOR(-2.5,2)', -4],
		['FLOOR(1,0)', err('#DIV/0!')],
		['FLOOR(1,-1)', err('#NUM!')],
		['CEILING(0.3,0.1)', 0.3],
		['CEILING(1,0)', 0],
		['CEILING(1,-1)', err('#NUM!')],
		['INT(LOG10(1000))', 3],
		['LOG(1000,10)', 3],
		['ROUND(0.000000123456,9)', 1.23e-7],
		['ROUND(1234,-2)', 1200],
		['ROUND(1.5,400)', 1.5],
		['TRUNC(4.35,2)', 4.35],
		['FIXED(0.000000123456,9)', '0.000000123']
	])('%s', (f, want) => {
		expect(calc(`=${f}`)).toEqual(want)
	})
	it('multiples of 0.01 stay', () => {
		const bad: number[] = []
		for (let i = 0; i < 2000; i++) {
			const n = i / 100
			if (calc(`=FLOOR(${n},0.01)`) !== n || calc(`=CEILING(${n},0.01)`) !== n) bad.push(n)
		}
		expect(bad).toEqual([])
	})
})

describe('stats', () => {
	const cells = { A1: 1, A2: 5, A3: 3, A4: 'a', B1: 'x', B2: 'y', B3: 'x', B4: 'x' }
	it('conditional', () => {
		expect(calc('=COUNTIF(A1:A4,">2")', cells)).toBe(2)
		expect(calc('=SUMIF(B1:B3,"x",A1:A3)', cells)).toBe(4)
		expect(calc('=SUMIF(B1:B3,"x",A1)', cells)).toBe(4)
		expect(calc('=SUMIFS(A1:A3,B1:B3,"x",A1:A3,">1")', cells)).toBe(3)
		expect(calc('=COUNTIFS(B1:B4,"x",A1:A4,"<>3")', cells)).toBe(2)
		expect(calc('=AVERAGEIF(B1:B3,"?",A1:A3)', cells)).toBe(3)
	})
	it('a numeric criterion also equals digits stored as text', () => {
		const codes = { A1: '0123', A2: '0123', A3: '123', B1: 1, B2: 2, B3: 4 }
		expect(calc('=COUNTIF(A1:A3,A1)', codes)).toBe(3)
		expect(calc('=SUMIF(A1:A3,A1,B1:B3)', codes)).toBe(7)
		expect(calc('=COUNTIF(A1:A3,"<>0123")', codes)).toBe(0)
		const mixed = { A1: '5', A2: 5, A3: 'x', A4: 0 }
		expect(calc('=COUNTIF(A1:A5,5)', mixed)).toBe(2)
		expect(calc('=COUNTIF(A1:A5,"<>5")', mixed)).toBe(3)
		expect(calc('=COUNTIF(A1:A5,">1")', mixed)).toBe(1) // only the number
		expect(calc('=COUNTIF(A1:A5,0)', mixed)).toBe(1) // not the blank
	})
	it('an empty criterion cell counts as 0', () => {
		expect(calc('=COUNTIF(A1:A3,D1)')).toBe(0)
		expect(calc('=COUNTIF(A1:A3,D1)', { A2: 0 })).toBe(1)
		expect(calc('=COUNTIF(A1:A3,"")', { A2: 0 })).toBe(2)
		expect(calc('=SUMIF(A1:A3,D1,B1:B3)', { A2: 0, B1: 1, B2: 2, B3: 4 })).toBe(2)
	})
})

describe('logic', () => {
	it('compares numbers at 15 significant digits, like Excel', () => {
		expect(calc('=0.1+0.2=0.3')).toBe(true)
		expect(calc('=1=1.0000001')).toBe(false)
	})
})

describe('arrays in scalar arguments', () => {
	const cells = { A1: -1, A2: 5, A3: 7 }

	it('are taken element by element', () => {
		expect(calc('=SUM(IF(A1:A3>0,A1:A3,0))', cells)).toBe(12)
		expect(calc('=SUM(IF(A1:A3>0,A1:A3))', cells)).toBe(12)
		expect(calc('=SUMPRODUCT(ROUND(A1:A3,0))', cells)).toBe(11)
		expect(calc('=SUMPRODUCT(--ISNUMBER(A1:A3))', cells)).toBe(3)
		expect(calc('=SUM(LARGE(A1:A3,{1,2}))', cells)).toBe(12)
		// a column by a row
		expect(calc('=SUM(ROUND(A1:A3,{0,0}))', cells)).toBe(22)
		expect(calc('=ROUND(A1:A3,0)', cells)).toBe(-1)
	})

	it('keep errors per element, and leave a branch nobody takes alone', () => {
		expect(calc('=COUNT(IF({1,0,1},1,NA()))')).toBe(2)
		expect(calc('=SUM(IF({1,1},2,NA()))')).toBe(4)
	})

	it('are charged by area', () => {
		const wide = 'OFFSET(A1,0,0,1,100000)'
		expect(calc(`=SUM(MOD(OFFSET(A1,0,0,100000,1),${wide}))`)).toEqual(err('#VALUE!'))
	})
})

describe('lookup', () => {
	const cells = { A1: 'a', A2: 'b', A3: 'c', B1: 10, B2: 20, B3: 30 }
	it('MATCH ignores case', () => {
		expect(calc('=MATCH("C",A1:A3,0)', cells)).toBe(3)
		const mixed = { A1: 'Ant', A2: 'bEE', A3: 'Cow' }
		expect(calc('=MATCH("BeE",A1:A3,0)', mixed)).toBe(2)
		expect(calc('=MATCH("BEF",A1:A3)', mixed)).toBe(2)
		expect(calc('=XLOOKUP("BEF",A1:A3,A1:A3,"none",-1)', mixed)).toBe('bEE')
		expect(calc('=XLOOKUP("BEF",A1:A3,A1:A3,"none",1)', mixed)).toBe('Cow')
	})
	it('XLOOKUP with one key takes the direction of the return range', () => {
		const one = { A1: 'k', B1: 1, C1: 2, D1: 3, B2: 10, B3: 100 }
		expect(calc('=XLOOKUP("k",A1,B1:D1)', one)).toBe(1)
		expect(calc('=SUM(XLOOKUP("k",A1,B1:D1))', one)).toBe(6)
		expect(calc('=SUM(XLOOKUP("k",A1,B1:B3))', one)).toBe(111)
		expect(calc('=XLOOKUP("k",A1,C1)', one)).toBe(2)
		expect(calc('=XLOOKUP("k",A1,B1:C3)', one)).toEqual(err('#VALUE!'))
	})
	it('references', () => {
		expect(calc('=INDEX(A1:B3,2,2)', cells)).toBe(20)
		expect(calc('=SUM(B1:INDEX(B1:B3,2))', cells)).toBe(30)
		// past the last of the 10 rows / 6 columns a whole line is blank
		expect(calc('=INDEX(A:A,3)', cells)).toBe('c')
		expect(calc('=ISBLANK(INDEX(A:A,150))', cells)).toBe(true)
		expect(calc('=ISBLANK(INDEX(1:1,30))', cells)).toBe(true)
		expect(calc('=INDEX(A:A,1048577)', cells)).toEqual(err('#REF!'))
		expect(calc('=INDEX(A:A,1,2)', cells)).toEqual(err('#REF!'))
		expect(calc('=INDEX(1:1,16385)', cells)).toEqual(err('#REF!'))
		expect(calc('=INDEX(A1:A10,150)', cells)).toEqual(err('#REF!'))
		expect(calc('=SUM(OFFSET(B1,1,0,2,1))', cells)).toBe(50)
		expect(calc('=SUM(OFFSET(B3,0,0,-2,1))', cells)).toBe(50)
		expect(calc('=OFFSET(B1,0,0,-2,1)', cells)).toEqual(err('#REF!'))
		// A huge range is charged against the step budget before it is allocated
		expect(calc('=SUM(OFFSET(B1,0,0,100000000,1))', cells)).toEqual(err('#VALUE!'))
		expect(calc('=SUM(INDIRECT("B2:B99999999"))', cells)).toEqual(err('#VALUE!'))
		// full height: the whole column, as when typed
		expect(calc('=SUM(INDIRECT("B1:B1048576"))=SUM(B:B)', cells)).toBe(true)
		expect(calc('=INDIRECT("B"&2)', cells)).toBe(20)
		expect(calc('=INDIRECT("Z1")')).toBe(0)
		expect(calc('=ROW(B3)+COLUMN(B3)')).toBe(5)
		expect(calc('=ADDRESS(2,3,4,TRUE,"My Sheet")')).toBe("'My Sheet'!C2")
	})
})

describe('blank lookup value', () => {
	const cells = { A2: 0, B1: 'blank', B2: 'zero', D1: 1, D2: 2 }
	it.each([
		'=VLOOKUP(E1,A1:B3,2,FALSE)',
		'=VLOOKUP(E1,A1:B3,2)',
		'=HLOOKUP(E1,C1:D2,2,FALSE)',
		'=HLOOKUP(E1,C1:D2,2)',
		'=LOOKUP(E1,A1:A3,B1:B3)',
		'=MATCH(E1,A1:A3,0)',
		'=MATCH(E1,A1:A3)'
	])('%s is #N/A', (f) => {
		expect(calc(f, cells)).toEqual(err('#N/A'))
	})
	it('XLOOKUP still finds the blank', () => {
		expect(calc('=XLOOKUP(E1,A1:A3,B1:B3)', cells)).toBe('blank')
	})
})

describe('text', () => {
	it('TEXTJOIN skips a blank cell', () => {
		expect(calc('=TEXTJOIN("-",TRUE,A1:A3)', { A1: 'a', A3: 'c' })).toBe('a-c')
	})
	it('TEXT takes a pattern as long as in Excel', () => {
		const pattern = (n: number) => ({ A1: `0"${'x'.repeat(n - 3)}"` })
		expect(calc('=TEXT(5,A1)', pattern(255))).toBe(`5${'x'.repeat(252)}`)
		expect(calc('=TEXT(5,A1)', pattern(256))).toEqual(err('#VALUE!'))
	})
	it('VALUE reads grouped and decimal numbers', () => {
		expect(calc('=VALUE("1,000")+VALUE("2.5")')).toBe(1002.5)
	})
})

describe('date', () => {
	it('counts days from 1900 and reads the clock', () => {
		expect(calc('=DATE(1900,3,1)')).toBe(61)
		expect(calc('=DATE(9999,12,31)')).toBe(2_958_465)
		expect(calc('=DATE(9999,12,32)')).toEqual({ err: '#NUM!' })
		expect(calc('=DATE(2020,1E9,1)')).toEqual({ err: '#NUM!' })
		const ms = new Date(2023, 2, 15, 12).getTime()
		expect(calc('=TODAY()', {}, ms)).toBe(45000)
		expect(calc('=NOW()', {}, ms)).toBe(45000.5)
	})
})

describe('added functions (values are covered by the conformance corpus)', () => {
	it('pairs ranges by row and drops half-empty pairs', () => {
		const cells = { A1: 1, A2: 2, A3: 3, A4: 'x', B1: 2, B3: 6, B4: 8 }
		expect(calc('=SLOPE(B1:B4,A1:A4)', cells)).toBe(2)
		expect(calc('=SUMXMY2(A1:A4,B1:B4)', cells)).toBe(10)
		expect(calc('=CORREL(A1:A4,B1:B3)', cells)).toEqual(err('#N/A'))
		expect(calc('=CORREL(A1:A3,B1:B3)', { ...cells, B2: '=1/0' })).toEqual(err('#DIV/0!'))
		// XNPV does not skip: its blank date is an error
		expect(calc('=XNPV(0.1,A1:A3,B1:B3)', cells)).toEqual(err('#VALUE!'))
	})
	it('reads cells, not only values', () => {
		const cells = { A1: '=1+1', A2: 2, A3: '=SUBTOTAL(9,A1:A2)', A4: '="SUBTOTAL("' }
		expect(calc('=ISFORMULA(A1)', cells)).toBe(true)
		expect(calc('=ISFORMULA(A2)', cells)).toBe(false)
		expect(calc('=ISFORMULA(1)')).toEqual(err('#VALUE!'))
		expect(calc('=SUBTOTAL(9,A1:A3)', cells)).toBe(4)
		expect(calc('=SUBTOTAL(3,A1:A4)', cells)).toBe(3)
	})
	it('iterative rates converge, or say they do not', () => {
		const flows = { A1: -100, A2: 60, A3: 60 }
		const irr = calc('=IRR(A1:A3)', flows) as number
		expect(-100 + 60 / (1 + irr) + 60 / (1 + irr) ** 2).toBeCloseTo(0, 8)
		expect(calc('=IRR(A1:A3,5)', flows)).toBeCloseTo(irr, 9)
		expect(calc('=IRR(A2:A3)', flows)).toEqual(err('#NUM!'))
	})
	it('replaces formulajs where it differs from Excel', () => {
		const cells = { A1: 5, A2: 1, A3: 3 }
		expect(calc('=0^0')).toEqual(err('#NUM!'))
		expect(calc('=0^-1')).toEqual(err('#DIV/0!'))
		expect(calc('=SMALL(A1:A3,0)', cells)).toEqual(err('#NUM!'))
		expect(calc('=PROPER("o\'neil ÁRVÍZ")')).toBe("O'Neil Árvíz")
		expect(calc('=REPT("ab",1E9)')).toEqual(err('#VALUE!'))
	})
	it('huge arguments return at once', () => {
		expect(calc('=FACT(1E15)')).toEqual(err('#NUM!'))
		expect(calc('=COMBIN(1E15,5E14)')).toEqual(err('#NUM!'))
		expect(calc('=WORKDAY(1,1E15)')).toEqual(err('#NUM!'))
		expect(calc('=DB(1000,1,1E15,1E14)')).toBe(0)
	})
})

describe('financial', () => {
	it('any non-zero PMT type means due at the start', () => {
		expect(calc('=PMT(0.01,12,1000,0,2)')).toBe(calc('=PMT(0.01,12,1000,0,1)'))
	})
})

describe('wildcards', () => {
	it('SEARCH does not backtrack', () => {
		const t0 = performance.now()
		expect(calc('=SEARCH("*a*a*b",REPT("a",32767))')).toEqual(err('#VALUE!'))
		expect(performance.now() - t0).toBeLessThan(2000)
	})

	it.each([
		['=SEARCH("b?d","abcd")', 2],
		['=SEARCH("~*","a*b")', 2],
		['=SEARCH("~?","ab?")', 3],
		['=SEARCH("*c","abcd")', 1],
		['=SEARCH("B*","abcd")', 2],
		['=SEARCH("b*d","abcbxd")', 2],
		['=SEARCH("ß","İSSß")', 4],
		['=SEARCH("x*a","abc")', err('#VALUE!')],
		['=SEARCH(REPT("a",256),REPT("a",300))', err('#VALUE!')]
	])('%s', (f, want) => {
		expect(calc(f)).toEqual(want)
	})

	it.each([
		['a*a', 2], // not the single "a"
		['*A', 4],
		['b*', 2],
		['b?d', 1],
		['*~**', 1],
		['*', 7],
		['???', 3],
		['a', 1],
		['*a*b*a*', 1]
	])('COUNTIF %s', (pattern, n) => {
		const cells = { A1: 'a', A2: 'aa', A3: 'aba', A4: 'bcd', A5: 'x*y', A6: 'B', A7: 'zA' }
		expect(calc(`=COUNTIF(A1:A8,"${pattern}")`, cells)).toBe(n)
	})

	it('MATCH takes the first whole-text match', () => {
		const cells = { A1: 'a', A2: 'xaa', A3: 'AxA' }
		expect(calc('=MATCH("a*a",A1:A3,0)', cells)).toBe(3)
		expect(calc('=MATCH("a*a",A1:A2,0)', cells)).toEqual(err('#N/A'))
	})
})

describe('NETWORKDAYS', () => {
	it('matches a day-by-day count', () => {
		// serial 1 is a Sunday (Excel's 1900 calendar)
		const weekend = (d: number) => d % 7 <= 1
		const hol = [45000, 45001, 45001, 45003, 45020, 46000] // a duplicate and a Saturday
		const cells = Object.fromEntries(hol.map((h, i) => [`A${i + 1}`, h]))
		for (let i = 0; i < 300; i++) {
			const s = 44990 + (i % 17)
			const e = s + ((i * 7) % 61) - 25
			let n = 0
			for (let d = Math.min(s, e); d <= Math.max(s, e); d++)
				if (!weekend(d) && !hol.includes(d)) n++
			const want = s <= e || n === 0 ? n : -n
			expect([s, e, calc(`=NETWORKDAYS(${s},${e},A1:A6)`, cells)]).toEqual([s, e, want])
		}
	})

	it('rejects dates outside the calendar', () => {
		expect(calc('=NETWORKDAYS(0,1E12)')).toEqual(err('#NUM!'))
		expect(calc('=NETWORKDAYS(-1,5)')).toEqual(err('#NUM!'))
		expect(calc('=NETWORKDAYS(1,2958465)')).toBe(2113190)
	})
})

describe('date criteria', () => {
	// 45292 = 2024-01-01
	const cells = { A1: 45291, A2: 45292, A3: 45300, A4: '1/1/2024', A5: 'x' }

	it('compares numbers with a date written as text', () => {
		expect(calc('=COUNTIF(A1:A5,">=1/1/2024")', cells)).toBe(2)
		expect(calc('=COUNTIF(A1:A5,"<1/1/2024")', cells)).toBe(1)
		expect(calc('=SUMIF(A1:A3,">1/1/2024")', cells)).toBe(45300)
	})

	it('still matches a text cell with the same text', () => {
		expect(calc('=COUNTIF(A1:A5,"1/1/2024")', cells)).toBe(2) // the date and the text
		expect(calc('=COUNTIF(A1:A5,"<>1/1/2024")', cells)).toBe(3)
		expect(calc('=COUNTIF(A1:A2,"1/2")', { A1: '1/2', A2: 5 })).toBe(1)
	})
})

describe('text length limit', () => {
	const cells = { A1: 'x'.repeat(30_000), A2: 'x'.repeat(2767), A3: 'x' }
	it('gives #VALUE! above the longest cell text', () => {
		const tooLong = err('#VALUE!')
		expect(calc('=SUBSTITUTE(A1,"x","yy")', cells)).toEqual(tooLong)
		expect(calc('=CONCAT(A1:A3)', cells)).toEqual(tooLong)
		expect(calc('=CONCATENATE(A1,A2,A3)', cells)).toEqual(tooLong)
		expect(calc('=TEXTJOIN(",",TRUE,A1:A2)', cells)).toEqual(tooLong)
		expect(calc('=UPPER(A1)&A2&A3', cells)).toEqual(tooLong)
		expect(calc('=LEN(SUBSTITUTE(A1,"x","y"))', cells)).toBe(30_000)
		expect(calc('=LEN(CONCAT(A1:A2))', cells)).toBe(32_767)
	})
	it('applies to every call result', () => {
		expect(calc('=REPLACE(A1,1,0,A1)', cells)).toEqual(err('#VALUE!'))
		expect(calc('=SUBSTITUTE(A1,"x",A1,1)', cells)).toEqual(err('#VALUE!'))
	})
})

/** Functions Excel 2007 has, which need no prefix in a file. A new function goes here or in `XLFN` */
const EXCEL_2007 =
	'ABS ACOS ADDRESS AND ASIN ATAN ATAN2 AVEDEV AVERAGE AVERAGEA AVERAGEIF AVERAGEIFS ' +
	'CEILING CHAR CHOOSE CLEAN CODE COLUMN COLUMNS COMBIN CONCATENATE CONFIDENCE CORREL COS ' +
	'COSH COUNT COUNTA COUNTBLANK COUNTIF COUNTIFS COVAR CUMIPMT CUMPRINC DATE DATEDIF ' +
	'DATEVALUE DAY DAYS360 DB DDB DEGREES DEVSQ DOLLAR EDATE EFFECT EOMONTH ERROR.TYPE EVEN ' +
	'EXACT EXP FACT FALSE FIND FIXED FLOOR FORECAST FV GCD GEOMEAN HARMEAN HLOOKUP HOUR IF ' +
	'IFERROR INDEX INDIRECT INT INTERCEPT IPMT IRR ISBLANK ISERR ISERROR ISEVEN ISLOGICAL ' +
	'ISNA ISNONTEXT ISNUMBER ISODD ISTEXT KURT LARGE LCM LEFT LEN LN LOG LOG10 LOOKUP LOWER ' +
	'MATCH MAX MAXA MEDIAN MID MIN MINA MINUTE MIRR MOD MODE MONTH MROUND N NA NETWORKDAYS ' +
	'NOMINAL NORMDIST NORMINV NORMSDIST NORMSINV NOT NOW NPER NPV ODD OFFSET OR PEARSON ' +
	'PERCENTILE PERCENTRANK PERMUT PI PMT POWER PPMT PRODUCT PROPER PV QUARTILE QUOTIENT ' +
	'RADIANS RAND RANDBETWEEN RANK RATE REPLACE REPT RIGHT ROMAN ROUND ROUNDDOWN ROUNDUP ' +
	'ROW ROWS RSQ SEARCH SECOND SIGN SIN SINH SKEW SLN SLOPE SMALL SQRT STANDARDIZE STDEV ' +
	'STDEVP SUBSTITUTE SUBTOTAL SUM SUMIF SUMIFS SUMPRODUCT SUMSQ SUMX2MY2 SUMX2PY2 SUMXMY2 ' +
	'SYD T TAN TANH TEXT TIME TIMEVALUE TODAY TRIM TRIMMEAN TRUE TRUNC TYPE UPPER VALUE VAR ' +
	'VARP VLOOKUP WEEKDAY WEEKNUM WORKDAY XIRR XNPV YEAR YEARFRAC'

it('every function is classified as of Excel 2007 or newer', () => {
	const ours = new Set([...Object.keys(FUNCS), ...Object.keys(CONTROL_FUNCS)])
	const listed = [...EXCEL_2007.split(' '), ...XLFN.split(' ')]
	expect(listed.sort()).toEqual([...ours].sort())
})

// vim: ts=4
