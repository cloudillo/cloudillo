/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Pasting HTML of other programs: `pasteData` needs a DOMParser

import * as Y from 'yjs'

import { ensureWorkbook, getSheet, readMerges, readSheetOrder } from '../crdt/doc'
import { mergeRankRange } from '../crdt/repair'
import { initialSelection } from '../grid/selection'
import { pasteData } from '../io/clipboard'
import type { ColId, RowId, SheetId } from '../model/ids'
import { createSheetSession, type SheetSession } from '../session/session'

let session: SheetSession | undefined
afterEach(() => {
	session?.dispose()
	session = undefined
})

/** Pastes at A1; the written block as display texts, and the style of a cell */
function paste(html: string, text?: string) {
	const yDoc = new Y.Doc()
	ensureWorkbook(yDoc, 'en')
	const sheet = readSheetOrder(yDoc)[0] as SheetId
	const s = createSheetSession(yDoc, {
		locale: 'en',
		schedule: (fn) => {
			fn()
			return () => {}
		}
	})
	session = s
	const g = pasteData(s, sheet, initialSelection(sheet), { html, text })
	if (g === 'past-end') throw new Error('does not fit')
	const cell = (r: number, c: number) => {
		const ax = s.axis(sheet)
		return s.display(sheet, ax?.rows.idAt(r) as RowId, ax?.cols.idAt(c) as ColId)
	}
	const texts = Array.from({ length: (g?.r1 ?? -1) + 1 }, (_, r) =>
		Array.from({ length: (g?.c1 ?? -1) + 1 }, (_, c) => cell(r, c).text)
	)
	const sh = getSheet(yDoc, sheet)
	const ax = s.axis(sheet)
	const merges =
		sh && ax ? readMerges(sh).map(([, m]) => mergeRankRange(m, ax.rows, ax.cols)) : []
	return { texts, merges, style: (r: number, c: number) => cell(r, c).style }
}

const TABLE =
	'<table><tr><td style="font-weight:bold">a</td><td>1</td></tr><tr><td>b</td><td>2</td></tr></table>'

describe('pasting foreign HTML', () => {
	it('text beside a table arrives too', () => {
		const { texts } = paste(`<p>Prices</p>${TABLE}`, 'Prices\n\na\t1\nb\t2')
		expect(texts).toEqual([
			['Prices', ''],
			['', ''],
			['a', '1'],
			['b', '2']
		])
	})

	it('two tables both arrive', () => {
		const { texts } = paste(TABLE + TABLE, 'a\t1\nb\t2\na\t1\nb\t2')
		expect(texts).toHaveLength(4)
		expect(texts[3]).toEqual(['b', '2'])
	})

	it('a single table keeps its styles', () => {
		const { texts, style } = paste(
			`<html><head><title>Page</title></head><body>\n<!--StartFragment-->${TABLE}\n</body></html>`,
			'a\t1\nb\t2'
		)
		expect(texts).toEqual([
			['a', '1'],
			['b', '2']
		])
		expect(style(0, 0)).toEqual({ bold: true })
	})

	it('so does a table of Google Sheets, with its style sheet beside it', () => {
		const { style } = paste(
			`<meta charset='utf-8'><google-sheets-html-origin><style type="text/css"><!--td {border: 1px solid #ccc;}--></style>${TABLE}</google-sheets-html-origin>`,
			'a\t1\nb\t2'
		)
		expect(style(0, 0)).toEqual({ bold: true })
	})

	it('a colspan is a merge and moves the cells after it', () => {
		const { texts, merges } = paste(
			'<table><tr><td colspan="2">X</td><td>Y</td></tr><tr><td>a</td><td>b</td><td>c</td></tr></table>'
		)
		expect(texts).toEqual([
			['X', '', 'Y'],
			['a', 'b', 'c']
		])
		expect(merges).toEqual([{ r0: 0, c0: 0, r1: 0, c1: 1 }])
	})

	it('a rowspan moves the cells of the rows below', () => {
		const { texts, merges } = paste(
			'<table><tr><td rowspan="2">X</td><td>Y</td></tr><tr><td>b</td></tr></table>'
		)
		expect(texts).toEqual([
			['X', 'Y'],
			['', 'b']
		])
		expect(merges).toEqual([{ r0: 0, c0: 0, r1: 1, c1: 0 }])
	})

	it('rowspan 0 runs to the last row, and so does one past it', () => {
		for (const n of [0, 99]) {
			const { texts, merges } = paste(
				`<table><tr><td>a</td><td rowspan="${n}">X</td></tr><tr><td>b</td></tr><tr><td>c</td></tr></table>`
			)
			expect(texts).toEqual([
				['a', 'X'],
				['b', ''],
				['c', '']
			])
			expect(merges).toEqual([{ r0: 0, c0: 1, r1: 2, c1: 1 }])
		}
	})

	it('overlapping spans lose no cell and make one merge', () => {
		const { texts, merges } = paste(
			'<table><tr><td>a</td><td rowspan="2">X</td></tr><tr><td colspan="2">b</td><td>c</td></tr></table>'
		)
		expect(texts).toEqual([
			['a', 'X', ''],
			['b', '', 'c']
		])
		expect(merges).toEqual([{ r0: 0, c0: 1, r1: 1, c1: 1 }])
	})

	it('spans that would make a huge block are ignored', () => {
		const row = '<tr><td colspan="1000" rowspan="60000">x</td></tr>'
		const { texts, merges } = paste(`<table>${row.repeat(300)}</table>`)
		expect(texts).toHaveLength(300)
		expect(texts[299]).toEqual(['x'])
		expect(merges).toEqual([])
	})

	it('keeps line breaks and collapses the white space of the source', () => {
		const { texts } = paste(
			'<table><tr><td>a<br>b</td><td>\n  one\n\ttwo <br> three&nbsp; four\n</td></tr></table>'
		)
		expect(texts).toEqual([['a\nb', 'one two\nthree\u00a0 four']])
	})

	it('the table is better than nothing when there is no plain text', () => {
		expect(paste(`<p>Prices</p>${TABLE}`).texts).toEqual([
			['a', '1'],
			['b', '2']
		])
	})
})

// vim: ts=4
