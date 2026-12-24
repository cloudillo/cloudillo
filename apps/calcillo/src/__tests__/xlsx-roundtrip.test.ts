// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as Y from 'yjs'

import {
	ensureWorkbook,
	getSheet,
	getWorkbook,
	readCodecCtx,
	readMerges,
	readSheetAxis,
	readSheetOrder,
	resolveStyle
} from '../crdt/doc'
import {
	addCFRule,
	addSheet,
	applyStyle,
	clearStyle,
	insertRows,
	merge,
	setCells,
	setColWidth,
	setFrozen,
	setHidden,
	setRowHeight,
	setSheetColor
} from '../crdt/mutations'
import { mergeRankRange, sweepSheet } from '../crdt/repair'
import { formulaFromInput } from '../engine/codec'
import { exportXlsx } from '../io/xlsx-export'
import { importXlsx } from '../io/xlsx-import'
import { type ParsedXlsx, parseXlsx } from '../io/xlsx-parse'
import { cellKey, generateNameId, generateRuleId, type SheetId } from '../model/ids'
import type { ValidationRule } from '../model/records'
import { createSheetSession } from '../session/session'
import { openSheet, sync } from './helpers'

/** The worker's parser, in-process. A worker posts its result, so each must be cloneable */
async function parse(...args: Parameters<typeof parseXlsx>): Promise<ParsedXlsx> {
	const result = await parseXlsx(...args)
	structuredClone(result)
	return result
}

function freshDoc(): Y.Doc {
	const doc = new Y.Doc()
	ensureWorkbook(doc, 'en')
	return doc
}

describe('xlsx export → import', () => {
	it('round-trips inputs, styles, structure and rules', async () => {
		const a = freshDoc()
		const [s1] = readSheetOrder(a) as SheetId[]
		const s2 = addSheet(a, 'Other')
		const sh = getSheet(a, s1)
		if (!sh) throw new Error('no sheet')
		const R = sh.rowOrder.toArray()
		const C = sh.colOrder.toArray()
		const at = (r: number, c: number) => ({ row: R[r], col: C[c] })
		const s2rows = getSheet(a, s2)?.rowOrder.toArray() ?? []
		const s2cols = getSheet(a, s2)?.colOrder.toArray() ?? []
		setCells(a, s2, [{ row: s2rows[0], col: s2cols[0], input: { v: 5 } }])

		const session = createSheetSession(a, { locale: 'en', schedule: sync })
		try {
			setCells(a, s1, [
				{ ...at(0, 0), input: { v: 'Name' } },
				{ ...at(0, 1), input: { v: 42 } },
				{ ...at(0, 2), input: { v: true, t: 'b' } },
				{ ...at(0, 3), input: { v: 45000, t: 'd' } },
				{ ...at(0, 4), input: { v: 'site' } },
				{
					...at(0, 5),
					input: { rt: [{ insert: 'a', attributes: { bold: true } }, { insert: 'b' }] }
				}
			])
			session.commitInput(s1, R[1], C[0], '=B1*2')
			session.commitInput(s1, R[2], C[0], '=Other!A1+1')
			applyStyle(a, s1, { r0: 0, c0: 0, r1: 0, c1: 0 }, { bold: true, fill: '#00FF00' })
			applyStyle(
				a,
				s1,
				{ r0: 0, c0: 1, r1: 0, c1: 1 },
				{
					numFmt: '0.00',
					borders: { t: { style: 'thin', color: '#0000FF' } },
					hAlign: 'center',
					fontFamily: 'Arial',
					fontSize: 14
				}
			)
			merge(a, s1, { r0: 4, c0: 4, r1: 5, c1: 5 })
			setColWidth(a, s1, [C[1]], 140)
			setRowHeight(a, s1, [R[3]], 40)
			setHidden(a, s1, 'row', [R[6]], true)
			setFrozen(a, s1, { rowId: R[1], colId: C[0] })
			setSheetColor(a, s1, 'var(--palette-red)')
			a.transact(() => {
				const wb = getWorkbook(a)
				wb.names.set(generateNameId(), {
					sheetId: s1,
					r0: R[0],
					c0: C[1],
					r1: R[1],
					c1: C[1],
					name: 'Total'
				})
				sh.hyperlinks.set(`${R[0]}_${C[4]}`, { url: 'https://example.com', tooltip: 'go' })
				sh.condFormats.push([
					{
						id: generateRuleId(),
						ranges: [{ sheet: s1, r0: R[0], c0: C[1], r1: R[9], c1: C[1] }],
						kind: 'value',
						op: 'gt',
						a: '10',
						patch: { fill: '#FFFF00' }
					}
				])
				sh.validations.set(generateRuleId(), {
					ranges: [{ sheet: s1, r0: R[1], c0: C[2], r1: R[2], c1: C[2] }],
					type: 'list',
					f1: '"x,y"',
					allowBlank: true
				})
			})
			const blob = await exportXlsx(session)
			expect(blob.type).toContain('spreadsheetml')
			const data = await new Response(blob).arrayBuffer()

			const b = freshDoc()
			await importXlsx(b, data, { locale: 'en', parse })
			const order = readSheetOrder(b)
			expect(order.map((id) => getSheet(b, id)?.name.toString())).toEqual(['Sheet1', 'Other'])
			const bs = getSheet(b, order[0])
			if (!bs) throw new Error('no sheet')
			const r = bs.rowOrder.toArray()
			const c = bs.colOrder.toArray()
			const cell = (y: number, x: number) => bs.cells.get(r[y])?.get(c[x])
			expect(cell(0, 0)).toEqual({ v: 'Name' })
			expect(cell(0, 1)).toEqual({ v: 42 })
			expect(cell(0, 2)).toEqual({ v: true, t: 'b' })
			expect(cell(0, 3)).toEqual({ v: 45000, t: 'd' })
			expect(cell(0, 4)).toEqual({ v: 'site' })
			expect(cell(0, 5)).toEqual({
				rt: [{ insert: 'a', attributes: { bold: true } }, { insert: 'b' }]
			})
			expect(bs.map.get('color')).toBe('#D92626')

			const sb = createSheetSession(b, { locale: 'en', schedule: sync })
			try {
				expect(sb.formulaText(order[0], r[1], c[0])).toBe('=B1*2')
				expect(sb.formulaText(order[0], r[2], c[0])).toBe('=Other!A1+1')
				expect(sb.value(order[0], r[1], c[0])).toBe(84)
			} finally {
				sb.dispose()
			}

			const wb = getWorkbook(b)
			expect(resolveStyle(wb.styleReg, bs, r[0], c[0])).toEqual({
				bold: true,
				fill: '#00FF00'
			})
			expect(resolveStyle(wb.styleReg, bs, r[0], c[1])).toEqual({
				numFmt: '0.00',
				borders: { t: { style: 'thin', color: '#0000FF' } },
				hAlign: 'center',
				fontFamily: 'Arial',
				fontSize: 14
			})
			expect(bs.merges.get(`${r[4]}_${c[4]}`)).toEqual({
				startRow: r[4],
				endRow: r[5],
				startCol: c[4],
				endCol: c[5]
			})
			expect(bs.colWidths.get(c[1])).toBe(140)
			expect(bs.rowHeights.get(r[3])).toBe(40)
			expect(bs.hiddenRows.get(r[6])).toBe(true)
			expect(bs.frozen.get('rowId')).toBe(r[1])
			expect(bs.frozen.get('colId')).toBe(c[0])
			// ExcelJS writes the tooltip but its reader drops it (only the target is kept)
			expect(bs.hyperlinks.get(`${r[0]}_${c[4]}`)).toEqual({
				url: 'https://example.com'
			})
			expect([...wb.names.values()]).toEqual([
				{ sheetId: order[0], r0: r[0], c0: c[1], r1: r[1], c1: c[1], name: 'Total' }
			])
			const cfs = bs.condFormats.toArray()
			expect(cfs).toHaveLength(1)
			expect(cfs[0]).toMatchObject({
				kind: 'value',
				op: 'gt',
				a: '10',
				patch: { fill: '#FFFF00' }
			})
			const dvs = [...bs.validations.values()]
			expect(dvs).toHaveLength(1)
			expect(dvs[0]).toMatchObject({ type: 'list', f1: '"x,y"', allowBlank: true })
			expect(dvs[0].ranges).toEqual([
				{ sheet: order[0], r0: r[1], c0: c[2], r1: r[2], c1: c[2] }
			])
		} finally {
			session.dispose()
		}
	})

	it('keeps validation limits and a hidden dropdown', async () => {
		const a = freshDoc()
		const [s1] = readSheetOrder(a) as SheetId[]
		const sh = getSheet(a, s1)
		if (!sh) throw new Error('no sheet')
		const session = createSheetSession(a, { locale: 'en', schedule: sync })
		expect(session.commitInput(s1, 9, 9, '=$B$1')).toEqual({})
		const b1 = sh.cells.get(sh.rowOrder.get(9))?.get(sh.colOrder.get(9))
		if (!b1 || !('f' in b1)) throw new Error('no formula')
		const text = 'type="date" operator="hideDropdown"'
		const defs: Omit<ValidationRule, 'ranges'>[] = [
			{ type: 'date', op: 'gt', f1: '45000', prompt: { text } },
			{ type: 'date', op: 'gt', f1: 'TODAY()' },
			{ type: 'whole', op: 'between', f1: '1', f2: b1.f },
			{ type: 'list', f1: '"x,y"', hideDropdown: true },
			{ type: 'list', f1: '"x,y"' }
		]
		a.transact(() => {
			defs.forEach((def, i) => {
				const [r, c] = [sh.rowOrder.get(i), sh.colOrder.get(0)]
				const ranges = [{ sheet: s1, r0: r, c0: c, r1: r, c1: c }]
				sh.validations.set(generateRuleId(), { ...def, ranges })
			})
		})
		try {
			const file = await new Response(await exportXlsx(session)).arrayBuffer()
			const zip = await JSZip.loadAsync(file)
			const xml = (await zip.file('xl/worksheets/sheet1.xml')?.async('string')) ?? ''
			expect(xml).toContain('<formula1>45000</formula1>')
			expect(xml).toContain('<formula1>TODAY()</formula1>')
			expect(xml).toContain('<formula2>$B$1</formula2>')
			expect(xml.match(/ showDropDown="1"/g)).toHaveLength(1)
			expect(xml).not.toContain(' operator="hideDropdown"')

			const b = freshDoc()
			await importXlsx(b, file, { locale: 'en', parse })
			const bs = getSheet(b, readSheetOrder(b)[0])
			const rules = [...(bs?.validations.values() ?? [])]
			expect(rules).toMatchObject(defs.map(({ f2: _, ...def }) => def))
			expect(rules[2].f2).toBeTruthy()
			expect(rules[4].hideDropdown).toBeUndefined()

			const back = createSheetSession(b, { locale: 'en', schedule: sync })
			const again = await JSZip.loadAsync(
				await new Response(await exportXlsx(back)).arrayBuffer()
			)
			back.dispose()
			const xml2 = (await again.file('xl/worksheets/sheet1.xml')?.async('string')) ?? ''
			const dvs = (s: string) => /<dataValidations.*<\/dataValidations>/s.exec(s)?.[0]
			expect(dvs(xml2)).toBe(dvs(xml))
		} finally {
			session.dispose()
		}
	})

	it('keeps rgb() colours, as pasted HTML brings them', async () => {
		const a = freshDoc()
		const [s1] = readSheetOrder(a) as SheetId[]
		const colors = [
			{ color: 'rgb(255, 0, 0)', fill: 'rgb(0, 255, 0)' },
			{ color: 'rgba(300, 0, 16, 0.5)', fill: 'rgba(0, 0, 0, 0)' },
			{ color: 'rgb(1, 2.5, .5)' },
			{ color: `rgb(${'1'.repeat(200_000)}`, bold: true }
		]
		colors.forEach((style, c) => {
			applyStyle(a, s1, { r0: 0, c0: c, r1: 0, c1: c }, style)
		})
		const session = createSheetSession(a, { locale: 'en', schedule: sync })
		try {
			const b = freshDoc()
			const start = performance.now()
			const data = await new Response(await exportXlsx(session)).arrayBuffer()
			expect(performance.now() - start).toBeLessThan(2000)
			await importXlsx(b, data, { locale: 'en', parse })
			const bs = getSheet(b, readSheetOrder(b)[0])
			if (!bs) throw new Error('no sheet')
			const styleAt = (c: number) =>
				resolveStyle(getWorkbook(b).styleReg, bs, bs.rowOrder.get(0), bs.colOrder.get(c))
			expect(styleAt(0)).toEqual({ color: '#FF0000', fill: '#00FF00' })
			expect(styleAt(1)).toEqual({ color: '#FF0010' })
			expect(styleAt(2)).toEqual({ color: '#010301' })
			expect(styleAt(3)).toEqual({ bold: true })
		} finally {
			session.dispose()
		}
	})

	it('prefixes functions newer than Excel 2007 in the file only', async () => {
		const a = freshDoc()
		const [s1] = readSheetOrder(a) as SheetId[]
		addSheet(a, 'My IFS(1)')
		const session = createSheetSession(a, { locale: 'en', schedule: sync })
		const b = new Y.Doc()
		// [formula, its text in the file]
		const cases = [
			['=VAR.S(1,2)+NORM.S.DIST(1,TRUE)', '_xlfn.VAR.S(1,2)+_xlfn.NORM.S.DIST(1,TRUE)'],
			['=IFS(TRUE,"say ""IFS(""")&"XOR("', '_xlfn.IFS(TRUE,"say ""IFS(""")&"XOR("'],
			["=SUM('My IFS(1)'!A1,DAYS(2,1))", "SUM('My IFS(1)'!A1,_xlfn.DAYS(2,1))"],
			['=ERROR.TYPE(NA())+STDEV(1,2)', 'ERROR.TYPE(NA())+STDEV(1,2)']
		]
		try {
			cases.forEach(([f], r) => {
				expect(session.commitInput(s1, r, 0, f)).toEqual({})
			})
			const file = await new Response(await exportXlsx(session)).arrayBuffer()
			const wb = new ExcelJS.Workbook()
			await wb.xlsx.load(file)
			await importXlsx(b, file, { locale: 'en', parse })
			const back = createSheetSession(b, { locale: 'en', schedule: sync })
			const [i1] = readSheetOrder(b) as SheetId[]
			const ax = back.axis(i1)
			cases.forEach(([f, text], r) => {
				expect(wb.worksheets[0].getCell(r + 1, 1).formula).toBe(text)
				const row = ax?.rows.idAt(r)
				const col = ax?.cols.idAt(0)
				if (!row || !col) throw new Error('no cell')
				expect(back.formulaText(i1, row, col)).toBe(f)
			})
			back.dispose()
		} finally {
			session.dispose()
		}
	})

	it('gives every sheet a name Excel accepts, also in formulas', async () => {
		const a = freshDoc()
		const [s1] = readSheetOrder(a) as SheetId[]
		const long = 'x'.repeat(40)
		for (const n of ['a/b', 'History', 'sheet1', long, `${long}y`, "'"]) addSheet(a, n)
		const session = createSheetSession(a, { locale: 'en', schedule: sync })
		const b = new Y.Doc()
		try {
			expect(session.commitInput(readSheetOrder(a)[1] as SheetId, 0, 0, '5')).toEqual({})
			expect(session.commitInput(s1, 0, 0, "='a/b'!A1+1")).toEqual({})
			const file = await new Response(await exportXlsx(session)).arrayBuffer()
			await importXlsx(b, file, { locale: 'en', parse })
		} finally {
			session.dispose()
		}
		const back = createSheetSession(b, { locale: 'en', schedule: sync })
		const ids = back.sheetIds()
		expect(ids.map((id) => getSheet(b, id)?.name.toString())).toEqual([
			'Sheet1',
			'a_b',
			'History_',
			'sheet1 (2)',
			'x'.repeat(31),
			`${'x'.repeat(27)} (2)`,
			'Sheet'
		])
		const ax = back.axis(ids[0])
		const row = ax?.rows.idAt(0)
		const col = ax?.cols.idAt(0)
		if (!row || !col) throw new Error('no cell')
		expect(back.formulaText(ids[0], row, col)).toBe('=a_b!A1+1')
		expect(back.value(ids[0], row, col)).toBe(6)
		back.dispose()
	})

	it('keeps the type of linked values, and the formatting of blank cells', async () => {
		const a = freshDoc()
		const [s1] = readSheetOrder(a) as SheetId[]
		const sh = getSheet(a, s1)
		if (!sh) throw new Error('no sheet')
		const R = sh.rowOrder.toArray()
		const C = sh.colOrder.toArray()
		setCells(a, s1, [
			{ row: R[0], col: C[0], input: { v: 5 } },
			{ row: R[0], col: C[1], input: { v: 45000, t: 'd' } },
			{ row: R[0], col: C[2], input: { v: 'text' } }
		])
		a.transact(() => {
			for (const c of [0, 1, 2]) {
				sh.hyperlinks.set(`${R[0]}_${C[c]}`, { url: 'https://example.com' })
			}
			sh.hyperlinks.set(`${R[1]}_${C[0]}`, null as never) // from a broken peer
		})
		const borders = { b: { style: 'thin' as const, color: '#0000FF' } }
		applyStyle(a, s1, { r0: 0, c0: 4, r1: 0, c1: 4 }, { fill: '#00FF00' })
		applyStyle(a, s1, { r0: 7, c0: 2, r1: 7, c1: 2 }, { borders })
		const session = createSheetSession(a, { locale: 'en', schedule: sync })
		const b = freshDoc()
		try {
			const file = await new Response(await exportXlsx(session)).arrayBuffer()
			expect(await importXlsx(b, file, { locale: 'en', parse })).toEqual({ warnings: [] })
		} finally {
			session.dispose()
		}
		const bs = getSheet(b, readSheetOrder(b)[0])
		if (!bs) throw new Error('no sheet')
		const r = bs.rowOrder.toArray()
		const c = bs.colOrder.toArray()
		const row = bs.cells.get(r[0])
		expect([0, 1, 2].map((i) => row?.get(c[i]))).toEqual([
			{ v: 5 },
			{ v: 45000, t: 'd' },
			{ v: 'text' }
		])
		expect([...bs.hyperlinks.keys()]).toEqual([`${r[0]}_${c[2]}`])
		const { styleReg } = getWorkbook(b)
		expect(resolveStyle(styleReg, bs, r[0], c[4])).toEqual({ fill: '#00FF00' })
		expect(resolveStyle(styleReg, bs, r[7], c[2])).toEqual({ borders })
		expect(row?.size).toBe(3)
	})

	it('keeps an un-bolded cell in a bold column, and shows date formulas as dates', async () => {
		const a = freshDoc()
		const [id] = readSheetOrder(a) as SheetId[]
		const session = createSheetSession(a, { locale: 'en', schedule: sync })
		try {
			session.commitInput(id, 0, 1, 'plain')
			session.commitInput(id, 1, 1, 'bold')
			session.commitInput(id, 0, 3, '=DATE(2026,1,1)')
			applyStyle(a, id, { r0: 0, c0: 1, r1: Number.POSITIVE_INFINITY, c1: 1 }, { bold: true })
			clearStyle(a, id, { r0: 0, c0: 1, r1: 0, c1: 1 })
			const data = await new Response(await exportXlsx(session)).arrayBuffer()
			const b = freshDoc()
			await importXlsx(b, data, { locale: 'en', parse })
			const bs = getSheet(b, readSheetOrder(b)[0])
			if (!bs) throw new Error('no sheet')
			const style = (r: number, c: number) =>
				resolveStyle(getWorkbook(b).styleReg, bs, bs.rowOrder.get(r), bs.colOrder.get(c))
			expect([style(0, 1), style(1, 1)]).toEqual([{}, { bold: true }])
			expect(style(0, 3)).toEqual({ numFmt: 'm/d/yyyy' })
		} finally {
			session.dispose()
		}
	})

	it('keeps whether a validation shows its error alert', async () => {
		const a = freshDoc()
		const [id] = readSheetOrder(a) as SheetId[]
		const sh = getSheet(a, id)
		if (!sh) throw new Error('no sheet')
		const R = sh.rowOrder.toArray()
		const C = sh.colOrder.toArray()
		const at = (r: number) => ({
			ranges: [{ sheet: id, r0: R[r], c0: C[0], r1: R[r], c1: C[0] }],
			type: 'whole' as const,
			f1: '1',
			f2: '5'
		})
		sh.validations.set(generateRuleId(), at(0)) // no `error`: a plain stop
		sh.validations.set(generateRuleId(), { ...at(1), noAlert: true })
		sh.validations.set(generateRuleId(), {
			...at(2),
			error: { style: 'warning', title: 'T', text: 'X' }
		})
		const session = createSheetSession(a, { locale: 'en', schedule: sync })
		try {
			const b = freshDoc()
			const data = await new Response(await exportXlsx(session)).arrayBuffer()
			await importXlsx(b, data, { locale: 'en', parse })
			const bs = getSheet(b, readSheetOrder(b)[0])
			const rows = bs?.rowOrder.toArray() ?? []
			const got = [...(bs?.validations.values() ?? [])]
				.sort((x, y) => rows.indexOf(x.ranges[0].r0) - rows.indexOf(y.ranges[0].r0))
				.map((r) => [r.noAlert, r.error?.style, r.error?.text])
			expect(got).toEqual([
				[undefined, 'stop', undefined],
				[true, undefined, undefined],
				[undefined, 'warning', 'X']
			])
		} finally {
			session.dispose()
		}
	})

	it('exports a validation over many cells as one range', async () => {
		const a = freshDoc()
		const [id] = readSheetOrder(a) as SheetId[]
		insertRows(a, id, 0, 4000)
		const sh = getSheet(a, id)
		if (!sh) throw new Error('no sheet')
		const R = sh.rowOrder.toArray()
		const C = sh.colOrder.toArray()
		expect(R.length * C.length).toBeGreaterThan(100_000)
		const range = { sheet: id, r0: R[0], c0: C[0], r1: R[R.length - 1], c1: C[C.length - 1] }
		sh.validations.set(generateRuleId(), { ranges: [range], type: 'whole', f1: '1', f2: '5' })
		// the import keeps no empty rows past the last cell it reads
		setCells(a, id, [{ row: range.r1, col: range.c1, input: { v: 3 } }])
		const session = createSheetSession(a, { locale: 'en', schedule: sync })
		try {
			const b = freshDoc()
			const data = await new Response(await exportXlsx(session)).arrayBuffer()
			await importXlsx(b, data, { locale: 'en', parse })
			const [bid] = readSheetOrder(b)
			const bs = getSheet(b, bid)
			const [rows, cols] = [bs?.rowOrder.toArray() ?? [], bs?.colOrder.toArray() ?? []]
			expect([rows.length, cols.length]).toEqual([R.length, C.length])
			const rules = [...(bs?.validations.values() ?? [])]
			expect(rules).toHaveLength(1)
			expect(rules[0]).toMatchObject({ type: 'whole', f1: '1', f2: '5' })
			expect(rules[0].ranges).toEqual([
				{ sheet: bid, r0: rows[0], c0: cols[0], r1: rows.at(-1), c1: cols.at(-1) }
			])
		} finally {
			session.dispose()
		}
	}, 60_000)

	describe('validation ranges', () => {
		type Rect = [r0: number, c0: number, r1: number, c1: number]

		/** The `sqref` and first formula of each validation written for `rules`, and the file */
		async function exported(rules: { ranges: Rect[]; f: string }[]) {
			const a = freshDoc()
			const [s1] = readSheetOrder(a) as SheetId[]
			const sh = getSheet(a, s1)
			if (!sh) throw new Error('no sheet')
			const R = sh.rowOrder.toArray()
			const C = sh.colOrder.toArray()
			for (const { ranges, f } of rules) {
				const enc = formulaFromInput(f, readCodecCtx(a, s1))
				if ('error' in enc) throw new Error(enc.error)
				sh.validations.set(generateRuleId(), {
					ranges: ranges.map(([r0, c0, r1, c1]) => ({
						sheet: s1,
						r0: R[r0],
						c0: C[c0],
						r1: R[r1],
						c1: C[c1]
					})),
					type: 'custom',
					f1: enc.f
				})
			}
			const session = createSheetSession(a, { locale: 'en', schedule: sync })
			try {
				const file = await new Response(await exportXlsx(session)).arrayBuffer()
				const zip = await JSZip.loadAsync(file)
				const xml = (await zip.file('xl/worksheets/sheet1.xml')?.async('string')) ?? ''
				const tags = xml.matchAll(/sqref="([^"]*)"><formula1>([^<]*)<\/formula1>/g)
				return { file, dvs: Object.fromEntries(Array.from(tags, (m) => [m[1], m[2]])) }
			} finally {
				session.dispose()
			}
		}

		it('writes a relative formula once, for the top-left cell', async () => {
			const { file, dvs } = await exported([{ ranges: [[1, 0, 19, 0]], f: '=A2>0' }])
			expect(dvs).toEqual({ 'A2:A20': 'A2&gt;0' })
			const b = freshDoc()
			await importXlsx(b, file, { locale: 'en', parse })
			expect(getSheet(b, readSheetOrder(b)[0])?.validations.size).toBe(1)
		})

		it('shifts the formula to each range', async () => {
			const ranges: Rect[] = [
				[1, 0, 2, 0],
				[1, 2, 2, 2]
			]
			const { dvs } = await exported([{ ranges, f: '=A2>0' }])
			expect(dvs).toEqual({ 'A2:A3': 'A2&gt;0', 'C2:C3': 'C2&gt;0' })
		})

		it('gives an overlap to the first rule only', async () => {
			const { dvs } = await exported([
				{ ranges: [[2, 0, 3, 0]], f: '=A3>1' },
				{ ranges: [[0, 0, 5, 0]], f: '=A1>2' }
			])
			expect(dvs).toEqual({ 'A3:A4': 'A3&gt;1', 'A1:A2': 'A1&gt;2', 'A5:A6': 'A5&gt;2' })
		})

		it('writes a reference shifted past the last row as an address', async () => {
			const ranges: Rect[] = [
				[0, 0, 0, 0],
				[99, 0, 99, 0]
			]
			const { dvs } = await exported([{ ranges, f: '=A5>0' }])
			expect(dvs).toEqual({ 'A1:A1': 'A5&gt;0', 'A100:A100': 'A104&gt;0' })
		})
	})

	it('exports one of two overlapping merges, the one a repair keeps', async () => {
		const a = freshDoc()
		const [s1] = readSheetOrder(a) as SheetId[]
		const sh = getSheet(a, s1)
		if (!sh) throw new Error('no sheet')
		const R = sh.rowOrder.toArray()
		const C = sh.colOrder.toArray()
		const put = (r: number, c: number) =>
			sh.merges.set(cellKey(R[r], C[c]), {
				startRow: R[r],
				startCol: C[c],
				endRow: R[r + 1],
				endCol: C[c + 1]
			})
		a.transact(() => {
			put(0, 0)
			put(1, 1)
		})
		const session = createSheetSession(a, { locale: 'en', schedule: sync })
		const b = freshDoc()
		try {
			const file = await new Response(await exportXlsx(session)).arrayBuffer()
			expect(sh.merges.size).toBe(2) // an export writes nothing
			await importXlsx(b, file, { locale: 'en', parse })
		} finally {
			session.dispose()
		}
		sweepSheet(sh)
		const at = (doc: Y.Doc) => {
			const s = getSheet(doc, readSheetOrder(doc)[0])
			if (!s) throw new Error('no sheet')
			const { rows, cols } = readSheetAxis(s)
			return readMerges(s).map(([, m]) => mergeRankRange(m, rows, cols))
		}
		expect(at(b)).toHaveLength(1)
		expect(at(b)).toEqual(at(a))
	})

	it('keeps "contains" rules, also with a quote in the text', async () => {
		const { yDoc, s, sheet, ids } = openSheet()
		const [a, b] = [ids(0, 0), ids(9, 0)]
		const ranges = [{ sheet, r0: a.row, c0: a.col, r1: b.row, c1: b.col }]
		const texts = ['abc', 'a"b']
		for (const text of texts) {
			addCFRule(yDoc, sheet, {
				kind: 'text',
				op: 'contains',
				text,
				ranges,
				patch: { bold: true }
			})
		}
		const file = await new Response(await exportXlsx(s)).arrayBuffer()
		const back = freshDoc()
		expect(await importXlsx(back, file, { locale: 'en', parse })).toEqual({ warnings: [] })
		const rules = getSheet(back, readSheetOrder(back)[0])?.condFormats.toArray()
		expect(rules).toMatchObject(texts.map((text) => ({ kind: 'text', op: 'contains', text })))
	})

	it('skips a validation without a type', async () => {
		const { yDoc, s, sheet, ids } = openSheet()
		const { row, col } = ids(0, 0)
		const ranges = [{ sheet, r0: row, c0: col, r1: row, c1: col }]
		const bad = { type: null, ranges } as unknown as ValidationRule
		getSheet(yDoc, sheet)?.validations.set(generateRuleId(), bad)
		const wb = new ExcelJS.Workbook()
		await wb.xlsx.load(await new Response(await exportXlsx(s)).arrayBuffer())
		expect(wb.worksheets[0].getCell('A1').dataValidation).toBeUndefined()
	})

	it('leaves out a list longer than Excel takes', async () => {
		const { yDoc, s, sheet, ids } = openSheet()
		for (const [r, n] of [255, 256].entries()) {
			const { row, col } = ids(r, 0)
			getSheet(yDoc, sheet)?.validations.set(generateRuleId(), {
				ranges: [{ sheet, r0: row, c0: col, r1: row, c1: col }],
				type: 'list',
				f1: `"${'x'.repeat(n)}"`
			})
		}
		const wb = new ExcelJS.Workbook()
		await wb.xlsx.load(await new Response(await exportXlsx(s)).arrayBuffer())
		const ws = wb.worksheets[0]
		expect(ws.getCell('A1').dataValidation?.formulae).toEqual([`"${'x'.repeat(255)}"`])
		expect(ws.getCell('A2').dataValidation).toBeUndefined()
	})

	it('exports a call that reaches outside the workbook as its value', async () => {
		const { s, put } = openSheet()
		const outside = [
			'=WEBSERVICE("http://x")',
			'=1+image("http://x")',
			'=_xlfn.WEBSERVICE("http://x")',
			'=CALL("a","b","c")',
			'=REGISTER.ID("a","b")',
			'=RTD("a",,"b")'
		]
		const kept = ['="WEBSERVICE("&"a"', '=MYCALL(1)', '=FOOBAR(1)']
		for (const [r, f] of [...outside, ...kept].entries()) expect(put(r, 0, f)).toEqual({})
		const wb = new ExcelJS.Workbook()
		await wb.xlsx.load(await new Response(await exportXlsx(s)).arrayBuffer())
		const formulas = [...outside, ...kept].map(
			(_, r) => wb.worksheets[0].getCell(r + 1, 1).formula
		)
		expect(formulas).toEqual([...outside.map(() => undefined), ...kept.map((f) => f.slice(1))])
		expect(wb.worksheets[0].getCell('A1').value).toEqual({ error: '#NAME?' })
	})

	it('writes no formula that the engine cannot read', async () => {
		const { yDoc, s, sheet, ids, put } = openSheet()
		addSheet(yDoc, 'Other')
		const evil = "cmd|'/c calc'!A0"
		const good = ['=A5+$B$6', '=Other!A1+1', '=SUM(Good)', '=SUM(A5:A1048576)', '=SUM(C:C)']
		const wb = getWorkbook(yDoc)
		const { row, col } = ids(0, 0)
		const anchor = { sheetId: sheet, r0: row, c0: col, r1: row, c1: col }
		const evilName = generateNameId()
		wb.names.set(evilName, { ...anchor, name: evil })
		wb.names.set(generateNameId(), { ...anchor, name: 'Good' })
		good.forEach((f, r) => {
			expect(put(r, 3, f)).toEqual({})
		})
		const bad = [evil, `=${evil}`, `⟦x:${evil}⟧`, `SUM(⟦x:${evil}⟧,1)`, `⟦n:${evilName}⟧`]
		setCells(
			yDoc,
			sheet,
			bad.map((f, r) => ({ ...ids(r, 4), input: { f } }))
		)
		const ranges = [{ sheet, r0: row, c0: col, r1: row, c1: col }]
		for (const f of bad) {
			addCFRule(yDoc, sheet, { kind: 'formula', f, ranges, patch: { bold: true } })
			addCFRule(yDoc, sheet, {
				kind: 'value',
				op: 'between',
				a: '1',
				b: f,
				ranges,
				patch: { bold: true }
			})
			const rule: ValidationRule = { ranges, type: 'whole', op: 'gt', f1: f }
			getSheet(yDoc, sheet)?.validations.set(generateRuleId(), rule)
		}
		const file = await new Response(await exportXlsx(s)).arrayBuffer()
		const zip = await JSZip.loadAsync(file)
		for (const part of Object.values(zip.files)) {
			expect(await part.async('string')).not.toMatch(/cmd|calc'/)
		}
		const out = new ExcelJS.Workbook()
		await out.xlsx.load(file)
		const ws = out.worksheets[0]
		bad.forEach((_, r) => {
			const cell = ws.getCell(r + 1, 5)
			expect(cell.formula).toBeUndefined()
			// the name itself works: it refers to the blank A1
			expect(cell.value).toEqual(r === 4 ? 0 : { error: expect.stringMatching(/^#/) })
		})
		expect(ws.getCell('A1').dataValidation).toBeUndefined()

		const b = new Y.Doc()
		await importXlsx(b, file, { locale: 'en', parse })
		const back = openSheet({ yDoc: b })
		expect(good.map((_, r) => back.formula(r, 3))).toEqual(good)
		expect(getSheet(b, back.sheet)?.condFormats.length).toBe(0)
	})

	it('exports only safe hyperlinks', async () => {
		const a = freshDoc()
		const [s1] = readSheetOrder(a) as SheetId[]
		const sh = getSheet(a, s1)
		if (!sh) throw new Error('no sheet')
		const R = sh.rowOrder.toArray()
		const C = sh.colOrder.toArray()
		a.transact(() => {
			sh.hyperlinks.set(`${R[0]}_${C[0]}`, { url: 'javascript:alert(1)' })
			sh.hyperlinks.set(`${R[1]}_${C[0]}`, { url: '\\\\host\\share' })
			sh.hyperlinks.set(`${R[2]}_${C[0]}`, { url: 'https://example.com' })
		})
		const session = createSheetSession(a, { locale: 'en', schedule: sync })
		try {
			const wb = new ExcelJS.Workbook()
			await wb.xlsx.load(await new Response(await exportXlsx(session)).arrayBuffer())
			const ws = wb.worksheets[0]
			const link = (r: number) =>
				(ws.getCell(r, 1).value as { hyperlink?: string } | null)?.hyperlink
			expect(link(1)).toBeUndefined()
			expect(link(2)).toBeUndefined()
			expect(link(3)).toBe('https://example.com')
		} finally {
			session.dispose()
		}
	})

	it('writes date-times to the exact millisecond', async () => {
		const { yDoc, s, sheet, ids } = openSheet()
		setCells(yDoc, sheet, [{ ...ids(0, 0), input: { v: 45000.001388888886, t: 'd' } }])
		const wb = new ExcelJS.Workbook()
		await wb.xlsx.load(await new Response(await exportXlsx(s)).arrayBuffer())
		const v = wb.worksheets[0].getCell('A1').value as Date
		expect(v.toISOString()).toBe('2023-03-15T00:02:00.000Z')
	})

	describe('of a sheet still calculating', () => {
		/** One formula per slice, each in its own task */
		const open = () => {
			const { yDoc, put } = openSheet()
			put(0, 0, '1')
			for (let r = 1; r < 10; r++) put(r, 0, `=A${r}+1`)
			const session = createSheetSession(yDoc, {
				locale: 'en',
				schedule: (fn) => {
					const id = setTimeout(fn)
					return () => clearTimeout(id)
				},
				engine: { sliceMs: 0 }
			})
			expect(session.calculating()).toBe(true)
			return session
		}

		it('writes the final values', async () => {
			const session = open()
			try {
				const wb = new ExcelJS.Workbook()
				await wb.xlsx.load(await new Response(await exportXlsx(session)).arrayBuffer())
				const ws = wb.worksheets[0]
				const results = Array.from({ length: 9 }, (_, i) => ws.getCell(i + 2, 1).result)
				expect(results).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10])
			} finally {
				session.dispose()
			}
		})

		it('fails when the sheet is closed meanwhile', async () => {
			const session = open()
			const blob = exportXlsx(session)
			session.dispose()
			await expect(blob).rejects.toThrow('Closed before the calculation finished')
		})
	})
})

// vim: ts=4
