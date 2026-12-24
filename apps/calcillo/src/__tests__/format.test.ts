// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { parseInput } from '../format/input'
import { defaultFormatFor, editDate, formatColor, formatValue } from '../format/numfmt'

describe('formatValue', () => {
	it.each([
		['#,##0.00', 1234.5, 'en', '1,234.50'],
		['#,##0.00', 1234.5, 'hu', '1 234,50'],
		['0%', 0.125, 'en', '13%'],
		['General', 1.5, 'en', '1.5'],
		['General', 1.5, 'hu', '1,5'],
		['General', true, 'en', 'TRUE'],
		['General', true, 'hu', 'IGAZ'],
		['m/d/yyyy', 45356, 'en', '3/5/2024'],
		['yyyy.mm.dd', 45356, 'hu', '2024.03.05']
	])('%s %p (%s) → %s', (pattern, value, locale, out) => {
		expect(formatValue(pattern, value, locale)).toBe(out)
	})

	it('throws on an invalid pattern', () => {
		expect(() => formatValue('0;0;0;0;0', 1, 'en')).toThrow()
	})
})

describe('formatColor', () => {
	it('picks the section colour', () => {
		expect(formatColor('0;[Red]-0', -1)).toBe('red')
		expect(formatColor('0;[Red]-0', 1)).toBeUndefined()
		expect(formatColor('[Color 3]0', 1)).toBe('#FF0000')
	})
})

describe('defaultFormatFor', () => {
	it('gives the locale short date for dates, General otherwise', () => {
		expect(defaultFormatFor('d', 'en')).toBe('m/d/yyyy')
		expect(defaultFormatFor('d', 'hu')).toBe('yyyy.mm.dd')
		expect(defaultFormatFor('n')).toBe('General')
	})
})

describe('parseInput', () => {
	it.each([
		['=SUM(A1:A2)', 'en', { formula: '=SUM(A1:A2)' }],
		['=', 'en', { v: '=' }],
		["'123", 'en', { v: '123' }],
		['', 'en', { v: '' }],
		['hello', 'en', { v: 'hello' }],
		['1.5', 'en', { v: 1.5 }],
		['1,5', 'en', { v: '1,5' }],
		['1,5', 'hu', { v: 1.5 }],
		['1,234.5', 'en', { v: 1234.5, numFmt: '#,##0.00' }],
		['12%', 'en', { v: 0.12, numFmt: '0%' }],
		['12,5%', 'hu', { v: 0.125, numFmt: '0.00%' }],
		['3/5/2024', 'en', { v: 45356, t: 'd', numFmt: 'm/d/yyyy' }],
		['2024.03.05', 'hu', { v: 45356, t: 'd', numFmt: 'yyyy.mm.dd' }],
		['10:30', 'en', { v: 0.4375, t: 'd', numFmt: 'h:mm' }],
		['TRUE', 'en', { v: true, t: 'b' }],
		['IGAZ', 'hu', { v: true, t: 'b' }]
	])('%p (%s)', (text, locale, out) => {
		expect(parseInput(text, locale)).toEqual(out)
	})
})

describe('editDate', () => {
	it.each([
		['en', 45366, '3/15/2024'],
		['en', 45366 + 14.5 / 24, '3/15/2024 14:30'],
		['hu', 45366 + 14.5 / 24 + 7 / 86400, '2024.03.15 14:30:07'],
		['hu', 0.4375, '10:30'],
		['en', 0, '0:00'],
		['en', 0.9999999, '23:59:59']
	])('%s: %p → %s', (locale, v, text) => {
		expect(editDate(v, locale)).toBe(text)
	})

	it.each(['en', 'hu'])('reads back to the second (%s)', (locale) => {
		for (const day of [0, 1, 59, 61, 45366, 73050]) {
			for (const sec of [0, 1, 59, 60, 3599, 45296, 86399]) {
				const v = day + sec / 86400
				const p = parseInput(editDate(v, locale), locale)
				if (!('v' in p) || typeof p.v !== 'number') throw new Error(`${v}: not a date`)
				expect(p.t).toBe('d')
				expect(Math.round(p.v * 86400)).toBe(Math.round(v * 86400))
			}
		}
	})
})

// vim: ts=4
