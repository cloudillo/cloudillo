// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as Y from 'yjs'

import { ensureWorkbook, getSheet, getWorkbook, readSheetOrder, resolveStyle } from '../crdt/doc'
import { addName, addSheet, applyStyle, setCells } from '../crdt/mutations'
import { importXlsx, isEmptyDoc } from '../io/xlsx-import'
import {
	MAX_SHEETS,
	markValidations,
	type ParsedXlsx,
	parseXlsx,
	scanZip,
	sheetTagScanner
} from '../io/xlsx-parse'
import type { XlsxRequest, XlsxResponse } from '../io/xlsx-worker'
import { formatCellA1 } from '../model/a1'
import { type ColId, cellKey, END_ROW, type RowId, type SheetId, START_ROW } from '../model/ids'
import { createSheetSession } from '../session/session'
import { openSheet, sync } from './helpers'

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

async function build(fill: (wb: ExcelJS.Workbook) => void): Promise<ArrayBuffer> {
	const wb = new ExcelJS.Workbook()
	fill(wb)
	const buf = await wb.xlsx.writeBuffer()
	return buf as unknown as ArrayBuffer
}

function freshDoc(): Y.Doc {
	const doc = new Y.Doc()
	ensureWorkbook(doc, 'en')
	return doc
}

/** The worker's parser, in-process. A worker posts its result, so each must be cloneable */
async function parse(...args: Parameters<typeof parseXlsx>): Promise<ParsedXlsx> {
	const result = await parseXlsx(...args)
	structuredClone(result)
	return result
}

function crc32(b: Uint8Array): number {
	let c = -1
	for (const x of b) {
		c ^= x
		for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0)
	}
	return ~c >>> 0
}

/** A zip of stored entries. Names may repeat; `extra` is the extra field of the central directory */
function storedZip(files: [path: string, text: string, extra?: Uint8Array][]): ArrayBuffer {
	const enc = new TextEncoder()
	const local: Uint8Array[] = []
	const central: Uint8Array[] = []
	let at = 0
	for (const [path, text, extra = new Uint8Array(0)] of files) {
		const [name, body] = [enc.encode(path), enc.encode(text)]
		const head = new DataView(new ArrayBuffer(30))
		const dir = new DataView(new ArrayBuffer(46))
		head.setUint32(0, 0x04034b50, true)
		dir.setUint32(0, 0x02014b50, true)
		for (const [v, o] of [
			[head, 14],
			[dir, 16]
		] as const) {
			v.setUint32(o, crc32(body), true)
			v.setUint32(o + 4, body.length, true)
			v.setUint32(o + 8, body.length, true)
			v.setUint16(o + 12, name.length, true)
		}
		dir.setUint16(30, extra.length, true)
		dir.setUint32(42, at, true)
		local.push(new Uint8Array(head.buffer), name, body)
		central.push(new Uint8Array(dir.buffer), name, extra)
		at += 30 + name.length + body.length
	}
	const size = central.reduce((n, b) => n + b.length, 0)
	const end = new DataView(new ArrayBuffer(22))
	end.setUint32(0, 0x06054b50, true)
	end.setUint16(8, files.length, true)
	end.setUint16(10, files.length, true)
	end.setUint32(12, size, true)
	end.setUint32(16, at, true)
	const parts = [...local, ...central, new Uint8Array(end.buffer)]
	const out = new Uint8Array(at + size + 22)
	let o = 0
	for (const p of parts) {
		out.set(p, o)
		o += p.length
	}
	return out.buffer
}

describe('importXlsx', () => {
	it('imports values, formulas, styles, structure and rules', async () => {
		const data = await build((wb) => {
			const a = wb.addWorksheet('Data', {
				views: [{ state: 'frozen', xSplit: 1, ySplit: 2 }],
				properties: { tabColor: { argb: 'FFFF0000' } }
			})
			a.getCell('A1').value = 'Name'
			a.getCell('B1').value = 42
			a.getCell('C1').value = true
			a.getCell('A2').value = { formula: 'B1*2', result: 84 }
			a.getCell('A3').value = { formula: 'Other!A1+1', result: 0 }
			a.getCell('A4').value = { formula: 'SUM(B1:', result: 0 }
			a.getCell('A5').value = { formula: 'SUM(Total)', result: 0 }
			a.getCell('D1').value = { text: 'site', hyperlink: 'https://example.com' }
			a.getCell('A1').font = {
				bold: true,
				color: { theme: 4, tint: 0.5 }
			} as Partial<ExcelJS.Font>
			a.getCell('A1').fill = {
				type: 'pattern',
				pattern: 'solid',
				fgColor: { argb: 'FF00FF00' }
			}
			a.getCell('B1').border = { top: { style: 'thin', color: { argb: 'FF0000FF' } } }
			a.getCell('B1').numFmt = '0.00'
			a.mergeCells('E1:F2')
			a.getColumn(2).width = 20
			a.getRow(3).hidden = true
			a.addConditionalFormatting({
				ref: 'B1:B10',
				rules: [
					{
						type: 'cellIs',
						operator: 'greaterThan',
						priority: 1,
						formulae: ['10'],
						style: {
							fill: {
								type: 'pattern',
								pattern: 'solid',
								bgColor: { argb: 'FFFFFF00' }
							}
						}
					}
				]
			})
			a.getCell('C2').dataValidation = { type: 'list', formulae: ['"x,y"'], allowBlank: true }
			a.getCell('C3').dataValidation = a.getCell('C2').dataValidation
			wb.addWorksheet('Other').getCell('A1').value = 5
			wb.definedNames.add('Data!$B$1:$B$2', 'Total')
		})

		const doc = freshDoc()
		expect(isEmptyDoc(doc)).toBe(true)
		// `names` spread: the clone's Map is of another realm in jest, which `toEqual` minds
		const plain = (p: ParsedXlsx) => ({ ...p, names: [...p.names] })
		const parsed = await parseXlsx(data)
		expect(plain(structuredClone(parsed))).toEqual(plain(parsed))

		const { warnings } = await importXlsx(doc, data, { locale: 'en', parse })
		expect(warnings).toContain('Some formulas could not be parsed and show #REF!')

		const order = readSheetOrder(doc)
		expect(order).toHaveLength(2)
		const sh = getSheet(doc, order[0])
		if (!sh) throw new Error('no sheet')
		expect(sh.name.toString()).toBe('Data')
		expect(getSheet(doc, order[1])?.name.toString()).toBe('Other')
		expect(sh.map.get('color')).toBe('#FF0000')

		const rows = sh.rowOrder.toArray()
		const cols = sh.colOrder.toArray()
		const cell = (r: number, c: number) => sh.cells.get(rows[r])?.get(cols[c])
		expect(cell(0, 0)).toEqual({ v: 'Name' })
		expect(cell(0, 1)).toEqual({ v: 42 })
		expect(cell(0, 2)).toEqual({ v: true, t: 'b' })
		expect(cell(0, 3)).toEqual({ v: 'site' })

		const session = createSheetSession(doc, { locale: 'en', schedule: sync })
		try {
			const disp = (r: number) => session.formulaText(order[0], rows[r], cols[0])
			expect(disp(1)).toBe('=B1*2')
			expect(disp(2)).toBe('=Other!A1+1')
			expect(disp(4)).toBe('=SUM(Total)')
			const bad = cell(3, 0)
			expect(bad && 'f' in bad && bad.f).toContain('⟦x:SUM(B1:⟧')
		} finally {
			session.dispose()
		}

		const wb = getWorkbook(doc)
		const s00 = resolveStyle(wb.styleReg, sh, rows[0], cols[0])
		expect(s00.bold).toBe(true)
		expect(s00.fill).toBe('#00FF00')
		expect(s00.color).toBe('#A2B9E2')
		const s01 = resolveStyle(wb.styleReg, sh, rows[0], cols[1])
		expect(s01.numFmt).toBe('0.00')
		expect(s01.borders?.t).toEqual({ style: 'thin', color: '#0000FF' })

		expect(sh.merges.get(`${rows[0]}_${cols[4]}`)).toEqual({
			startRow: rows[0],
			endRow: rows[1],
			startCol: cols[4],
			endCol: cols[5]
		})
		expect(sh.colWidths.get(cols[1])).toBe(140)
		expect(sh.hiddenRows.get(rows[2])).toBe(true)
		expect(sh.frozen.get('rowId')).toBe(rows[1])
		expect(sh.frozen.get('colId')).toBe(cols[0])
		expect(sh.hyperlinks.get(`${rows[0]}_${cols[3]}`)).toEqual({ url: 'https://example.com' })

		const names = [...wb.names.values()]
		expect(names).toEqual([
			{ sheetId: order[0], r0: rows[0], c0: cols[1], r1: rows[1], c1: cols[1], name: 'Total' }
		])

		const cfs = sh.condFormats.toArray()
		expect(cfs).toHaveLength(1)
		expect(cfs[0]).toMatchObject({
			kind: 'value',
			op: 'gt',
			a: '10',
			patch: { fill: '#FFFF00' }
		})
		expect(cfs[0].ranges[0]).toEqual({
			sheet: order[0],
			r0: rows[0],
			c0: cols[1],
			r1: rows[9],
			c1: cols[1]
		})

		const dvs = [...sh.validations.values()]
		expect(dvs).toHaveLength(1)
		expect(dvs[0]).toMatchObject({ type: 'list', f1: '"x,y"', allowBlank: true })
		expect(dvs[0].ranges).toEqual([
			{ sheet: order[0], r0: rows[1], c0: cols[2], r1: rows[2], c1: cols[2] }
		])
	})

	it('refuses a non-empty document and leaves it untouched', async () => {
		const data = await build((wb) => {
			wb.addWorksheet('S').getCell('A1').value = 1
		})
		const doc = freshDoc()
		const [id] = readSheetOrder(doc)
		const sh = getSheet(doc, id as SheetId)
		if (!sh) throw new Error('no sheet')
		setCells(doc, id, [
			{ row: sh.rowOrder.get(0), col: sh.colOrder.get(0), input: { v: 'keep' } }
		])
		await expect(importXlsx(doc, data, { locale: 'en', parse })).rejects.toThrow(
			'Import needs an empty document'
		)
		expect(readSheetOrder(doc)).toEqual([id])
	})

	it('writes nothing while the document may be behind the server', async () => {
		const data = await build((wb) => {
			wb.addWorksheet('S').getCell('A1').value = 1
		})
		const doc = freshDoc()
		const before = Y.encodeStateAsUpdate(doc)
		let synced = false
		const run = () => importXlsx(doc, data, { locale: 'en', parse, isSynced: () => synced })
		await expect(run()).rejects.toThrow('Connect to the server to import')
		synced = true
		const running = run()
		synced = false // the connection drops during the parsing
		await expect(running).rejects.toThrow('Connect to the server to import')
		expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
		synced = true
		await run()
		expect(isEmptyDoc(doc)).toBe(false)
	})

	it('writes nothing when write access is lost during the parsing', async () => {
		const data = await build((wb) => {
			wb.addWorksheet('S').getCell('A1').value = 1
		})
		const doc = freshDoc()
		const before = Y.encodeStateAsUpdate(doc)
		let allowed = true
		const running = importXlsx(doc, data, { locale: 'en', parse, canWrite: () => allowed })
		allowed = false
		await expect(running).rejects.toThrow('Import failed')
		expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
	})

	it('treats formatting, extra sheets and names as content', async () => {
		const data = await build((wb) => {
			wb.addWorksheet('S').getCell('A1').value = 1
		})
		const cases: [string, (doc: Y.Doc, id: SheetId) => void][] = [
			[
				'style',
				(doc, id) => applyStyle(doc, id, { r0: 0, c0: 0, r1: 0, c1: 0 }, { bold: true })
			],
			['sheet', (doc) => addSheet(doc, 'Two')],
			[
				'name',
				(doc, id) => {
					const sh = getSheet(doc, id)
					if (!sh) throw new Error('no sheet')
					const r = sh.rowOrder.get(0)
					const c = sh.colOrder.get(0)
					addName(doc, 'N', { sheet: id, r0: r, c0: c, r1: r, c1: c })
				}
			]
		]
		for (const [label, mutate] of cases) {
			const doc = freshDoc()
			expect(isEmptyDoc(doc)).toBe(true)
			const [id] = readSheetOrder(doc) as SheetId[]
			mutate(doc, id)
			const order = readSheetOrder(doc)
			expect([label, isEmptyDoc(doc)]).toEqual([label, false])
			await expect(importXlsx(doc, data, { locale: 'en', parse })).rejects.toThrow(
				'Import needs an empty document'
			)
			expect(readSheetOrder(doc)).toEqual(order)
		}
	})

	it('splits a large import into updates under the 4 MiB frame cap', async () => {
		const n = 60_000
		const data = await build((wb) => {
			const ws = wb.addWorksheet('Big')
			for (let r = 1; r <= n; r++) ws.getCell(r, 1).value = r
			ws.getCell(1, 2).value = { formula: 'A1*2' } as ExcelJS.CellFormulaValue
		})
		const doc = freshDoc()
		const sizes: number[] = []
		doc.on('update', (u: Uint8Array) => {
			sizes.push(u.length)
		})
		await importXlsx(doc, data, { locale: 'en', parse })
		expect(sizes.length).toBeGreaterThan(1)
		for (const s of sizes) expect(s).toBeLessThan(4 * 1024 * 1024)

		const [id] = readSheetOrder(doc)
		const sh = getSheet(doc, id as SheetId)
		if (!sh) throw new Error('no sheet')
		const rows = sh.rowOrder.toArray()
		const cols = sh.colOrder.toArray()
		expect(sh.cells.get(rows[0])?.get(cols[0])).toEqual({ v: 1 })
		expect(sh.cells.get(rows[n - 1])?.get(cols[0])).toEqual({ v: n })
		const session = createSheetSession(doc, { locale: 'en', schedule: sync })
		try {
			expect(session.formulaText(id as SheetId, rows[0], cols[1])).toBe('=A1*2')
		} finally {
			session.dispose()
		}
	})
	it('keeps an unstyled cell plain in a styled row or column', async () => {
		const data = await build((wb) => {
			const ws = wb.addWorksheet('S')
			ws.getColumn(2).font = { bold: true }
			ws.getRow(3).font = { italic: true }
			ws.getCell('A1').value = 'plain'
			ws.getCell('B1').value = 'plain'
			ws.getCell('B1').style = {}
			ws.getCell('B2').value = 'bold'
			ws.getCell('C3').value = 'plain'
			ws.getCell('C3').style = {}
		})
		const doc = freshDoc()
		await importXlsx(doc, data, { locale: 'en', parse })
		const sh = getSheet(doc, readSheetOrder(doc)[0])
		if (!sh) throw new Error('no sheet')
		const style = (r: number, c: number) =>
			resolveStyle(getWorkbook(doc).styleReg, sh, sh.rowOrder.get(r), sh.colOrder.get(c))
		expect([style(0, 0), style(0, 1), style(2, 2)]).toEqual([{}, {}, {}])
		expect([style(1, 1), style(5, 1)]).toEqual([{ bold: true }, { bold: true }])
		expect(style(2, 5)).toEqual({ italic: true })
		expect(sh.styles.has(cellKey(sh.rowOrder.get(0), sh.colOrder.get(0)))).toBe(false)
	})

	it('keeps a merge master value out of the cells it covers', async () => {
		const data = await build((wb) => {
			const ws = wb.addWorksheet('M')
			ws.getCell('A1').value = 5
			ws.mergeCells('A1:B1')
			ws.getCell('C1').value = { formula: 'SUM(A1:B1)' } as ExcelJS.CellFormulaValue
		})
		const doc = freshDoc()
		await importXlsx(doc, data, { locale: 'en', parse })
		const [id] = readSheetOrder(doc)
		const sh = getSheet(doc, id as SheetId)
		if (!sh) throw new Error('no sheet')
		const r = sh.rowOrder.get(0)
		const cols = sh.colOrder.toArray()
		expect(sh.cells.get(r)?.get(cols[1])).toBeUndefined()
		const session = createSheetSession(doc, { locale: 'en', schedule: sync })
		try {
			expect(session.display(id as SheetId, r, cols[2]).text).toBe('5')
		} finally {
			session.dispose()
		}
	})

	it('rejects a zip whose central directory names an entry that is not there', async () => {
		// one empty central directory entry declaring 1 GiB, then the EOCD record: JSZip finds no local
		// header, so neither the scan nor ExcelJS can load it
		const buf = new ArrayBuffer(46 + 22)
		const dv = new DataView(buf)
		dv.setUint32(0, 0x02014b50, true)
		dv.setUint32(24, 1024 * 1024 * 1024, true)
		dv.setUint32(46, 0x06054b50, true)
		dv.setUint16(46 + 10, 1, true)
		dv.setUint32(46 + 12, 46, true)
		dv.setUint32(46 + 16, 0, true)
		expect((await scanZip(buf, 1024 * 1024)).zip).toBeUndefined()
		await expect(importXlsx(freshDoc(), buf, { locale: 'en', parse })).rejects.toThrow(
			'Corrupted zip'
		)
	})

	/** One deflated entry "a" of 1 MiB zeros, then `junk`, whose headers declare `declared` bytes */
	const lyingZip = async (junk: number[] = [], declared = 10) => {
		const deflated = await new Response(
			new Blob([new Uint8Array(1024 * 1024)])
				.stream()
				.pipeThrough(new CompressionStream('deflate-raw'))
		).arrayBuffer()
		const body = new Uint8Array([...new Uint8Array(deflated), ...junk])
		const cdOff = 31 + body.length
		const zip = new Uint8Array(cdOff + 47 + 22)
		const dv = new DataView(zip.buffer)
		const name = 97 // 'a'
		dv.setUint32(0, 0x04034b50, true)
		dv.setUint16(8, 8, true) // method: deflate
		dv.setUint32(18, body.length, true)
		dv.setUint32(22, declared, true)
		dv.setUint16(26, 1, true) // name length
		zip[30] = name
		zip.set(body, 31)
		dv.setUint32(cdOff, 0x02014b50, true)
		dv.setUint16(cdOff + 10, 8, true)
		dv.setUint32(cdOff + 20, body.length, true)
		dv.setUint32(cdOff + 24, declared, true)
		dv.setUint16(cdOff + 28, 1, true)
		dv.setUint32(cdOff + 42, 0, true) // local header offset
		zip[cdOff + 46] = name
		const eocd = cdOff + 47
		dv.setUint32(eocd, 0x06054b50, true)
		dv.setUint16(eocd + 8, 1, true)
		dv.setUint16(eocd + 10, 1, true)
		dv.setUint32(eocd + 12, 47, true)
		dv.setUint32(eocd + 16, cdOff, true)
		return zip
	}

	it('counts all output of an entry with bytes after its deflate stream', async () => {
		const MB = 1024 * 1024
		const zip = await lyingZip([1, 2, 3, 4], MB)
		// JSZip ignores the junk, and so does the scan: one byte less than the content is too little
		const loaded = await JSZip.loadAsync(zip)
		expect((await loaded.file('a')?.async('uint8array'))?.length).toBe(MB)
		expect((await scanZip(zip, MB)).tooBig).toBe(false)
		expect((await scanZip(zip, MB - 1)).tooBig).toBe(true)
		expect((await scanZip(await lyingZip([1, 2, 3, 4]), 2 * MB)).tooBig).toBe(true)
	})

	it('counts the real inflated size, whatever the central directory declares', async () => {
		const zip = await lyingZip()
		expect((await scanZip(zip, 100_000)).tooBig).toBe(true)
		// under the cap: JSZip gives an error for the wrong size, also to ExcelJS
		expect((await scanZip(zip, 2 * 1024 * 1024)).tooBig).toBe(true)
		const loaded = await JSZip.loadAsync(zip)
		await expect(loaded.file('a')?.async('uint8array')).rejects.toThrow('size mismatch')
		const honest = await build((wb) => {
			wb.addWorksheet('S').getCell('A1').value = 1
		})
		expect((await scanZip(honest, 1024 * 1024)).tooBig).toBe(false)
	})

	it('counts every central directory entry, whatever count the EOCD claims', async () => {
		// local header at 0, an empty stored entry at 30, a 1 GiB entry at 76, EOCD claiming 1 entry
		const zip = new Uint8Array(30 + 46 + 46 + 22)
		const dv = new DataView(zip.buffer)
		dv.setUint32(0, 0x04034b50, true)
		dv.setUint32(30, 0x02014b50, true)
		dv.setUint32(76, 0x02014b50, true)
		dv.setUint32(76 + 24, 1024 * 1024 * 1024, true)
		const eocd = 122
		dv.setUint32(eocd, 0x06054b50, true)
		dv.setUint16(eocd + 8, 1, true)
		dv.setUint16(eocd + 10, 1, true)
		dv.setUint32(eocd + 12, 92, true)
		dv.setUint32(eocd + 16, 30, true)
		expect((await scanZip(zip, 1024 * 1024)).tooBig).toBe(true)

		const two = storedZip([
			['a', '<mergeCell ref="A1:B2"/>'],
			['b', '<mergeCell ref="A1:C3"/>']
		])
		const end = new DataView(two, two.byteLength - 22)
		end.setUint16(8, 1, true)
		end.setUint16(10, 1, true)
		expect(await scanZip(two, 1024)).toMatchObject({ tooBig: false, mergeCells: 13 })
	})
})

describe('scanZip sees what JSZip sees', () => {
	const joined = (...parts: Uint8Array[]) => {
		const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
		let at = 0
		for (const p of parts) {
			out.set(p, at)
			at += p.length
		}
		return out
	}
	const honest = async () =>
		new Uint8Array(
			await build((wb) => {
				const ws = wb.addWorksheet('S')
				ws.getCell('A1').value = 7
				ws.mergeCells('B1:C4')
			})
		)
	const CAP = 1000 // below what an empty workbook inflates to
	const PLENTY = 1024 * 1024

	it('behind a prepended byte', async () => {
		const zip = joined(new Uint8Array(1), await honest())
		expect((await scanZip(zip, CAP)).tooBig).toBe(true)
		expect(await scanZip(zip, PLENTY)).toMatchObject({ tooBig: false, mergeCells: 8 })
		const doc = freshDoc()
		await importXlsx(doc, zip.buffer, { locale: 'en', parse })
		const sh = getSheet(doc, readSheetOrder(doc)[0])
		expect(sh?.cells.get(sh.rowOrder.get(0))?.get(sh.colOrder.get(0))).toEqual({ v: 7 })
	})

	it('before 70 KB of appended data', async () => {
		const zip = joined(await honest(), new Uint8Array(70_000))
		expect((await scanZip(zip, CAP)).tooBig).toBe(true)
		expect(await scanZip(zip, PLENTY)).toMatchObject({ tooBig: false, mergeCells: 8 })
	})

	it('or cannot load the file, and then ExcelJS cannot either', async () => {
		const expectNoZip = async (zip: Uint8Array<ArrayBuffer>) => {
			const scan = await scanZip(zip, PLENTY)
			expect(scan).toMatchObject({ tooBig: false, mergeCells: 0 })
			expect(scan.zip).toBeUndefined()
			await expect(parseXlsx(zip.buffer)).rejects.toThrow()
		}
		// zip64 marks without a zip64 record, a directory outside the file, no entries where it says
		const patches: ((dv: DataView, eocd: number) => void)[] = []
		for (const o of [4, 6, 8, 10]) {
			patches.push((dv, at) => dv.setUint16(at + o, 0xffff, true))
		}
		for (const o of [12, 16]) {
			for (const v of [0xffffffff, 0x7fffffff, 0]) {
				patches.push((dv, at) => dv.setUint32(at + o, v, true))
			}
		}
		for (const patch of patches) {
			const zip = await honest()
			patch(new DataView(zip.buffer), zip.length - 22)
			await expectNoZip(zip)
		}
		await expectNoZip(new Uint8Array(100)) // no zip at all
	})

	it('in a zip64 file', async () => {
		const zip = await honest()
		const at = zip.length - 22
		const eocd = new DataView(zip.buffer, at)
		const extra = new DataView(new ArrayBuffer(56 + 20))
		extra.setUint32(0, 0x06064b50, true) // zip64 end record
		extra.setUint32(4, 44, true) // size of the rest of it
		extra.setUint32(24, eocd.getUint16(8, true), true) // entries on this disk
		extra.setUint32(32, eocd.getUint16(10, true), true) // entries
		extra.setUint32(40, eocd.getUint32(12, true), true) // directory size
		extra.setUint32(48, eocd.getUint32(16, true), true) // directory offset
		extra.setUint32(56, 0x07064b50, true) // its locator
		extra.setUint32(56 + 8, at, true)
		extra.setUint32(56 + 16, 1, true) // disks
		eocd.setUint16(8, 0xffff, true)
		eocd.setUint16(10, 0xffff, true)
		eocd.setUint32(12, 0xffffffff, true)
		eocd.setUint32(16, 0xffffffff, true)
		const big = joined(zip.subarray(0, at), new Uint8Array(extra.buffer), zip.subarray(at))
		expect((await scanZip(big, CAP)).tooBig).toBe(true)
		expect(await scanZip(big, PLENTY)).toMatchObject({ tooBig: false, mergeCells: 8 })
		expect((await parseXlsx(big.buffer)).plans.map((p) => p.name)).toEqual(['S'])
	})

	const [FOUR, NINE] = ['<mergeCell ref="A1:B2"/>', '<mergeCell ref="A1:C3"/>']

	/** The scan counts the merges of exactly the entries in `want`, which are those that JSZip lists */
	const expectListed = async (
		data: ArrayBuffer,
		want: Record<string, string>,
		mergeCells: number
	) => {
		const { files } = await JSZip.loadAsync(data)
		const listed: Record<string, string> = {}
		for (const [name, file] of Object.entries(files)) listed[name] = await file.async('string')
		expect(listed).toEqual(want)
		expect(await scanZip(data, 1024)).toMatchObject({ tooBig: false, mergeCells })
	}

	it('of two entries with the same name', async () => {
		const [a, b]: [string, string][] = [
			['a', FOUR],
			['a', NINE]
		]
		await expectListed(storedZip([a, b]), { a: NINE }, 9)
		await expectListed(storedZip([b, a]), { a: FOUR }, 4)
	})

	it('of an entry renamed by the Unicode Path field', async () => {
		const enc = new TextEncoder()
		const renamed = (from: string, to: string) => {
			const name = enc.encode(to)
			const field = new DataView(new ArrayBuffer(9))
			field.setUint16(0, 0x7075, true)
			field.setUint16(2, 5 + name.length, true)
			field.setUint8(4, 1) // version
			field.setUint32(5, crc32(enc.encode(from)), true)
			return joined(new Uint8Array(field.buffer), name)
		}
		await expectListed(
			storedZip([
				['a', FOUR],
				['b', NINE, renamed('b', 'é')]
			]),
			{ a: FOUR, é: NINE },
			13
		)
		// the new name replaces an entry
		await expectListed(
			storedZip([
				['a', FOUR],
				['b', NINE, renamed('b', 'a')]
			]),
			{ a: NINE },
			9
		)
	})

	it('and stops unpacking soon after the cap', async () => {
		const xml = Array.from({ length: 400_000 }, (_, i) => `<c r="A${i}"/>`).join('') // 6 MB
		const made = new JSZip()
		made.file('a', xml)
		const data = await made.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })
		// every reader of an entry goes through `internalStream`, absent from the typings
		const proto = Object.getPrototypeOf(made.file('a')) as {
			internalStream(type: string): JSZip.JSZipStreamHelper<Uint8Array>
		}
		const original = proto.internalStream
		let seen = 0
		const spy = jest.spyOn(proto, 'internalStream').mockImplementation(function (
			this: unknown,
			type
		) {
			return original.call(this as typeof proto, type).on('data', (chunk) => {
				seen += chunk.byteLength
			})
		})
		try {
			expect((await scanZip(data, 100_000)).tooBig).toBe(true)
			// time for the rest to arrive, were the stream not paused
			await new Promise((resolve) => setTimeout(resolve, 300))
			expect(seen).toBeGreaterThan(100_000)
			// JSZip still inflates the 16 KB block that it is at
			expect(seen).toBeLessThan(1_000_000)
			seen = 0
			expect((await scanZip(data, 10_000_000)).tooBig).toBe(false)
			expect(seen).toBe(xml.length)
		} finally {
			spy.mockRestore()
		}
	}, 30_000)
})

describe('ranges that ExcelJS would expand cell by cell', () => {
	/** A one-sheet file with `extra` after its data; the entries are stored, not deflated */
	function fileWith(extra: string, book = ''): ArrayBuffer {
		const ns = 'http://schemas.openxmlformats.org'
		const main = `${ns}/spreadsheetml/2006/main`
		const rel = `${ns}/officeDocument/2006/relationships`
		return storedZip([
			[
				'xl/workbook.xml',
				`<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets>${book}</workbook>`
			],
			[
				'xl/_rels/workbook.xml.rels',
				`<Relationships xmlns="${ns}/package/2006/relationships"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`
			],
			[
				'xl/worksheets/sheet1.xml',
				`<worksheet xmlns="${main}">${extra.startsWith('<cols>') ? extra : ''}<sheetData><row r="1"><c r="A1"><v>7</v></c></row></sheetData>${extra.startsWith('<cols>') ? '' : extra}</worksheet>`
			]
		])
	}

	const validation = (sqref: string) =>
		`<dataValidations count="1"><dataValidation type="whole" sqref="${sqref}"><formula1>1</formula1></dataValidation></dataValidations>`

	it('keeps limits that are formulas, a hidden dropdown, and prompts that look like attributes', async () => {
		const dv = (attrs: string, ...f: string[]) =>
			`<dataValidation ${attrs}>${f.map((x, i) => `<formula${i + 1}>${x}</formula${i + 1}>`).join('')}</dataValidation>`
		const prompt = `a>b type="date" showDropDown="1"`
		const xml = `<dataValidations count="4">${[
			dv(`showInputMessage="1" prompt='${prompt}' type="whole" sqref="A1"`, '1', '$B$1'),
			dv('type="date" operator="greaterThan" sqref="A2"', 'TODAY()'),
			dv(`sqref='A3' showDropDown='true' type='list'`, '"x,y"'),
			dv('type="list" showDropDown="0" sqref="A4"', '"x,y"')
		].join('')}</dataValidations>`
		const doc = freshDoc()
		const { warnings } = await importXlsx(doc, fileWith(xml), { locale: 'en', parse })
		expect(warnings).toEqual([])
		const [id] = readSheetOrder(doc)
		const rules = [...(getSheet(doc, id)?.validations.values() ?? [])]
		expect(rules).toMatchObject([
			{ type: 'whole', op: 'between', f1: '1', prompt: { text: prompt } },
			{ type: 'date', op: 'gt', f1: 'TODAY()' },
			{ type: 'list', f1: '"x,y"', hideDropdown: true },
			{ type: 'list', f1: '"x,y"' }
		])
		expect(rules[0].f2).toBeTruthy()
		expect(rules[0].f2).not.toContain('NaN')
		expect(rules[2].op).toBeUndefined()
		expect(rules[3].hideDropdown).toBeUndefined()
	})

	it('marks validation tags only', () => {
		const same = '<dataValidations type="a"/><x type="list"/><dataValidation sqref="A1"/>'
		expect(markValidations(same)).toBe(same)
		expect(
			markValidations('<x:dataValidation type="list" showDropDown="1"/><dataValidation')
		).toBe('<x:dataValidation type="raw:list:hide" showDropDown="1"/><dataValidation')
	})

	it('leaves out validations over the whole sheet, with a warning', async () => {
		const doc = freshDoc()
		const data = fileWith(validation('A1:XFD1048576'))
		const t0 = performance.now()
		const { warnings } = await importXlsx(doc, data, { locale: 'en', parse })
		expect(performance.now() - t0).toBeLessThan(2000)
		expect(warnings).toEqual(['Some data validations could not be imported'])
		const sh = getSheet(doc, readSheetOrder(doc)[0])
		expect(sh?.validations.size).toBe(0)
		expect(sh?.cells.get(sh.rowOrder.get(0))?.get(sh.colOrder.get(0))).toEqual({ v: 7 })
	})

	it('refuses a huge merge', async () => {
		const data = fileWith('<mergeCells><mergeCell ref="A1:XFD1048576"/></mergeCells>')
		await expect(importXlsx(freshDoc(), data, { locale: 'en', parse })).rejects.toThrow(
			'The spreadsheet is too large to import'
		)
	})

	it('imports a name over whole columns, open to the end of the sheet', async () => {
		const doc = freshDoc()
		const names =
			'<definedNames><definedName name="big">S!$A$1:$Z$1048576</definedName>' +
			'<definedName name="col">S!$A:$C</definedName>' +
			'<definedName name="two">S!$A$1</definedName>' +
			'<definedName name="two">S!$B$2</definedName></definedNames>'
		const t0 = performance.now()
		const { warnings } = await importXlsx(doc, fileWith('', names), { locale: 'en', parse })
		expect(performance.now() - t0).toBeLessThan(2000)
		expect(warnings).toEqual([])
		const sh = getSheet(doc, readSheetOrder(doc)[0])
		const [rows, cols] = [sh?.rowOrder.toArray() ?? [], sh?.colOrder.toArray() ?? []]
		const got = [...getWorkbook(doc).names.values()]
		expect(got).toEqual([
			expect.objectContaining({
				name: 'big',
				r0: START_ROW,
				c0: cols[0],
				r1: END_ROW,
				c1: cols[25]
			}),
			expect.objectContaining({ name: 'two', r0: rows[1], c0: cols[1] })
		])
	})

	it('refuses column records past the last column', async () => {
		const cols = (max: string) =>
			fileWith(`<cols><col min="1" max="${max}" width="20"/></cols>`)
		for (const max of ['2000000000', '16385', '1e9']) {
			await expect(
				importXlsx(freshDoc(), cols(max), { locale: 'en', parse })
			).rejects.toThrow('The spreadsheet is too large to import')
		}
		const doc = freshDoc()
		await importXlsx(doc, cols('16384'), { locale: 'en', parse })
		const sh = getSheet(doc, readSheetOrder(doc)[0])
		expect(sh?.colWidths.get(sh.colOrder.get(1))).toBe(140)
	})

	it('refuses too many sheets, and too many columns in all sheets together', async () => {
		const sheets = (n: number, addr: string) =>
			build((wb) => {
				for (let i = 0; i < n; i++) wb.addWorksheet(`S${i}`).getCell(addr).value = 1
			})
		const load = async (data: ArrayBuffer) => {
			const doc = freshDoc()
			await importXlsx(doc, data, { locale: 'en', parse })
			return readSheetOrder(doc).length
		}
		const tooLarge = 'The spreadsheet is too large to import'
		expect((await scanZip(await sheets(3, 'A1'), 1e9)).sheets).toBe(3)
		await expect(load(await sheets(MAX_SHEETS + 1, 'A1'))).rejects.toThrow(tooLarge)
		// 64 full sheets are exactly `MAX_ROWS` columns
		await expect(load(await sheets(65, 'XFD1'))).rejects.toThrow(tooLarge)
		expect(await load(await sheets(20, 'B2'))).toBe(20)
	}, 60_000)

	it('regroups a validation of many single cells', async () => {
		// about 0.6 MB: a tag over 1 MiB (`MAX_TAG`) is refused
		const refs: string[] = []
		for (let r = 1; refs.length < 100_000; r += 2) {
			for (let c = 0; c < 200; c += 2) refs.push(formatCellA1({ row: r - 1, col: c }))
		}
		const doc = freshDoc()
		const t0 = performance.now()
		await importXlsx(doc, fileWith(validation(refs.join(' '))), { locale: 'en', parse })
		expect(performance.now() - t0).toBeLessThan(5000)
		const [rule] = [...(getSheet(doc, readSheetOrder(doc)[0])?.validations.values() ?? [])]
		expect(rule?.ranges.length).toBeGreaterThan(100)
	}, 60_000)

	it('counts tags however the chunks cut them', () => {
		const xml =
			"<a><x:dataValidation prompt=\"a>b sqref='A1:A9'\" sqref='A1:B2 D4'/>" +
			'<dataValidations count="1"/><mergeCells><mergeCell ref="$A$1:C3"></mergeCell>' +
			'<cols><col max="3"/></cols><row r="1"><c r="A1"/><x:c><v>1</v></x:c><c/></row><x:row/>' +
			'<sst><si><t>a</t></si></sst></a>'
		const bytes = new TextEncoder().encode(xml)
		for (const size of [1, 2, 7, 30, bytes.length]) {
			const s = sheetTagScanner()
			for (let i = 0; i < bytes.length; i += size) s.push(bytes.subarray(i, i + size))
			const counts = { dataValidation: 5, mergeCell: 9, c: 3, row: 2, si: 1 }
			expect([size, s.cells]).toEqual([size, counts])
		}
	})

	it.each([
		['cell', '<c/>', 4_000_001],
		['row', '<row/>', 2 * 1_048_576 + 1],
		['shared text', '<si/>', 2_000_001]
	])(
		'refuses more %s tags than ExcelJS can hold',
		async (_, tag, count) => {
			const zip = new JSZip()
			zip.file('xl/worksheets/sheet1.xml', tag.repeat(count))
			const data = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })
			await expect(parseXlsx(data)).rejects.toThrow('The spreadsheet is too large to import')
		},
		30_000
	)

	it('counts a bad address or an endless tag as over any limit', () => {
		const scan = (xml: string) => {
			const s = sheetTagScanner()
			s.push(new TextEncoder().encode(xml))
			return s.cells
		}
		expect(scan('<mergeCell ref="A1&#58;B2"/>').mergeCell).toBe(Number.POSITIVE_INFINITY)
		const long = `<dataValidation prompt="${'x'.repeat(1024 * 1024)}`
		expect(scan(long).dataValidation).toBe(Number.POSITIVE_INFINITY)
		expect(scan(long.replace('dataValidation', 'c')).c).toBe(Number.POSITIVE_INFINITY)
	})

	it('reads a long run of name characters once', () => {
		const s = sheetTagScanner()
		const start = performance.now()
		s.push(new TextEncoder().encode(`<col ${'a'.repeat(500_000)}/>`))
		expect(performance.now() - start).toBeLessThan(1000)
		s.push(new TextEncoder().encode('<col min="1" max="7"/>'))
		expect(s.maxCol()).toBe(7)
	})
})

it('clamps formula ranges past the limit, and warns about cells past it', async () => {
	const formulas = ['SUM(A1:A20000)', 'SUM(A1:A1048576)', 'A20000']
	const load = async (fs: string[]) => {
		const data = await build((wb) => {
			const ws = wb.addWorksheet('S')
			ws.getCell('A1').value = 2
			ws.getCell('A2').value = 3
			fs.forEach((formula, i) => {
				ws.getCell(1, i + 2).value = { formula } as ExcelJS.CellFormulaValue
			})
		})
		const doc = freshDoc()
		const { warnings } = await importXlsx(doc, data, { locale: 'en', parse })
		const [id] = readSheetOrder(doc)
		const sh = getSheet(doc, id)
		if (!sh) throw new Error('no sheet')
		const session = createSheetSession(doc, { locale: 'en', schedule: sync })
		const shown = fs.map(
			(_, i) => session.display(id, sh.rowOrder.get(0), sh.colOrder.get(i + 1)).text
		)
		session.dispose()
		return { warnings, shown, rows: sh.rowOrder.length }
	}
	expect(await load(formulas.slice(0, 2))).toEqual({
		warnings: [],
		shown: ['5', '5'],
		rows: 10_000
	})
	const { warnings, shown } = await load(formulas)
	expect(shown).toEqual(['5', '5', '#REF!'])
	expect(warnings).toEqual(['Some formulas could not be parsed and show #REF!'])
})

it('grows a sparse sheet to its ranges, and shortens those past the limit', async () => {
	const load = async (last: number) => {
		const data = await build((wb) => {
			const ws = wb.addWorksheet('S')
			ws.getCell('A1').value = 2
			ws.addConditionalFormatting({
				ref: `A1:A${last}`,
				rules: [
					{
						type: 'cellIs',
						operator: 'greaterThan',
						priority: 1,
						formulae: ['1'],
						style: {}
					}
				]
			})
			// ExcelJS would write a name over many cells one by one
		})
		const zip = await JSZip.loadAsync(data)
		const xml = (await zip.file('xl/workbook.xml')?.async('string')) ?? ''
		const names = `<definedNames><definedName name="big">S!$A$1:$A$${last}</definedName></definedNames>`
		zip.file(
			'xl/workbook.xml',
			xml
				.replace(/<definedNames>.*<\/definedNames>|<definedNames\/>/s, '')
				.replace('</sheets>', `</sheets>${names}`)
		)
		const doc = freshDoc()
		const bytes = await zip.generateAsync({ type: 'arraybuffer' })
		const { warnings } = await importXlsx(doc, bytes, { locale: 'en', parse })
		const sh = getSheet(doc, readSheetOrder(doc)[0])
		const rows = sh?.rowOrder.toArray() ?? []
		const [name] = getWorkbook(doc).names.values()
		const rule = sh?.condFormats.get(0) as { ranges: { r1: RowId }[] } | undefined
		return {
			warnings,
			rows: rows.length,
			name: rows.indexOf(name?.r1 as RowId) + 1,
			format: rows.indexOf(rule?.ranges[0]?.r1 as RowId) + 1
		}
	}
	expect(await load(500)).toEqual({ warnings: [], rows: 500, name: 500, format: 500 })
	expect(await load(50_000)).toEqual({
		warnings: ['Some ranges were too long and were shortened'],
		rows: 10_000,
		name: 10_000,
		format: 10_000
	})
})

it('keeps the values of linked cells', async () => {
	const url = 'https://example.com/'
	const linked = ['A1', 'A2', 'A3', 'A4', 'B1']
	const plain = await build((wb) => {
		const ws = wb.addWorksheet('S')
		ws.getCell('A1').value = 42
		ws.getCell('A2').value = new Date(Date.UTC(2024, 0, 1))
		ws.getCell('A3').value = true
		ws.getCell('A4').value = { formula: 'A1+1', result: 43 }
		ws.getCell('B1').value = {
			formula: 'A1*2',
			shareType: 'shared',
			ref: 'B1:B2',
			result: 84
		} as ExcelJS.CellFormulaValue
		ws.getCell('B2').value = {
			sharedFormula: 'B1',
			result: 0
		} as ExcelJS.CellSharedFormulaValue
	})
	// ExcelJS writes a link with a text value only
	const zip = await JSZip.loadAsync(plain)
	const path = 'xl/worksheets/sheet1.xml'
	const xml = (await zip.file(path)?.async('string')) ?? ''
	const links = linked.map((ref) => `<hyperlink ref="${ref}" r:id="rId99"/>`).join('')
	zip.file(path, xml.replace('<pageMargins', `<hyperlinks>${links}</hyperlinks><pageMargins`))
	const rels = 'http://schemas.openxmlformats.org'
	zip.file(
		'xl/worksheets/_rels/sheet1.xml.rels',
		`<Relationships xmlns="${rels}/package/2006/relationships"><Relationship Id="rId99" Type="${rels}/officeDocument/2006/relationships/hyperlink" Target="${url}" TargetMode="External"/></Relationships>`
	)

	const doc = freshDoc()
	const data = await zip.generateAsync({ type: 'arraybuffer' })
	expect(await importXlsx(doc, data, { locale: 'en', parse })).toEqual({ warnings: [] })
	const { s, sheet, ids, formula } = openSheet({ yDoc: doc })
	const input = (r: number, c: number) => {
		const { row, col } = ids(r, c)
		return s.input(sheet, row, col)
	}
	expect([input(0, 0), input(1, 0), input(2, 0)]).toEqual([
		{ v: 42 },
		{ v: 45292, t: 'd' },
		{ v: true, t: 'b' }
	])
	expect([formula(3, 0), formula(0, 1), formula(1, 1)]).toEqual(['=A1+1', '=A1*2', '=A2*2'])
	expect(getSheet(doc, sheet)?.hyperlinks.toJSON()).toEqual(
		Object.fromEntries(
			linked.map((a1) => {
				const { row, col } = ids(Number(a1[1]) - 1, a1[0] === 'A' ? 0 : 1)
				return [cellKey(row, col), { url }]
			})
		)
	)
})

it('imports a "contains" rule that searches for a cell as a formula', async () => {
	const data = await build((wb) => {
		wb.addWorksheet('S').addConditionalFormatting({
			ref: 'A1:A5',
			rules: [
				{
					type: 'containsText',
					operator: 'containsText',
					priority: 1,
					formulae: ['NOT(ISERROR(SEARCH($B$1,A1)))'],
					style: { font: { bold: true } }
				} as unknown as ExcelJS.ConditionalFormattingRule
			]
		})
	})
	const doc = freshDoc()
	expect(await importXlsx(doc, data, { locale: 'en', parse })).toEqual({ warnings: [] })
	const [rule] = getSheet(doc, readSheetOrder(doc)[0])?.condFormats.toArray() ?? []
	expect(rule).toMatchObject({ kind: 'formula', patch: { bold: true } })
})

it('leaves the automatic colour out of rich text', async () => {
	const data = await build((wb) => {
		wb.addWorksheet('S').getCell('A1').value = {
			richText: [
				{ text: 'a', font: { bold: true, color: { theme: 1 } as ExcelJS.Color } },
				{ text: 'b', font: { color: { argb: 'FFFF0000' } } }
			]
		}
	})
	const doc = freshDoc()
	await importXlsx(doc, data, { locale: 'en', parse })
	const { s, sheet, ids } = openSheet({ yDoc: doc })
	const { row, col } = ids(0, 0)
	expect(s.input(sheet, row, col)).toEqual({
		rt: [
			{ insert: 'a', attributes: { bold: true } },
			{ insert: 'b', attributes: { color: '#FF0000' } }
		]
	})
})

describe('the import worker', () => {
	const TOO_LARGE = 'The spreadsheet is too large to import'
	const NOT_EMPTY = 'Import needs an empty document'
	let workers: FakeWorker[]

	class FakeWorker {
		onmessage?: (e: { data: XlsxResponse }) => void
		onerror?: () => void
		onmessageerror?: () => void
		request?: XlsxRequest
		terminated = false
		constructor(readonly url: string | URL) {
			workers.push(this)
		}
		postMessage(request: XlsxRequest) {
			this.request = request
		}
		terminate() {
			this.terminated = true
		}
	}

	beforeEach(() => {
		workers = []
		Object.assign(globalThis, { Worker: FakeWorker })
	})
	afterEach(() => {
		jest.useRealTimers()
		Reflect.deleteProperty(globalThis, 'Worker')
	})

	const file = () =>
		build((wb) => {
			wb.addWorksheet('S').getCell('A1').value = 7
		})
	const start = async (doc: Y.Doc) => {
		const data = await file()
		const running = importXlsx(doc, data, { locale: 'en' })
		expect(workers).toHaveLength(1)
		return { running, worker: workers[0], data }
	}

	it('is stopped after its time, and nothing is written', async () => {
		const data = await file()
		const doc = freshDoc()
		const before = Y.encodeStateAsUpdate(doc)
		jest.useFakeTimers()
		const running = importXlsx(doc, data, { locale: 'en' })
		const rejected = expect(running).rejects.toThrow(TOO_LARGE)
		jest.advanceTimersByTime(59_000)
		expect(workers.map((w) => w.terminated)).toEqual([false])
		jest.advanceTimersByTime(1_000)
		await rejected
		expect(workers.map((w) => w.terminated)).toEqual([true])
		expect(isEmptyDoc(doc)).toBe(true)
		expect(Y.encodeStateAsUpdate(doc)).toEqual(before)
	})

	it('is terminated after an answer, an error message and a crash', async () => {
		const doc = freshDoc()
		const failures: [(w: FakeWorker) => void, string][] = [
			[(w) => w.onmessage?.({ data: { ok: false, error: 'Broken' } }), 'Broken'],
			[(w) => w.onerror?.(), TOO_LARGE],
			[(w) => w.onmessageerror?.(), TOO_LARGE]
		]
		for (const [fail, message] of failures) {
			workers = []
			const { running, worker } = await start(doc)
			fail(worker)
			await expect(running).rejects.toThrow(message)
			expect(worker.terminated).toBe(true)
			expect(isEmptyDoc(doc)).toBe(true)
		}
		workers = []
		const { running, worker, data } = await start(doc)
		expect(worker.request).toEqual({ data })
		worker.onmessage?.({ data: { ok: true, result: await parse(data) } })
		expect(await running).toEqual({ warnings: [] })
		expect(worker.terminated).toBe(true)
		const sh = getSheet(doc, readSheetOrder(doc)[0])
		expect(sh?.cells.get(sh.rowOrder.get(0))?.get(sh.colOrder.get(0))).toEqual({ v: 7 })
	})

	it('is started through a blob in an opaque origin, which is revoked', async () => {
		const blobs: Blob[] = []
		const { createObjectURL, revokeObjectURL } = URL
		const revoked: string[] = []
		URL.createObjectURL = (b: Blob) => `blob:null/${blobs.push(b)}`
		URL.revokeObjectURL = (url) => revoked.push(url)
		Object.assign(globalThis, { origin: 'null' })
		try {
			const { running, worker } = await start(freshDoc())
			expect(worker.url).toBe('blob:null/1')
			expect(await blobs[0].text()).toMatch(/^import "[^"]+\/xlsx-worker\.js"$/)
			expect(revoked).toEqual([])
			worker.onerror?.()
			await expect(running).rejects.toThrow(TOO_LARGE)
			expect(revoked).toEqual(['blob:null/1'])
		} finally {
			Object.assign(URL, { createObjectURL, revokeObjectURL })
			Reflect.deleteProperty(globalThis, 'origin')
		}
	})

	it('does not overwrite content that arrived during the parsing', async () => {
		const doc = freshDoc()
		const { running, worker, data } = await start(doc)
		const result = await parse(data)
		addSheet(doc, 'Two')
		const order = readSheetOrder(doc)
		worker.onmessage?.({ data: { ok: true, result } })
		await expect(running).rejects.toThrow(NOT_EMPTY)
		expect(worker.terminated).toBe(true)
		expect(readSheetOrder(doc)).toEqual(order)
	})
})

it('shifts shared formulas itself: strings, whole columns, fixed references', async () => {
	const data = await build((wb) => {
		const ws = wb.addWorksheet('S')
		const share = (master: string, formula: string, ref: string, clone: string) => {
			ws.getCell(master).value = {
				formula,
				shareType: 'shared',
				ref,
				result: 0
			} as ExcelJS.CellFormulaValue
			ws.getCell(clone).value = {
				sharedFormula: master,
				result: 0
			} as ExcelJS.CellSharedFormulaValue
		}
		share('D2', 'IF(A2="Q1",B2,0)', 'D2:D3', 'D3')
		share('D5', 'SUM(A:A)', 'D5:E5', 'E5')
		share('D7', '$A$1+A1', 'D7:D8', 'D8')
	})
	const doc = freshDoc()
	expect(await importXlsx(doc, data, { locale: 'en', parse })).toEqual({ warnings: [] })
	const { formula } = openSheet({ yDoc: doc })
	expect([formula(1, 3), formula(2, 3)]).toEqual(['=IF(A2="Q1",B2,0)', '=IF(A3="Q1",B3,0)'])
	expect([formula(4, 3), formula(4, 4)]).toEqual(['=SUM(A:A)', '=SUM(B:B)'])
	expect([formula(6, 3), formula(7, 3)]).toEqual(['=$A$1+A1', '=$A$1+A2'])
})

describe('names of single sheets', () => {
	const RENAMED = 'Some names of single sheets were renamed'
	const NOT_IMPORTED = 'Some defined names could not be imported'

	/** Sheets A, B, C with 1, 2, 3 in A1 and `=Total*2` in B1; `edit` changes `xl/workbook.xml` */
	async function load(names: string, edit = (xml: string) => xml) {
		const zip = await JSZip.loadAsync(
			await build((wb) => {
				for (const [i, name] of ['A', 'B', 'C'].entries()) {
					const ws = wb.addWorksheet(name)
					ws.getCell('A1').value = i + 1
					ws.getCell('B1').value = { formula: 'Total*2', result: 0 }
				}
			})
		)
		const path = 'xl/workbook.xml'
		const xml = (await zip.file(path)?.async('string')) ?? ''
		expect(xml).toContain('</sheets>')
		zip.file(
			path,
			edit(xml.replace('</sheets>', `</sheets><definedNames>${names}</definedNames>`))
		)
		const doc = freshDoc()
		const data = await zip.generateAsync({ type: 'arraybuffer' })
		const { warnings } = await importXlsx(doc, data, { locale: 'en', parse })
		const s = createSheetSession(doc, { locale: 'en', schedule: sync })
		try {
			const values = s.sheetIds().map((id) => {
				const ax = s.axis(id)
				return s.value(id, ax?.rows.idAt(0) as RowId, ax?.cols.idAt(1) as ColId)
			})
			const found = [...getWorkbook(doc).names.values()].map((n) => n.name)
			return { warnings, values, names: found }
		} finally {
			s.dispose()
		}
	}
	const name = (ref: string, sheet?: number) =>
		`<definedName name="Total"${sheet === undefined ? '' : ` localSheetId="${sheet}"`}>${ref}</definedName>`

	it('hide the name of the workbook in their sheet, and all are kept', async () => {
		const got = await load(name('A!$A$1', 0) + name('B!$A$1', 1) + name('C!$A$1'))
		expect(got.values).toEqual([2, 4, 6])
		expect(got.names).toEqual(['Total', 'Total_2', 'Total_3'])
		expect(got.warnings).toEqual([RENAMED])
	})

	it('keep a name that is free', async () => {
		const got = await load(name('B!$A$1', 1))
		expect(got.values[1]).toBe(4)
		expect(got.names).toEqual(['Total'])
		expect(got.warnings).toEqual([])
	})

	it('count chart sheets', async () => {
		const got = await load(name('A!$A$1', 1) + name('B!$A$1', 2) + name('C!$A$1'), (xml) =>
			xml.replace('<sheets>', '<sheets><sheet name="Chart" sheetId="99" r:id="rId99"/>')
		)
		expect(got.values).toEqual([2, 4, 6])
		expect(got.warnings).toEqual([RENAMED])
	})

	it('are left out with a warning when they belong to no sheet', async () => {
		const got = await load(name('A!$A$1', 7) + name('C!$A$1'))
		expect(got.values).toEqual([6, 6, 6])
		expect(got.names).toEqual(['Total'])
		expect(got.warnings).toEqual([NOT_IMPORTED])
	})

	it('warn when a constant is hidden by a range of the same name', async () => {
		const got = await load(name('5', 0) + name('C!$A$1'))
		expect(got.warnings).toEqual([NOT_IMPORTED])
	})
})

it('leaves out a date past what a Date holds, with a warning', async () => {
	const data = await build((wb) => {
		const ws = wb.addWorksheet('S')
		ws.getCell('A1').value = 1_700_000_000_000
		ws.getCell('A2').value = 45_000
		for (const at of ['A1', 'A2']) ws.getCell(at).numFmt = 'yyyy-mm-dd'
		ws.getCell('A1').font = { bold: true }
	})
	const { plans, styleReg, warnings } = await parse(data)
	const [{ rows, cols, cells, styles }] = plans
	expect(warnings).toEqual(['Some dates were out of range and could not be imported'])
	expect(cells[rows[0]]?.[cols[0]]).toBeUndefined()
	expect(cells[rows[1]][cols[0]]).toEqual({ v: 45_000, t: 'd' })
	expect(styleReg[styles[cellKey(rows[0], cols[0])]]).toMatchObject({
		bold: true,
		numFmt: 'yyyy-mm-dd'
	})
})

// vim: ts=4
