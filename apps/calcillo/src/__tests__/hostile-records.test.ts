/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Any collaborator can write any value into the document. One document with a hostile value in every
// style field, link, rule colour, rich-text attribute, size and merge goes through every consumer of
// these records. A new consumer gets a test here.

import '../i18n'

import { act, fireEvent, render, within } from '@testing-library/react'
import ExcelJS from 'exceljs'
import * as React from 'react'
import * as Y from 'yjs'

import { ensureWorkbook, getSheet, getWorkbook, readLink, readSheetOrder } from '../crdt/doc'
import { applyStyle, setCells } from '../crdt/mutations'
import { renderRangeSvg } from '../embed/svg'
import { type GridTheme, paintGrid } from '../grid/paint'
import { computeView } from '../grid/viewport'
import { copySelection } from '../io/clipboard'
import { exportXlsx } from '../io/xlsx-export'
import { layoutViewport } from '../layout/cells'
import { sheetGeometry } from '../layout/sheet-geometry'
import type { CellInput } from '../model/cell'
import { type CellKey, type ColId, cellKey, END_ROW, type RowId, type SheetId } from '../model/ids'
import { createSheetSession, type SheetSession } from '../session/session'
import { CondFormatPanel } from '../ui/CondFormatPanel'
import { HyperlinkDialog } from '../ui/HyperlinkDialog'
import { openSheet } from './helpers'

// what jsdom lacks
Element.prototype.scrollIntoView ??= () => {}
globalThis.CSS ??= { escape: (s: string) => s } as unknown as typeof CSS

/** Must not reach any output */
const EVIL = 'url(https://x)'
/** For free texts (font family, number format, link), where such a string is valid data */
const EVIL_TEXT = 'url(https://x/text)'
const LONG = 'a'.repeat(200_000)
/** `EVIL` first: its rules are the first ones of the panel */
const VALUES: unknown[] = [EVIL, null, true, 5, 'x', {}, [], Number.NaN, 1e-9, 1e9, LONG]
const freeText = (v: unknown) => (v === EVIL ? EVIL_TEXT : v)

/** Column by column: a style with `v` in one field */
const STYLES: ((v: unknown) => unknown)[] = [
	(v) => ({ fontFamily: freeText(v) }),
	(v) => ({ fontSize: v, wrap: true }),
	(v) => ({ numFmt: freeText(v) }),
	...['bold', 'italic', 'underline', 'strike', 'color', 'fill'].map((k) => (v: unknown) => ({
		[k]: v
	})),
	...['hAlign', 'vAlign', 'wrap', 'rotation', 'borders'].map((k) => (v: unknown) => ({ [k]: v })),
	(v) => ({ borders: { t: v, r: { style: v }, b: { style: 'thin', color: v } } }),
	(v) => v
]
const NUMBERS = 2 // the column of `numFmt`
const LINKS = STYLES.length
const RICH = LINKS + 3
const RULES = RICH + 3
const ALL = { r0: 0, c0: 0, r1: 50, c1: 25 }

let session: SheetSession
let sheet: SheetId
let links: CellKey[]

beforeAll(() => {
	const yDoc = new Y.Doc()
	ensureWorkbook(yDoc, 'en')
	sheet = readSheetOrder(yDoc)[0] as SheetId
	const sh = getSheet(yDoc, sheet)
	if (!sh) throw new Error('no sheet')
	const R = sh.rowOrder.toArray()
	const C = sh.colOrder.toArray()
	const raw = (m: unknown) => m as Y.Map<unknown>
	const styleReg = raw(getWorkbook(yDoc).styleReg)
	const inputs: { row: RowId; col: ColId; input: CellInput }[] = []
	const put = (r: number, c: number, input: unknown) =>
		inputs.push({ row: R[r], col: C[c], input: input as CellInput })
	links = []

	yDoc.transact(() => {
		VALUES.forEach((v, r) => {
			STYLES.forEach((style, c) => {
				styleReg.set(`s${r}-${c}`, style(v))
				raw(sh.styles).set(cellKey(R[r], C[c]), `s${r}-${c}`)
				put(r, c, { v: c === NUMBERS ? r + 0.5 : 'lorem ipsum '.repeat(20) })
			})

			const records = [
				{ url: freeText(v), tooltip: 'tip' },
				{ url: 'https://ok.example/', tooltip: freeText(v) },
				freeText(v)
			]
			records.forEach((link, i) => {
				const key = cellKey(R[r], C[LINKS + i])
				raw(sh.hyperlinks).set(key, link)
				links.push(key)
			})

			const flags = { bold: v, italic: v, underline: v, strike: v }
			for (const [i, attributes] of [flags, { color: v }, v].entries()) {
				put(r, RICH + i, { rt: [{ insert: 'rich ', attributes }, { insert: 'text' }] })
			}

			put(r, RULES, { v: r + 1 })
			const range = { sheet, r0: R[0], c0: C[RULES], r1: R[VALUES.length], c1: C[RULES] }
			const rule = (kind: string, rest: object) => ({
				id: `${kind}${r}`,
				ranges: [range],
				kind,
				...rest
			})
			const rules: unknown[] = [
				rule('value', { op: 'gt', a: '0', patch: { fill: v, color: v } }),
				rule('colorScale', {
					stops: [
						{ at: { type: 'min' }, color: v },
						{ at: { type: 'max' }, color: v }
					]
				}),
				rule('dataBar', { color: v }),
				v
			]
			;(sh.condFormats as unknown as Y.Array<unknown>).push(rules)

			raw(sh.rowHeights).set(R[40 + r], v)
			const good = { startRow: R[36], startCol: C[0], endRow: R[37], endCol: C[1] }
			raw(sh.merges).set(`bad${r}`, v)
			raw(sh.merges).set(`end${r}`, { ...good, endRow: v })
			raw(sh.merges).set(`start${r}`, { ...good, startCol: v })
		})
		raw(sh.colWidths).set(C[25], Number.NaN)
		// well-formed, but open-ended, inverted or overlapping
		const merge = (r0: number, c0: number, endRow: RowId, c1: number) =>
			raw(sh.merges).set(cellKey(R[r0], C[c0]), {
				startRow: R[r0],
				startCol: C[c0],
				endRow,
				endCol: C[c1]
			})
		merge(20, 4, END_ROW as RowId, 5)
		merge(25, 4, R[24], 5)
		merge(30, 0, R[32], 1)
		merge(31, 1, R[33], 2)
	})
	setCells(yDoc, sheet, inputs)
	session = createSheetSession(yDoc, {
		locale: 'en',
		schedule: (fn) => {
			fn()
			return () => {}
		}
	})
})

afterAll(() => session?.dispose())

const geometry = () => {
	const geom = sheetGeometry(session, sheet)
	if (!geom) throw new Error('no geometry')
	return geom
}

it('cell layout', () => {
	const geom = geometry()
	expect(geom.merges.ranges).toHaveLength(1) // of the two that overlap
	const boxes = layoutViewport(session, sheet, { range: ALL, geom })
	expect(boxes.some((b) => b.runs)).toBe(true)
	expect(boxes.some((b) => b.link)).toBe(true)
	expect(boxes.some((b) => b.cf?.bar)).toBe(true)
	const drawn = boxes.map(({ style, color, runs, cf }) => ({ style, color, runs, cf }))
	expect(JSON.stringify(drawn)).not.toContain(EVIL)
})

it('paint', () => {
	const seen = new Set<string>()
	let texts = 0
	const ctx = new Proxy(
		{},
		{
			get: (_, k) => (s: string) => {
				if (k === 'fillText') texts++
				return k === 'measureText' ? { width: s.length * 6 } : undefined
			},
			set: (_, k, v) => {
				seen.add(`${String(k)}: ${v}`)
				return true
			}
		}
	) as CanvasRenderingContext2D
	const theme: GridTheme = {
		bg: '#fff',
		fg: '#000',
		grid: '#ddd',
		headerBg: '#eee',
		headerFg: '#444',
		frozen: '#888',
		sel: '#00f',
		font: 'sans-serif'
	}
	paintGrid(ctx, session, sheet, computeView(geometry(), 0, 0, 0, 0, 3000, 3000), theme)
	expect(texts).toBeGreaterThan(100)
	expect([...seen].join('\n')).not.toContain('url(')
})

it('SVG embed', () => {
	const ax = session.axis(sheet)
	if (!ax) throw new Error('no axis')
	const range = {
		sheet,
		r0: ax.rows.idAt(ALL.r0) as RowId,
		c0: ax.cols.idAt(ALL.c0) as ColId,
		r1: ax.rows.idAt(ALL.r1) as RowId,
		c1: ax.cols.idAt(ALL.c1) as ColId
	}
	const svg = renderRangeSvg(session, range).join('')
	expect(svg).toContain('lorem')
	// tags only: a number format may put `url(` in a shown text; the SVG's own clip paths are `url(#…)`
	const tags = svg.replace(/>[^<]*</g, '><')
	expect(tags.replaceAll('url(#', '')).not.toContain('url(')
})

it('SVG embed of a rotated cell with very many lines', () => {
	const t = openSheet()
	setCells(t.yDoc, t.sheet, [{ ...t.ids(0, 0), input: { v: '\n'.repeat(300_000) } }])
	applyStyle(t.yDoc, t.sheet, { r0: 0, c0: 0, r1: 0, c1: 0 }, { rotation: 45 })
	const { row, col } = t.ids(0, 0)
	const range = { sheet: t.sheet, r0: row, c0: col, r1: row, c1: col }
	expect(renderRangeSvg(t.s, range)).toHaveLength(1)
})

it('xlsx export', async () => {
	const blob = await exportXlsx(session)
	// jsdom has no `Blob.arrayBuffer`
	const url = await new Promise<string>((resolve, reject) => {
		const reader = new FileReader()
		reader.onload = () => resolve(reader.result as string)
		reader.onerror = () => reject(reader.error)
		reader.readAsDataURL(blob)
	})
	const wb = new ExcelJS.Workbook()
	const file = Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), (c) => c.charCodeAt(0))
	await wb.xlsx.load(file.buffer)
	const model = JSON.stringify(wb.model)
	expect(model).toContain('lorem')
	expect(model).not.toContain(EVIL)
})

it('HTML clipboard copy', () => {
	const { text, html } = copySelection(session, sheet, ALL)
	expect(text).toContain('lorem')
	expect(html).toContain('lorem')
	expect(text).not.toContain(EVIL)
	expect(html).not.toContain(EVIL)
})

it('hyperlink dialog', () => {
	const sh = getSheet(session.yDoc, sheet)
	if (!sh) throw new Error('no sheet')
	for (const key of links) {
		const link = readLink(sh, key)
		const { unmount } = render(
			React.createElement(HyperlinkDialog, { link, onSave: () => {}, onClose: () => {} })
		)
		expect(document.querySelector('input')?.value).toBe(link?.url ?? '')
		expect(document.body.innerHTML).not.toContain(EVIL)
		unmount()
	}
})

it('conditional format panel', async () => {
	const edit = 'button[aria-label$=": Edit"]'
	// in the list, then with each rule of `EVIL` in the form
	for (const i of [0, 1, 2]) {
		const { container, unmount } = render(
			React.createElement(CondFormatPanel, {
				session,
				sheetId: sheet,
				getSelection: () => null,
				onJump: () => {},
				onClose: () => {}
			})
		)
		const buttons = container.querySelectorAll(edit)
		expect(buttons.length).toBeGreaterThan(3)
		expect(container.innerHTML).not.toContain(EVIL)
		fireEvent.click(buttons[i])
		// the library's Button calls `onClick` after its click animation
		await act(() => new Promise((done) => setTimeout(done, 250)))
		expect(within(container).getByLabelText('Applies to')).toBeTruthy()
		expect(document.body.innerHTML).not.toContain(EVIL)
		unmount()
	}
})

// vim: ts=4
