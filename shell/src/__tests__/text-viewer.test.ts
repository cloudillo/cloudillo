// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { guessDelimiter, parseCsv } from '../apps/viewer/TextViewer.js'

describe('parseCsv', () => {
	it.each<[string, string, string[][]]>([
		['quoted delimiter', 'a,"b,c"\n', [['a', 'b,c']]],
		['"" escape', '"say ""hi"""', [['say "hi"']]],
		['quoted newline', '"a\nb",c', [['a\nb', 'c']]],
		[
			'CRLF',
			'a,b\r\nc,d',
			[
				['a', 'b'],
				['c', 'd']
			]
		],
		['trailing newline', 'a,b\n', [['a', 'b']]],
		['empty string', '', []]
	])('%s', (_name, text, rows) => {
		expect(parseCsv(text, ',')).toEqual({ rows, truncated: false })
	})

	it('cuts off at maxRows', () => {
		expect(parseCsv('a\nb\nc\n', ',', 2)).toEqual({ rows: [['a'], ['b']], truncated: true })
		expect(parseCsv('a\nb\n', ',', 2)).toEqual({ rows: [['a'], ['b']], truncated: false })
	})
})

describe('guessDelimiter', () => {
	it.each([
		['a,b,c\n1,2,3', ','],
		['a\tb\tc\n1\t2\t3', '\t'],
		['a;b;c\n1;2;3', ';']
	])('%j → %j', (text, d) => {
		expect(guessDelimiter(text)).toBe(d)
	})
})

// vim: ts=4
