// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	colToLetters,
	formatCellA1,
	formatRangeA1,
	lettersToCol,
	parseCellA1,
	quoteSheetName,
	unquoteSheetName
} from '../model/a1'
import { materializeCount, movedRank, RankMap } from '../model/axis'
import { plainText } from '../model/cell'
import {
	cellKey,
	generateColId,
	generateNameId,
	generateRowId,
	generateRuleId,
	generateSheetId,
	isValidColId,
	isValidNameId,
	isValidRowId,
	isValidSheetId,
	splitCellKey,
	toColId,
	toNameId,
	toRowId,
	toSheetId
} from '../model/ids'
import {
	idRangeToRank,
	intersectRanges,
	iterateRange,
	normalizeRange,
	rangeContains,
	rankRangeToId
} from '../model/range'
import { canonicalStyle, mergeStyle, styleId } from '../model/style'
import { formatRefToken, parseRefToken, type RefToken } from '../model/token'

const R1 = toRowId('k3Hx9a01Z')
const R2 = toRowId('p0Lm_2zQ8')
const C1 = toColId('Q2f_9')
const C2 = toColId('Zz-01')
const S1 = toSheetId('Ab12Cd34Ef56')

describe('ids', () => {
	it('generates valid ids', () => {
		expect(isValidRowId(generateRowId())).toBe(true)
		expect(isValidColId(generateColId())).toBe(true)
		expect(isValidSheetId(generateSheetId())).toBe(true)
		expect(isValidNameId(generateNameId())).toBe(true)
		expect(generateRuleId()).toMatch(/^[A-Za-z0-9_-]{12}$/)
	})

	it('splits cell keys by position even with _ in ids', () => {
		const key = cellKey(toRowId('a_b_c_d_e'), toColId('_x_y_'))
		expect(splitCellKey(key)).toEqual({ row: 'a_b_c_d_e', col: '_x_y_' })
	})
})

describe('axis', () => {
	it('maps ids to ranks and back', () => {
		const m = new RankMap([R1, R2])
		expect(m.length).toBe(2)
		expect(m.rankOf(R2)).toBe(1)
		expect(m.rankOf(toRowId('missing00'))).toBe(-1)
		expect(m.idAt(0)).toBe(R1)
		expect(m.idAt(5)).toBeUndefined()
	})

	it('grow indexes what was pushed to the array', () => {
		const ids = [R1]
		const m = new RankMap(ids)
		const N1 = toRowId('n3w_r0w_0')
		ids.push(R2, R1, N1) // a duplicate keeps its first rank
		m.grow()
		const fresh = new RankMap(ids)
		expect(m.length).toBe(fresh.length)
		for (const id of ids) expect(m.rankOf(id)).toBe(fresh.rankOf(id))
		for (let i = 0; i <= ids.length; i++) expect(m.idAt(i)).toBe(fresh.idAt(i))
		expect([m.rankOf(R1), m.rankOf(N1)]).toEqual([0, 3])
	})

	it('counts tail ids to materialize', () => {
		expect(materializeCount(100, 50)).toBe(0)
		expect(materializeCount(100, 100)).toBe(1)
		expect(materializeCount(100, 104)).toBe(5)
	})

	it('moves an id rank by its id and a tail rank with the last line left', () => {
		const N1 = toRowId('n3w_r0w_0')
		const N2 = toRowId('n3w_r0w_1')
		const before = new RankMap([R1, R2])
		const after = new RankMap([N1, R1, R2])
		expect(movedRank(before, after, 1)).toBe(2)
		expect(movedRank(before, after, 5)).toBe(6)
		expect(movedRank(after, before, 0)).toBe(-1)
		// appended lines do not shift the tail
		expect(movedRank(before, new RankMap([R1, R2, N1]), 5)).toBe(5)
		expect(movedRank(before, new RankMap([N1, R1, R2, N2]), 5)).toBe(6)
		// deleted ones do, the last ones too
		expect(movedRank(before, new RankMap([R1]), 5)).toBe(4)
		expect(movedRank(before, new RankMap([]), 5)).toBe(3)
	})
})

describe('range', () => {
	const r = normalizeRange({ r0: 3, c0: 4, r1: 1, c1: 2 })

	it('normalizes, contains, intersects, iterates', () => {
		expect(r).toEqual({ r0: 1, c0: 2, r1: 3, c1: 4 })
		expect(rangeContains(r, 2, 3)).toBe(true)
		expect(rangeContains(r, 0, 3)).toBe(false)
		expect(intersectRanges(r, { r0: 3, c0: 0, r1: 9, c1: 2 })).toEqual({
			r0: 3,
			c0: 2,
			r1: 3,
			c1: 2
		})
		expect(intersectRanges(r, { r0: 5, c0: 0, r1: 9, c1: 9 })).toBeNull()
		expect([...iterateRange({ r0: 0, c0: 0, r1: 1, c1: 1 })]).toEqual([
			[0, 0],
			[0, 1],
			[1, 0],
			[1, 1]
		])
	})

	it('converts id ranges to rank ranges and back', () => {
		const rows = new RankMap([R1, R2])
		const cols = new RankMap([C1, C2])
		const id = { sheet: S1, r0: R2, c0: C2, r1: R1, c1: C1 }
		expect(idRangeToRank(id, rows, cols)).toEqual({ r0: 0, c0: 0, r1: 1, c1: 1 })
		expect(idRangeToRank({ ...id, r0: toRowId('gone00000') }, rows, cols)).toBeNull()
		expect(rankRangeToId(S1, { r0: 0, c0: 0, r1: 1, c1: 1 }, rows, cols)).toEqual({
			sheet: S1,
			r0: R1,
			c0: C1,
			r1: R2,
			c1: C2
		})
		expect(rankRangeToId(S1, { r0: 0, c0: 0, r1: 2, c1: 1 }, rows, cols)).toBeNull()
	})
})

describe('a1', () => {
	it('converts columns', () => {
		for (const [n, s] of [
			[0, 'A'],
			[25, 'Z'],
			[26, 'AA'],
			[701, 'ZZ'],
			[702, 'AAA'],
			[16383, 'XFD']
		] as const) {
			expect(colToLetters(n)).toBe(s)
			expect(lettersToCol(s)).toBe(n)
		}
		expect(lettersToCol('A1')).toBe(-1)
	})

	it('parses and formats cells', () => {
		expect(parseCellA1('$B$2')).toEqual({ row: 1, col: 1, absRow: true, absCol: true })
		expect(parseCellA1('c10')).toEqual({ row: 9, col: 2, absRow: false, absCol: false })
		expect(parseCellA1('A0')).toBeNull()
		expect(parseCellA1('ABCD1')).toBeNull()
		expect(formatCellA1({ row: 1, col: 1, absRow: true, absCol: false })).toBe('B$2')
		expect(formatRangeA1({ r0: 0, c0: 0, r1: 1, c1: 2 })).toBe('A1:C2')
		expect(formatRangeA1({ r0: 0, c0: 0, r1: 0, c1: 0 }, "Bob's sheet")).toBe(
			"'Bob''s sheet'!A1"
		)
	})

	it('quotes sheet names only when needed', () => {
		expect(quoteSheetName('Sheet1')).toBe('Sheet1')
		expect(quoteSheetName('A1')).toBe("'A1'")
		expect(quoteSheetName('My Sheet')).toBe("'My Sheet'")
		expect(unquoteSheetName("'Bob''s'")).toBe("Bob's")
		expect(unquoteSheetName('Sheet1')).toBe('Sheet1')
	})
})

describe('token', () => {
	const tokens: RefToken[] = [
		{ kind: 'cell', row: R1, col: C1, absRow: false, absCol: true },
		{ kind: 'cell', sheet: S1, row: R1, col: C1, absRow: true, absCol: true },
		{ kind: 'row', row: R2, abs: false },
		{ kind: 'col', sheet: S1, col: C2, abs: true },
		{ kind: 'name', name: toNameId('NmAbc123_-xy') },
		{ kind: 'text', text: '[ext.xlsx]Sheet!A1 \\ ⟧ "q"' }
	]

	it('round-trips every form', () => {
		for (const t of tokens) expect(parseRefToken(formatRefToken(t))).toEqual(t)
		expect(formatRefToken(tokens[1])).toBe(`⟦s:${S1},R:${R1},C:${C1}⟧`)
	})

	it('rejects malformed tokens', () => {
		expect(parseRefToken('⟦r:short,c:Q2f_9⟧')).toBeNull()
		expect(parseRefToken(`⟦s:bad,r:${R1},c:${C1}⟧`)).toBeNull()
		expect(parseRefToken(`r:${R1},c:${C1}`)).toBeNull()
	})
})

describe('cell', () => {
	it('derives plain text', () => {
		expect(plainText({ v: 42 })).toBe('42')
		expect(plainText({ v: true, t: 'b' })).toBe('TRUE')
		expect(plainText({ f: '=1+1' })).toBe('')
		expect(plainText({ rt: [{ insert: 'Hi ' }, { insert: {} }, { insert: 'there' }] })).toBe(
			'Hi there'
		)
	})
})

describe('style', () => {
	it('hashes canonically', () => {
		const a = styleId({ bold: true, fill: '#f00', borders: { t: { style: 'thin' } } })
		const b = styleId({
			borders: { t: { style: 'thin' } },
			italic: false,
			fill: '#f00',
			bold: true
		})
		expect(a).toBe(b)
		expect(a).not.toBe(styleId({ bold: true }))
		expect(canonicalStyle({ bold: false, borders: {} })).toEqual({})
	})

	it('merges patches, null clears', () => {
		const base = { bold: true, fill: '#f00', borders: { t: { style: 'thin' as const } } }
		expect(
			mergeStyle(base, { fill: null, italic: true, borders: { b: { style: 'double' } } })
		).toEqual({
			bold: true,
			italic: true,
			borders: { b: { style: 'double' }, t: { style: 'thin' } }
		})
		expect(mergeStyle(base, { borders: { t: null } })).toEqual({ bold: true, fill: '#f00' })
	})
})
