// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The upgrade of old-layout documents (schema 0/1 → 2). The fixtures in `fixtures/v1` were written
// by the old app's code (its generator was removed with it); never edit one to make a test pass.

import * as Y from 'yjs'

import { getSheet, getWorkbook, readSheetOrder, resolveStyle } from '../crdt/doc'
import { isLegacy, openWorkbook } from '../crdt/open'
import { MAX_TAIL_IDS } from '../engine/codec'
import { convertLegacy, hasLegacy } from '../io/legacy-v1'
import {
	type ColId,
	cellKey,
	generateColIds,
	generateNameId,
	generateRowIds,
	generateSheetId,
	type RowId,
	type SheetId
} from '../model/ids'
import type { MergeInfo } from '../model/records'
import { formatRefToken } from '../model/token'
import { createSheetSession } from '../session/session'
import { listItems } from '../session/validate'
import { sync } from './helpers'

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

// No @types/node in this package
declare const process: {
	cwd(): string
	getBuiltinModule(id: 'node:fs'): { readFileSync(path: string, encoding: 'utf8'): string }
}

interface V1Cell {
	r: number
	c: number
	v?: unknown
	f?: string
	ct?: string | { t?: string; s?: { v: string }[] }
}

interface V1Sheet {
	id: SheetId
	name: string
	rowOrder: RowId[]
	colOrder: ColId[]
	cells: V1Cell[]
	merges: Record<string, MergeInfo>
	borders: Record<
		string,
		{ rowId: RowId; colId: ColId; style: Record<string, { style?: number; color?: string }> }
	>
	hyperlinks: Record<
		string,
		{ rowId: RowId; colId: ColId; linkAddress: string; linkTooltip?: string }
	>
	rowHeights: Record<string, number>
	colWidths: Record<string, number>
	hiddenRows: Record<string, true>
	hiddenCols: Record<string, true>
	frozen: { type?: string; rowFocus?: number; colFocus?: number }
	validations: Record<string, unknown>
	conditionalFormats: unknown[]
}

interface Expected {
	sheets: V1Sheet[]
	names: Record<string, unknown>
}

// Read, not imported: no need to type-check the fixtures as literals
function load(name: string): { update: Uint8Array; expected: Expected } {
	const path = `${process.cwd()}/src/__tests__/fixtures/v1/${name}.json`
	const json = JSON.parse(process.getBuiltinModule('node:fs').readFileSync(path, 'utf8'))
	return {
		update: Uint8Array.from(atob(json.update), (ch) => ch.charCodeAt(0)),
		expected: json.expected
	}
}

function docFrom(update: Uint8Array): Y.Doc {
	const doc = new Y.Doc()
	Y.applyUpdate(doc, update)
	return doc
}

const open = (doc: Y.Doc) => openWorkbook(doc, doc.getMap('m'), 'en')

/** `src` converted into a new document */
function convert(src: Y.Doc): Y.Doc {
	const doc = new Y.Doc()
	convertLegacy(src, doc, 'en')
	return doc
}

/** Every fixture with the warnings its upgrade gives */
const FIXTURES: [string, string[]][] = [
	[
		'basic',
		[
			'Cell comments were not imported',
			'Fonts and font sizes of single words were not kept',
			'Vertical text was imported as horizontal text'
		]
	],
	['structure', ['Some data validations could not be imported']],
	['formulas', ['Some formulas could not be parsed and show #REF!']],
	['xlsx', []],
	['unstamped', []]
]

/** The new roots as plain data */
const dump = (doc: Y.Doc) => ({
	sheetIds: doc.getArray('sheetIds').toJSON(),
	...Object.fromEntries(
		['m', 'meta', 'sheetData', 'namedRanges', 'styleReg'].map((k) => [
			k,
			doc.getMap(k).toJSON()
		])
	)
})

const oldRoots = (doc: Y.Doc) => ({
	sheets: doc.getMap('sheets').toJSON(),
	sheetOrder: doc.getArray('sheetOrder').toJSON(),
	names: doc.getMap('names').toJSON()
})
const EMPTIED = { sheets: {}, sheetOrder: [], names: {} }

/** What a cell holds after the upgrade: a formula as its display text, rich text as plain text */
function expectedInput({ v, f, ct }: V1Cell): object | undefined {
	if (f !== undefined) return { f }
	// The old app once stored the bare format string in place of `ct`
	const t = typeof ct === 'string' ? (ct.startsWith('yyyy') ? 'd' : 'n') : ct?.t
	if (typeof ct === 'object' && t === 'inlineStr') return { rt: ct.s?.map((s) => s.v).join('') }
	if (v === undefined) return undefined
	if (t === 'n') return { v: Number(v) }
	if (t === 'd') return { v: Number(v), t }
	if (t === 'b') return { v: v === true || v === '1', t }
	if (t === 'e') return { v, t }
	return { v }
}

/** xlsx names of the old border style codes 1-13 */
const BORDER_NAMES = [
	'thin',
	'hair',
	'dotted',
	'dashed',
	'dashDot',
	'dashDotDot',
	'double',
	'medium',
	'mediumDashed',
	'mediumDashDot',
	'mediumDashDotDot',
	'slantDashDot',
	'thick'
]

/** Compare everything but the rules, whose conversion the `structure` test spells out */
function expectContent(doc: Y.Doc, expected: Expected) {
	const wb = getWorkbook(doc)
	expect(readSheetOrder(doc)).toEqual(expected.sheets.map((s) => s.id))
	expect(Object.keys(wb.sheets.toJSON()).sort()).toEqual(expected.sheets.map((s) => s.id).sort())
	expect(wb.names.toJSON()).toEqual(expected.names)
	const session = createSheetSession(doc, { locale: 'en', schedule: sync })
	try {
		for (const old of expected.sheets) {
			const sh = getSheet(doc, old.id)
			if (!sh) throw new Error('no sheet')
			expect(sh.name.toString()).toBe(old.name || 'Sheet')
			expect(sh.rowOrder.toArray()).toEqual(old.rowOrder)
			expect(sh.colOrder.toArray()).toEqual(old.colOrder)

			const cells = old.rowOrder.flatMap((row, r) =>
				old.colOrder.flatMap((col, c): object[] => {
					const input = sh.cells.get(row)?.get(col)
					if (!input) return []
					if ('f' in input) return [{ r, c, f: session.formulaText(old.id, row, col) }]
					if ('rt' in input) return [{ r, c, rt: input.rt.map((o) => o.insert).join('') }]
					return [{ r, c, ...input }]
				})
			)
			expect(cells).toEqual(
				old.cells.flatMap((cell) => {
					const input = expectedInput(cell)
					return input ? [{ r: cell.r, c: cell.c, ...input }] : []
				})
			)

			// By value: the old xlsx importer used other keys
			expect(sh.merges.toJSON()).toEqual(
				Object.fromEntries(
					Object.values(old.merges).map((m) => [cellKey(m.startRow, m.startCol), m])
				)
			)
			const borders = [...sh.styles.entries()].flatMap(([key, id]) => {
				const b = wb.styleReg.get(id)?.borders
				return b ? [[key, b]] : []
			})
			expect(Object.fromEntries(borders)).toEqual(
				Object.fromEntries(
					Object.values(old.borders).map((b) => [
						cellKey(b.rowId, b.colId),
						Object.fromEntries(
							Object.entries(b.style).map(([side, { style = 1, color }]) => [
								side[0], // top → t, ...
								{ style: BORDER_NAMES[style - 1], ...(color && { color }) }
							])
						)
					])
				)
			)
			expect(sh.hyperlinks.toJSON()).toEqual(
				Object.fromEntries(
					Object.values(old.hyperlinks).map((h) => [
						cellKey(h.rowId, h.colId),
						{
							url: h.linkAddress,
							...(h.linkTooltip && { tooltip: h.linkTooltip })
						}
					])
				)
			)
			expect(sh.rowHeights.toJSON()).toEqual(old.rowHeights)
			expect(sh.colWidths.toJSON()).toEqual(old.colWidths)
			expect(sh.hiddenRows.toJSON()).toEqual(old.hiddenRows)
			expect(sh.hiddenCols.toJSON()).toEqual(old.hiddenCols)

			// The focus is the last frozen index; the old app left it out for the first row/column
			const { type = '', rowFocus = 0, colFocus = 0 } = old.frozen
			expect(sh.frozen.toJSON()).toEqual({
				...(/row|both/i.test(type) && { rowId: old.rowOrder[rowFocus] }),
				...(/column|both/i.test(type) && { colId: old.colOrder[colFocus] })
			})

			if (!Object.keys(old.validations).length) expect(sh.validations.size).toBe(0)
			expect(sh.condFormats.length).toBe(old.conditionalFormats.length)
		}
	} finally {
		session.dispose()
	}
}

/** A schema 1 document of the old app, built by hand */
function oldAppDoc() {
	const src = new Y.Doc()
	const s1 = generateSheetId()
	const s2 = generateSheetId()
	const rows = generateRowIds(10)
	const cols = generateColIds(5)
	const rows2 = generateRowIds(3)
	const cols2 = generateColIds(3)
	const nameId = generateNameId()
	src.transact(() => {
		const sheets = src.getMap('sheets')
		const mk = (name: string, r: string[], c: string[]) => {
			const m = new Y.Map<unknown>()
			m.set('name', new Y.Text(name))
			m.set('rowOrder', Y.Array.from(r))
			m.set('colOrder', Y.Array.from(c))
			const rowsMap = new Y.Map<Y.Map<unknown>>()
			for (const id of r) rowsMap.set(id, new Y.Map())
			m.set('rows', rowsMap)
			for (const k of [
				'merges',
				'borders',
				'hyperlinks',
				'validations',
				'hiddenRows',
				'hiddenCols',
				'rowHeights',
				'colWidths',
				'frozen'
			]) {
				m.set(k, new Y.Map())
			}
			m.set('conditionalFormats', new Y.Array())
			sheets.set(name === 'Data' ? s1 : s2, m)
			return m
		}
		const a = mk('Data', rows, cols)
		const b = mk('Other', rows2, cols2)
		src.getArray('sheetOrder').push([s1, s2])
		const cell = (m: Y.Map<unknown>, r: string, c: string, v: object) =>
			(m.get('rows') as Y.Map<Y.Map<unknown>>).get(r)?.set(c, v)
		cell(a, rows[0], cols[0], {
			v: 'Name',
			m: 'Name',
			ct: { fa: 'General', t: 'g' },
			bl: 1,
			bg: '#00ff00'
		})
		cell(a, rows[0], cols[1], {
			v: '42',
			ct: { fa: '#,##0.00', t: 'n' },
			ht: 2,
			vt: 1,
			tb: '2'
		})
		cell(a, rows[0], cols[2], { v: '1', ct: { fa: 'General', t: 'b' } })
		cell(a, rows[0], cols[3], { v: 45000, ct: 'yyyy-MM-dd' }) // legacy corrupt ct
		cell(a, rows[1], cols[0], { v: 84, f: '=B1*2', ct: { fa: 'General', t: 'n' } })
		cell(a, rows[2], cols[0], { v: 0, f: '=Other!A1+SUM(Total)' })
		cell(a, rows[3], cols[0], { v: 0, f: '=SUM(B1:' })
		cell(a, rows[4], cols[0], {
			// a null segment, as a broken peer can write
			ct: { t: 'inlineStr', s: [null, { v: 'bold', bl: 1 }, { v: ' plain' }] }
		})
		cell(b, rows2[0], cols2[0], { v: '5', ct: { fa: 'General', t: 'n' } })
		;(a.get('borders') as Y.Map<unknown>).set(`${rows[0]}_${cols[1]}`, {
			rowId: rows[0],
			colId: cols[1],
			style: { top: { style: 1, color: '#0000ff' }, bottom: { style: 8 } }
		})
		;(a.get('borders') as Y.Map<unknown>).set(`${rows[5]}_${cols[0]}`, {
			rowId: rows[5],
			colId: cols[0],
			style: { left: { style: 7 } }
		})
		;(a.get('merges') as Y.Map<unknown>).set(`${rows[6]}_${cols[0]}`, {
			startRow: rows[6],
			endRow: rows[7],
			startCol: cols[0],
			endCol: cols[1]
		})
		;(a.get('hyperlinks') as Y.Map<unknown>).set(`${rows[0]}_${cols[0]}`, {
			rowId: rows[0],
			colId: cols[0],
			linkAddress: 'https://example.com',
			linkTooltip: 'site',
			linkType: 'external'
		})
		;(a.get('hiddenRows') as Y.Map<unknown>).set(rows[8], true)
		;(a.get('rowHeights') as Y.Map<unknown>).set(rows[1], 40)
		;(a.get('colWidths') as Y.Map<unknown>).set(cols[1], 120)
		const fr = a.get('frozen') as Y.Map<unknown>
		fr.set('type', 'rangeBoth')
		fr.set('rowFocus', 1)
		fr.set('colFocus', 0)
		;(a.get('validations') as Y.Map<unknown>).set('dv_1', {
			id: 'dv_1',
			startRow: rows[0],
			endRow: rows[9],
			startCol: cols[4],
			endCol: cols[4],
			type: 'dropdown',
			options: { dropdown: ['a', 'b'], allowBlank: true }
		})
		;(a.get('validations') as Y.Map<unknown>).set('dv_2', {
			id: 'dv_2',
			startRow: rows[0],
			endRow: rows[0],
			startCol: cols[3],
			endCol: cols[3],
			type: 'checkbox'
		})
		;(a.get('conditionalFormats') as Y.Array<unknown>).push([
			{
				id: 'cf_1',
				startRow: rows[0],
				endRow: rows[9],
				startCol: cols[1],
				endCol: cols[1],
				type: 'cellValue',
				format: {
					cellStyle: { bg: '#ff0000', bold: true },
					operator: 'between',
					value: 1,
					value2: '10'
				}
			}
		])
		src.getMap('names').set(nameId, {
			sheetId: s1,
			r0: rows[0],
			c0: cols[1],
			r1: rows[1],
			c1: cols[1],
			name: 'Total'
		})
		src.getMap('meta').set('locale', 'hu')
	})
	return { src, s1, s2, rows, cols, nameId }
}

beforeEach(() => {
	jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
	jest.restoreAllMocks()
})

describe('v1 fixtures', () => {
	it.each(FIXTURES)(
		'converts %s into another document without writing the source',
		(name, warnings) => {
			const { update, expected } = load(name)
			const src = docFrom(update)
			const target = new Y.Doc()
			let written = 0
			src.on('update', () => written++)
			let updates = 0
			target.on('update', () => updates++)

			expect(convertLegacy(src, target, 'en').warnings.sort()).toEqual(warnings)

			expect(written).toBe(0)
			expect(updates).toBe(1)
			expectContent(target, expected)
			expect(oldRoots(target)).toEqual(EMPTIED)
			expect(target.getMap('m').get('schema')).toBe(2)
			// Opening it finds nothing to heal
			open(target)
			expect(updates).toBe(1)
		},
		30_000
	)

	it('basic: rich text and styles', () => {
		const { update, expected } = load('basic')
		const doc = convert(docFrom(update))
		const { id, rowOrder, colOrder } = expected.sheets[0]
		const sh = getSheet(doc, id)
		if (!sh) throw new Error('no sheet')
		// Font and size of a run are dropped, and so is the black the old editor wrote into each
		expect(sh.cells.get(rowOrder[2])?.get(colOrder[0])).toEqual({
			rt: [
				{ insert: 'plain ' },
				{ insert: 'bold', attributes: { bold: true } },
				{ insert: ' italic', attributes: { italic: true } },
				{ insert: ' under', attributes: { underline: true } },
				{ insert: ' strike', attributes: { strike: true } },
				{ insert: ' red\nbig', attributes: { color: '#ff0000' } }
			]
		})

		const { styleReg } = getWorkbook(doc)
		const styles = (r: number, count: number) =>
			colOrder.slice(0, count).map((col) => resolveStyle(styleReg, sh, rowOrder[r], col))
		expect(styles(0, 8)).toEqual([{}, {}, {}, {}, {}, { numFmt: '@' }, {}, {}])
		expect(styles(3, 5).map((s) => s.numFmt)).toEqual([
			'yyyy-mm-dd',
			'yyyy-mm-dd HH:mm',
			'dd/mm/yyyy',
			'hh:mm:ss',
			'yyyy-mm-dd'
		])
		expect(styles(4, 9).map((s) => s.numFmt)).toEqual([
			'0.00',
			'#,##0.00',
			'0%',
			'0.00%',
			'"$" 0.00',
			'€0.00',
			'0.00E+00',
			'#,##0;[Red]-#,##0',
			'#,##0" mm"'
		])
		expect(styles(5, 9)).toEqual([
			{ bold: true },
			{ italic: true },
			{ underline: true },
			{ strike: true },
			{ fontSize: 18 },
			{ color: '#ff0000' },
			{ fill: '#ffff00' },
			{ fill: '#00ff00' }, // a cell with nothing but a style
			{
				bold: true,
				italic: true,
				underline: true,
				strike: true,
				fontSize: 14,
				color: '#0000ff',
				fill: '#eeeeee'
			}
		])
		// The old app did not store its defaults: left, middle, no wrap
		expect(styles(6, 9)).toEqual([
			{ hAlign: 'center' },
			{},
			{ hAlign: 'right' },
			{},
			{ vAlign: 'top' },
			{ vAlign: 'bottom' },
			{},
			{ wrap: true },
			{ wrap: true }
		])
		expect(styles(7, 6)).toEqual([
			{ fontFamily: 'Roboto' },
			{ fontFamily: 'Times New Roman' },
			{},
			{ fontFamily: 'Arial' },
			{ fontFamily: 'Tahoma' },
			{ fontFamily: 'Verdana' }
		])
		expect(styles(8, 6)).toEqual([
			{},
			{ rotation: 45 },
			{ rotation: -45 },
			{}, // stacked vertical text
			{ rotation: 90 },
			{ rotation: -90 }
		])
	})

	it('structure: validations and conditional formats', () => {
		const { update, expected } = load('structure')
		const doc = convert(docFrom(update))
		const { id, rowOrder, colOrder } = expected.sheets[0]
		const sh = getSheet(doc, id)
		if (!sh) throw new Error('no sheet')

		// The old rule `i` covers rows i..i+1 of column I. Rules 9 (date) and 12 (text) have no
		// bounds and are dropped
		const rules: [number, object][] = [
			[0, { type: 'list', f1: '"one,two,say ""three"""' }],
			[1, { type: 'list', f1: '"a,b"', allowBlank: true }],
			[2, { type: 'list', f1: '"TRUE,FALSE"' }],
			[3, { type: 'decimal', op: 'between', f1: '1', f2: '10' }],
			[4, { type: 'decimal', op: 'ge', f1: '1' }],
			[5, { type: 'decimal', op: 'le', f1: '10', allowBlank: true }],
			[6, { type: 'decimal', op: 'between', f1: '-99999999999999', f2: '99999999999999' }],
			[7, { type: 'date', op: 'between', f1: '45292', f2: '45657' }],
			[8, { type: 'date', op: 'ge', f1: '45292' }],
			[10, { type: 'textLength', op: 'between', f1: '2', f2: '5' }],
			[11, { type: 'textLength', op: 'le', f1: '5' }]
		]
		const rank = (v: { ranges: { r0: RowId }[] }) => rowOrder.indexOf(v.ranges[0].r0)
		expect([...sh.validations.values()].sort((a, b) => rank(a) - rank(b))).toEqual(
			rules.map(([i, rule]) => ({
				...rule,
				ranges: [
					{
						sheet: id,
						r0: rowOrder[i],
						c0: colOrder[8],
						r1: rowOrder[i + 1],
						c1: colOrder[8]
					}
				]
			}))
		)

		const patch = { fill: '#ffcccc', color: '#990000', bold: true, italic: true }
		const a1 = formatRefToken({
			kind: 'cell',
			row: rowOrder[0],
			col: colOrder[0],
			absRow: true,
			absCol: true
		})
		const formats = [
			{ kind: 'value', op: 'gt', a: '50', patch },
			{ kind: 'value', op: 'lt', a: '5', patch },
			{ kind: 'value', op: 'between', a: '10', b: '20', patch: { fill: '#ccffcc' } },
			{ kind: 'value', op: 'eq', a: '"text"', patch },
			{ kind: 'value', op: 'ne', a: a1, patch },
			{ kind: 'colorScale' },
			{ kind: 'dataBar' },
			{ kind: 'iconSet' }
		]
		expect(sh.condFormats.toArray()).toMatchObject(
			formats.map((f, i) => ({
				...f,
				ranges: [
					{
						sheet: id,
						r0: rowOrder[0],
						c0: colOrder[i % 6],
						r1: rowOrder[11],
						c1: colOrder[i % 6]
					}
				]
			}))
		)
	})
})

describe('upgrade and other clients', () => {
	it('writes of an old client into the old roots change nothing', () => {
		const doc = convert(docFrom(load('structure').update))
		const upgraded = dump(doc)

		// The old app sees an empty workbook, creates a sheet and a name
		const stale = docFrom(Y.encodeStateAsUpdate(doc))
		const id = generateSheetId()
		stale.transact(() => {
			const row = generateRowIds(1)
			const col = generateColIds(1)
			const sheet = new Y.Map<unknown>()
			sheet.set('name', new Y.Text('Old client'))
			sheet.set('rowOrder', Y.Array.from(row))
			sheet.set('colOrder', Y.Array.from(col))
			sheet.set('rows', new Y.Map([[row[0], new Y.Map([[col[0], { v: 'y' }]])]]))
			stale.getMap('sheets').set(id, sheet)
			stale.getArray('sheetOrder').push([id])
			stale.getMap('names').set(generateNameId(), { sheetId: id, name: 'Late' })
		})
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(stale))

		expect(hasLegacy(doc)).toBe(true)
		expect(isLegacy(doc, doc.getMap('m'))).toBe(false)
		open(doc)
		expect(dump(doc)).toEqual(upgraded)
		expect(oldRoots(doc).sheetOrder).toEqual([id])
	})
})

describe('a throwing conversion writes nothing', () => {
	const unchanged = (doc: Y.Doc, run: () => void, message?: string) => {
		const before = Y.encodeStateAsUpdate(doc)
		const schema = doc.getMap('m').get('schema')
		expect(run).toThrow(message)
		expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
		expect(doc.getMap('m').get('schema')).toBe(schema)
	}

	it('damaged data in the last sheet', () => {
		const { update, expected } = load('structure')
		const doc = docFrom(update)
		const last = expected.sheets[expected.sheets.length - 1].id
		// Not an array: the conversion fails after it has read all the other sheets
		;(doc.getMap('sheets').get(last) as Y.Map<unknown>).set('conditionalFormats', new Y.Map())
		const target = new Y.Doc()
		unchanged(doc, () => convertLegacy(doc, target, 'en'))
		unchanged(target, () => convertLegacy(doc, target, 'en'))
		expect(getWorkbook(target).sheetOrder.length).toBe(0)
	})

	it('a target that has sheets, or is the source', () => {
		const { src } = oldAppDoc()
		const doc = new Y.Doc()
		open(doc)
		unchanged(doc, () => convertLegacy(src, doc, 'en'), 'The document is already converted')
		unchanged(src, () => convertLegacy(src, src, 'en'), 'Cannot convert a document in place')
	})

	it('caps tail ids over the whole upgrade, not per formula', () => {
		const { src, s2 } = oldAppDoc()
		const old = src.getMap('sheets').get(s2) as Y.Map<unknown>
		const rows = (old.get('rowOrder') as Y.Array<string>).toArray()
		const cols = (old.get('colOrder') as Y.Array<string>).toArray()
		const at = [rows[1], rows[2]].flatMap((r) => cols.map((c) => [r, c])).slice(0, 5)
		for (const [i, [r, c]] of at.entries()) {
			;(old.get('rows') as Y.Map<Y.Map<unknown>>)
				.get(r)
				?.set(c, { f: `=A${(i + 1) * 10000}` })
		}
		const doc = new Y.Doc()
		const { warnings } = convertLegacy(src, doc, 'en')
		expect(warnings).toContain('Some formulas could not be parsed and show #REF!')
		const sh = getSheet(doc, s2)
		if (!sh) throw new Error('no sheet')
		expect(sh.rowOrder.length).toBe(10_000)
		expect(sh.rowOrder.length).toBeLessThanOrEqual(rows.length + MAX_TAIL_IDS)
		const f = ([r, c]: string[]) => (sh.cells.get(r)?.get(c) as { f?: string } | undefined)?.f
		expect(f(at[0])).not.toContain('A10000')
		for (const [i, rc] of at.slice(1).entries()) expect(f(rc)).toContain(`A${(i + 2) * 10000}`)
	})

	it('clamps ranges past the limit instead of breaking them', () => {
		const { src, s2 } = oldAppDoc()
		const old = src.getMap('sheets').get(s2) as Y.Map<unknown>
		const rows = (old.get('rowOrder') as Y.Array<string>).toArray()
		const cols = (old.get('colOrder') as Y.Array<string>).toArray()
		const put = (c: number, f: string) =>
			(old.get('rows') as Y.Map<Y.Map<unknown>>).get(rows[1])?.set(cols[c], { f })
		put(0, '=SUM(A1:A20000)')
		put(1, '=SUM(B1:B1048576)')
		const doc = new Y.Doc()
		convertLegacy(src, doc, 'en')
		const sh = getSheet(doc, s2)
		if (!sh) throw new Error('no sheet')
		expect(sh.rowOrder.length).toBe(MAX_TAIL_IDS)
		for (const c of [0, 1]) {
			const input = sh.cells.get(rows[1])?.get(cols[c]) as { f: string }
			expect(input.f).not.toContain('⟦x:')
		}
	})

	it('a source without sheets', () => {
		const target = new Y.Doc()
		unchanged(
			target,
			() => convertLegacy(new Y.Doc(), target, 'en'),
			'The document has no sheets'
		)
	})
})

describe('hand-built documents', () => {
	it('skips a null segment of rich text', () => {
		const { src, s1, rows, cols } = oldAppDoc()
		const doc = new Y.Doc()
		convertLegacy(src, doc, 'en')
		expect(getSheet(doc, s1)?.cells.get(rows[4])?.get(cols[0])).toEqual({
			rt: [{ insert: 'bold', attributes: { bold: true } }, { insert: ' plain' }]
		})
	})

	it('rich text: drops the black that the old editor filled in, and warns of fonts', () => {
		const run = (cell: object, seg: object) => {
			const { src, s1, rows, cols } = oldAppDoc()
			const old = src.getMap('sheets').get(s1) as Y.Map<unknown>
			;(old.get('rows') as Y.Map<Y.Map<unknown>>).get(rows[8])?.set(cols[0], {
				...cell,
				ct: { t: 'inlineStr', s: [{ v: 'x', ...seg }] }
			})
			const doc = new Y.Doc()
			const { warnings } = convertLegacy(src, doc, 'en')
			const input = getSheet(doc, s1)?.cells.get(rows[8])?.get(cols[0])
			const color = input && 'rt' in input ? input.rt[0]?.attributes?.color : 'no rich text'
			return {
				color,
				warned: warnings.includes('Fonts and font sizes of single words were not kept')
			}
		}
		expect(run({}, { fc: '#000000' }).color).toBeUndefined()
		expect(run({}, { fc: 'RGB(0,0, 0)' }).color).toBeUndefined()
		expect(run({}, { fc: '#000001' }).color).toBe('#000001')
		// chosen: the cell has another colour
		expect(run({ fc: '#ff0000' }, { fc: '#000000' }).color).toBe('#000000')

		expect(run({}, { fs: 10, ff: 0 }).warned).toBe(false)
		expect(run({ fs: 18, ff: 'Arial' }, { fs: '18', ff: 'Arial' }).warned).toBe(false)
		expect(run({ fs: 18 }, {}).warned).toBe(false)
		expect(run({ fs: 18 }, { fs: 10 }).warned).toBe(true)
		expect(run({}, { ff: 'Arial' }).warned).toBe(true)
	})

	it('number formats with unclosed brackets convert in linear time', () => {
		const { src, s1, rows, cols } = oldAppDoc()
		const rowMaps = (src.getMap('sheets').get(s1) as Y.Map<unknown>).get('rows') as Y.Map<
			Y.Map<unknown>
		>
		const set = (r: number, fa: string) =>
			rowMaps.get(rows[r])?.set(cols[4], { v: 1, ct: { fa, t: 'n' } })
		set(0, '['.repeat(200_000))
		set(1, '[Red]M/d')
		const start = performance.now()
		const doc = convert(src)
		expect(performance.now() - start).toBeLessThan(1000)
		const sh = getSheet(doc, s1)
		if (!sh) throw new Error('no sheet')
		const style = resolveStyle(getWorkbook(doc).styleReg, sh, rows[1], cols[4])
		expect(style.numFmt).toBe('[Red]m/d')
	})

	it('skips a dropdown whose items are no list', () => {
		const { src, s1 } = oldAppDoc()
		const dvs = (src.getMap('sheets').get(s1) as Y.Map<unknown>).get('validations') as Y.Map<
			Record<string, unknown>
		>
		const before = getSheet(convert(src), s1)?.validations.size ?? 0
		dvs.set('dv_1', { ...dvs.get('dv_1'), options: { dropdown: 'abc' } })
		const doc = new Y.Doc()
		const { warnings } = convertLegacy(src, doc, 'en')
		expect(warnings).toContain('Some data validations could not be imported')
		expect(getSheet(doc, s1)?.validations.size).toBe(before - 1)
	})

	it('keeps commas inside dropdown items', () => {
		const { src, s1 } = oldAppDoc()
		const dvs = (src.getMap('sheets').get(s1) as Y.Map<unknown>).get('validations') as Y.Map<
			Record<string, unknown>
		>
		dvs.set('dv_1', { ...dvs.get('dv_1'), options: { dropdown: ['Smith, J', 'Doe'] } })
		const doc = new Y.Doc()
		convertLegacy(src, doc, 'en')
		const rule = [...(getSheet(doc, s1)?.validations.values() ?? [])].find(
			(v) => v.type === 'list' && v.f1 !== '"TRUE,FALSE"'
		)
		if (!rule) throw new Error('no dropdown rule')
		const session = createSheetSession(doc, { locale: 'en', schedule: sync })
		try {
			expect(listItems(session, s1, 0, 4, rule)).toEqual(['Smith, J', 'Doe'])
		} finally {
			session.dispose()
		}
	})

	it('gives duplicate sheet names a suffix', () => {
		const { src, s1, s2 } = oldAppDoc()
		const name = (src.getMap('sheets').get(s2) as Y.Map<unknown>).get('name') as Y.Text
		src.transact(() => {
			name.delete(0, name.length)
			name.insert(0, 'data')
		})
		const doc = convert(src)
		expect([s1, s2].map((id) => getSheet(doc, id)?.name.toString())).toEqual([
			'Data',
			'data (2)'
		])
	})

	it('drops malformed names and merges, copying only known fields of the rest', () => {
		const { src, s1, rows, cols, nameId } = oldAppDoc()
		const badName = generateNameId()
		src.transact(() => {
			const names = src.getMap('names')
			names.set(nameId, { ...(names.get(nameId) as object), extra: { evil: 1 } })
			names.set(badName, { sheetId: s1, r0: rows[0], c0: 5, r1: rows[1], c1: cols[1] })
			const sheet = src.getMap('sheets').get(s1) as Y.Map<unknown>
			;(sheet.get('merges') as Y.Map<unknown>).set('bad', { startRow: rows[0] })
		})
		const doc = new Y.Doc()
		const { warnings } = convertLegacy(src, doc, 'en')
		expect(warnings).toContain('Some named ranges could not be imported')
		expect(warnings).toContain('Some merged cells could not be imported')
		expect(getWorkbook(doc).names.toJSON()).toEqual({
			[nameId]: {
				sheetId: s1,
				r0: rows[0],
				c0: cols[1],
				r1: rows[1],
				c1: cols[1],
				name: 'Total'
			}
		})
		const sh = getSheet(doc, s1)
		expect([...(sh?.merges.keys() ?? [])]).toEqual([cellKey(rows[6], cols[0])])
	})

	it('does not pollute Object.prototype through a __proto__ row id', () => {
		const src = new Y.Doc()
		const sid = generateSheetId()
		const [colId] = generateColIds(1)
		src.transact(() => {
			const m = new Y.Map<unknown>()
			m.set('name', new Y.Text('Data'))
			m.set('rowOrder', Y.Array.from(['__proto__']))
			m.set('colOrder', Y.Array.from([colId]))
			const row = new Y.Map<unknown>()
			const rowsMap = new Y.Map<Y.Map<unknown>>()
			rowsMap.set('__proto__', row)
			m.set('rows', rowsMap)
			row.set(colId, { v: 'x', bl: 1 })
			src.getMap('sheets').set(sid, m)
			src.getArray('sheetOrder').push([sid])
		})
		expect(() => convertLegacy(src, new Y.Doc(), 'en')).not.toThrow()
		expect(({} as Record<string, unknown>)[colId]).toBeUndefined()
	})
})

// vim: ts=4
