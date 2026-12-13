// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type ExcelJS from 'exceljs'

import { columnLetter, readSheet, XLSX_MAX_COLS, XLSX_MAX_ROWS } from '../render/xlsx.js'

function fakeSheet(rowCount: number, columnCount: number): ExcelJS.Worksheet {
	return {
		name: 'S1',
		rowCount,
		columnCount,
		getRow: (r: number) => ({ getCell: (c: number) => ({ text: `${r}:${c}` }) })
	} as unknown as ExcelJS.Worksheet
}

describe('columnLetter', () => {
	it.each([
		[1, 'A'],
		[26, 'Z'],
		[27, 'AA'],
		[702, 'ZZ'],
		[703, 'AAA']
	])('%i → %s', (n, s) => {
		expect(columnLetter(n)).toBe(s)
	})
})

describe('readSheet', () => {
	it('prefixes a row-number column and letters the header', () => {
		const s = readSheet(fakeSheet(2, 2))
		expect(s.name).toBe('S1')
		expect(s.columns).toEqual(['#', 'A', 'B'])
		expect(s.rows).toEqual([
			['1', '1:1', '1:2'],
			['2', '2:1', '2:2']
		])
		expect(s.truncated).toBe(false)
	})

	it('caps rows and columns and flags truncation', () => {
		const s = readSheet(fakeSheet(XLSX_MAX_ROWS + 1, XLSX_MAX_COLS + 1))
		expect(s.rows).toHaveLength(XLSX_MAX_ROWS)
		expect(s.columns).toHaveLength(XLSX_MAX_COLS + 1)
		expect(s.truncated).toBe(true)
	})
})

// vim: ts=4
