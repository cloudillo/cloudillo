// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// xlsx bytes → finished sheet plans, all plain data. Runs in `xlsx-worker.ts`, so nothing here may
// import Yjs (not even through `crdt/`), and the result must survive a structured clone.

import ExcelJS from 'exceljs'
import JSZip from 'jszip'

import { MAX_TAIL_IDS, planCodec } from '../engine/codec'
import { mixColor } from '../format/condfmt'
import { parseCellA1, uniqueName, unquoteSheetName } from '../model/a1'
import { DEFAULT_COLS, DEFAULT_ROWS, MAX_COLS, MAX_ROWS } from '../model/axis'
import type { CellInput, DeltaOp } from '../model/cell'
import {
	type ColId,
	cellKey,
	END_COL,
	END_ROW,
	generateColIds,
	generateNameId,
	generateRowIds,
	generateRuleId,
	generateSheetId,
	type NameId,
	type RowId,
	type RuleId,
	type SheetId,
	START_COL,
	START_ROW
} from '../model/ids'
import type { IdRange, RankRange } from '../model/range'
import type {
	CfThreshold,
	CompareOp,
	CondFormatPatch,
	CondFormatRule,
	Hyperlink,
	MergeInfo,
	NamedRange,
	ValidationRule
} from '../model/records'
import { BORDER_STYLES, registerStyle, type Style, type StyleId, styleId } from '../model/style'
import { formatRefToken } from '../model/token'
import { N_ } from '../n'
import { excelJsToSerial } from './xlsx-date'
import { TOO_LARGE } from './xlsx-errors'

// The worker's time limit stops a file that only takes long. The limits here protect what it cannot:
// memory (a worker that runs out of it takes the whole Chromium tab along) and the shared document.

/** Protects the document, which everybody who opens it must load; for merges, memory (`parseXlsx`) */
export const MAX_CELLS = 2_000_000
/**
 * Protects memory: ExcelJS builds an object for every `c` tag, about 1.1 GB for 6M. Above `MAX_CELLS`,
 * as honest files also hold styled empty cells, which are dropped with a warning, and list each
 * formula cell once more in `calcChain.xml`
 */
const MAX_CELL_TAGS = 4_000_000
/** Protects memory, like `MAX_CELL_TAGS`. Twice the rows, as the anchors of drawings use a `row` tag too */
const MAX_ROW_TAGS = 2 * MAX_ROWS
/** Protects memory, like `MAX_CELL_TAGS`: `si` tags are the shared texts, at most one per cell */
const MAX_STRING_TAGS = MAX_CELLS
/**
 * Protects memory: ExcelJS creates an object for every column up to the last one that a cell or a `col`
 * tag names, in each sheet. So at most 256 * `MAX_COLS` = 4.2M, about as many as `MAX_CELL_TAGS`
 */
export const MAX_SHEETS = 256
/** Protects memory: a small zip can inflate to anything */
export const MAX_UNZIPPED_BYTES = 512 * 1024 * 1024

const BAD_FORMULA = N_('Some formulas could not be parsed and show #REF!')
const BAD_NAME = N_('Some defined names could not be imported')
const BAD_VALIDATION = N_('Some data validations could not be imported')

/** Protects memory and time: an unfinished tag is kept, and read again with every chunk. A longer one
 *  is taken for an attack */
const MAX_TAG = 1024 * 1024

/** The end of the tag that `from` is in: the first `>` outside quotes, or -1 */
function tagEnd(s: string, from: number): number {
	const stop = /[>"']/g
	stop.lastIndex = from
	for (let q = stop.exec(s); q; q = stop.exec(s)) {
		if (q[0] === '>') return q.index
		const close = s.indexOf(q[0], stop.lastIndex)
		if (close < 0) break
		stop.lastIndex = close + 1
	}
	return -1
}

/** Name and quoted value of each attribute. The lookbehind tries a run of name characters once, not
 *  from every position */
const ATTRS = /(?<![\w:.-])([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g

/** Cells in a space-separated list of ranges; Infinity when one does not parse */
function areaOf(refs: string): number {
	let n = 0
	for (const ref of refs.split(/\s+/)) {
		if (!ref) continue
		const r = parseRange(ref)
		if (!r) return Number.POSITIVE_INFINITY
		n += (r.r1 - r.r0 + 1) * (r.c1 - r.c0 + 1)
	}
	return n
}

/**
 * Adds up the areas of the `dataValidation` and `mergeCell` tags in worksheet XML that arrives in
 * chunks, counts the `c` (cell), `row` and `si` (shared text) tags, and finds the last column that a
 * `col` tag names. Not a full XML parser: a tag inside a comment counts too, which only refuses more.
 */
export function sheetTagScanner() {
	const decoder = new TextDecoder()
	const cells = { dataValidation: 0, mergeCell: 0, c: 0, row: 0, si: 0 }
	let maxCol = 0
	let rest = ''
	return {
		cells,
		/** Largest `max` of the `col` tags; Infinity when one is no plain number */
		maxCol: () => maxCol,
		push(chunk: Uint8Array): void {
			const s = rest + decoder.decode(chunk, { stream: true })
			const open = /<(?:[\w.-]+:)?(dataValidation|mergeCell|col|c|row|si)(?=[\s/>])/g
			rest = ''
			let done = 0
			for (let m = open.exec(s); m; m = open.exec(s)) {
				const end = tagEnd(s, open.lastIndex)
				const name = m[1] as keyof typeof cells | 'col'
				if (end < 0) {
					rest = s.slice(m.index)
					if (rest.length > MAX_TAG) {
						if (name === 'col') maxCol = Number.POSITIVE_INFINITY
						else cells[name] = Number.POSITIVE_INFINITY
					}
					break
				}
				if (name === 'c' || name === 'row' || name === 'si') {
					cells[name]++
					done = open.lastIndex = end + 1
					continue
				}
				const want = { mergeCell: 'ref', dataValidation: 'sqref', col: 'max' }[name]
				const attrs = s.slice(open.lastIndex, end)
				for (const a of attrs.matchAll(ATTRS)) {
					if (a[1] !== want) continue
					const value = a[2] ?? a[3] ?? ''
					if (name !== 'col') cells[name] += areaOf(value)
					else if (/^\d+$/.test(value)) maxCol = Math.max(maxCol, Number(value))
					else maxCol = Number.POSITIVE_INFINITY
				}
				done = open.lastIndex = end + 1
			}
			if (rest === '') {
				// a tag name cut in two
				const lt = s.lastIndexOf('<')
				if (lt >= done && s.length - lt <= 256 && s.indexOf('>', lt) < 0) rest = s.slice(lt)
			}
			if (rest.length > MAX_TAG) rest = '' // counted as Infinity already
		}
	}
}

/** `internalStream` is documented, but absent from the JSZip typings */
interface InternalStream {
	internalStream(type: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array>
}

/**
 * Unpacks every entry of a zip in small chunks before ExcelJS sees it, with the library that ExcelJS
 * uses, so both read the same content. `tooBig` when the entries inflate past `cap` bytes, whatever
 * sizes they declare, or when one does not inflate cleanly.
 * `validationCells` / `mergeCells`: the cells that data validations and merges cover, which ExcelJS
 * expands one by one, as it does the columns up to `maxCol`. `cellTags`, `rowTags`,
 * `stringTags`: the cell, row and shared text tags, each of which becomes an object. They are counted in every entry, whatever its name.
 * `sheets`: the entries with cell or column tags (`calcChain.xml` is one too).
 * `zip` is the loaded file. It is missing, with all counts zero, when JSZip cannot load `data`:
 * ExcelJS then fails too, and gives the error.
 */
export async function scanZip(
	data: ArrayBuffer | ArrayBufferView,
	cap: number
): Promise<{
	tooBig: boolean
	validationCells: number
	mergeCells: number
	cellTags: number
	rowTags: number
	stringTags: number
	maxCol: number
	sheets: number
	zip?: JSZip
}> {
	const out = {
		tooBig: false,
		validationCells: 0,
		mergeCells: 0,
		cellTags: 0,
		rowTags: 0,
		stringTags: 0,
		maxCol: 0,
		sheets: 0
	}
	// a Node Buffer (tests, ExcelJS writeBuffer) is a view, not an ArrayBuffer
	const bytes = ArrayBuffer.isView(data)
		? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
		: new Uint8Array(data)
	let zip: JSZip
	try {
		zip = await JSZip.loadAsync(bytes)
	} catch {
		return out
	}
	let total = 0
	for (const entry of Object.values(zip.files)) {
		if (entry.dir) continue
		const scanner = sheetTagScanner()
		const ok = await new Promise<boolean>((resolve) => {
			const stream = (entry as unknown as InternalStream).internalStream('uint8array')
			stream
				.on('data', (chunk) => {
					// chunks of the block being inflated still arrive after `pause()`
					if (total > cap) return
					total += chunk.byteLength
					if (total > cap) {
						stream.pause()
						resolve(false)
					} else scanner.push(chunk)
				})
				.on('error', () => resolve(false))
				.on('end', () => resolve(true))
				.resume()
		})
		if (!ok) return { ...out, tooBig: true, zip }
		out.validationCells += scanner.cells.dataValidation
		out.mergeCells += scanner.cells.mergeCell
		out.cellTags += scanner.cells.c
		out.rowTags += scanner.cells.row
		out.stringTags += scanner.cells.si
		out.maxCol = Math.max(out.maxCol, scanner.maxCol())
		if (scanner.cells.c > 0 || scanner.maxCol() > 0) out.sheets++
	}
	return { ...out, zip }
}

/**
 * Worksheet XML with the type of each data validation as `raw:<type>`, or `raw:<type>:hide` when
 * its dropdown is hidden. ExcelJS 4.4.0 reads limits as plain numbers, so `TODAY()` or `$B$1` becomes
 * NaN, and drops `showDropDown`; the limits of a type that it does not know stay text.
 */
export function markValidations(xml: string): string {
	const open = /<(?:[\w.-]+:)?dataValidation(?=[\s/>])/g
	let out = ''
	let done = 0
	for (let m = open.exec(xml); m; m = open.exec(xml)) {
		const from = open.lastIndex
		const end = tagEnd(xml, from)
		if (end < 0) break
		let type: { at: number; text: string } | undefined
		let hide = false
		for (const a of xml.slice(from, end).matchAll(ATTRS)) {
			const text = a[2] ?? a[3] ?? ''
			// the value ends before the closing quote
			if (a[1] === 'type') type = { at: from + a.index + a[0].length - 1 - text.length, text }
			else if (a[1] === 'showDropDown') hide = text === '1' || text === 'true'
		}
		if (type) {
			out += `${xml.slice(done, type.at)}raw:${type.text}${hide ? ':hide' : ''}`
			done = type.at + type.text.length
		}
		open.lastIndex = end + 1
	}
	return out + xml.slice(done)
}

/** The `sheetId` of every sheet in tab order, chart sheets included, which ExcelJS leaves out */
async function readSheetIds(zip: JSZip): Promise<number[]> {
	const xml = (await zip.file('xl/workbook.xml')?.async('string')) ?? ''
	const open = /<(?:[\w.-]+:)?sheet(?=[\s/>])/g
	const ids: number[] = []
	for (let m = open.exec(xml); m; m = open.exec(xml)) {
		const from = open.lastIndex
		const end = tagEnd(xml, from)
		if (end < 0) break
		const id = [...xml.slice(from, end).matchAll(ATTRS)].find((a) => a[1] === 'sheetId')
		ids.push(Number(id?.[2] ?? id?.[3]))
		open.lastIndex = end + 1
	}
	return ids
}

async function withMarkedValidations(zip: JSZip): Promise<ArrayBuffer> {
	const sheets = zip.file(/xl\/worksheets\/[^/]+\.xml$/)
	for (const file of sheets) {
		zip.file(file.name, markValidations(await file.async('string')))
	}
	const marked = await zip.generateAsync({ type: 'arraybuffer', compression: 'STORE' })
	// `zip` lives as long as the import: do not keep the unpacked worksheets in it
	for (const file of sheets) zip.files[file.name] = file
	return marked
}

/** `Row.findCell` (a missing cell is not created) is absent from the ExcelJS typings */
interface FindCell {
	findCell(col: number): ExcelJS.Cell | undefined
}

export interface SheetPlan {
	id: SheetId
	name: string
	rows: RowId[]
	cols: ColId[]
	cells: Record<string, Record<string, CellInput>>
	styles: Record<string, StyleId>
	rowStyles: Record<string, StyleId>
	colStyles: Record<string, StyleId>
	rowHeights: Record<string, number>
	colWidths: Record<string, number>
	hiddenRows: Record<string, true>
	hiddenCols: Record<string, true>
	merges: Record<string, MergeInfo>
	hyperlinks: Record<string, Hyperlink>
	validations: Record<string, ValidationRule>
	frozen: Record<string, string>
	condFormats: CondFormatRule[]
	color?: string
}

/** Plain data: it crosses from the worker by structured clone */
export interface ParsedXlsx {
	plans: SheetPlan[]
	styleReg: Record<string, Style>
	names: Map<NameId, NamedRange>
	warnings: string[]
}

/**
 * Parse an xlsx file. Throws (English message, translatable key) when it exceeds the bounds.
 * The file's size is the caller's to check.
 */
export async function parseXlsx(data: ArrayBuffer): Promise<ParsedXlsx> {
	const scan = await scanZip(data, MAX_UNZIPPED_BYTES)
	// Memory: ExcelJS creates an object for every merged cell and every column up to `maxCol` while it
	// loads. 27M merged cells, or a column 2 000 000 000, killed the tab in Chromium within 20 s
	if (
		scan.tooBig ||
		scan.mergeCells > MAX_CELLS ||
		scan.cellTags > MAX_CELL_TAGS ||
		scan.rowTags > MAX_ROW_TAGS ||
		scan.stringTags > MAX_STRING_TAGS ||
		scan.maxCol > MAX_COLS ||
		scan.sheets > MAX_SHEETS
	) {
		throw new Error(TOO_LARGE)
	}
	const warnings: string[] = []
	const warn = (w: string) => {
		if (!warnings.includes(w)) warnings.push(w)
	}
	const workbook = new ExcelJS.Workbook()
	// ExcelJS 4.4.0 (`doc/workbook.js`) expands names cell by cell in the `model` setter of this
	// object: a plain one keeps the parsed `{ name, ranges }` list, with the ranges as text. Honest
	// files need it: names over whole columns are common
	Object.assign(workbook, { _definedNames: { model: [] } })
	// A shortcut, not a security check: whole-column validations are common in honest files, and ExcelJS
	// fails when it expands them cell by cell. Import the file without them
	const skipValidations = scan.validationCells > MAX_CELLS
	if (skipValidations) warn(BAD_VALIDATION)
	const marked =
		scan.zip && scan.validationCells > 0 && !skipValidations
			? await withMarkedValidations(scan.zip)
			: data
	// ExcelJS types expect Buffer but works with ArrayBuffer in browser
	await workbook.xlsx.load(
		marked as unknown as ExcelJS.Buffer,
		skipValidations ? { ignoreNodes: ['dataValidations'] } : undefined
	)

	// --- axes (used range, bounded: the document is shared with everybody) ---
	const plans: SheetPlan[] = []
	/** Each plan with its worksheet, which must stay out of the result */
	const work: { p: SheetPlan; ws: ExcelJS.Worksheet }[] = []
	let cellCount = 0
	let totalRows = 0
	let totalCols = 0
	workbook.eachSheet((ws) => {
		if (ws.rowCount > MAX_ROWS) throw new Error(TOO_LARGE)
		if (ws.columnCount > MAX_COLS) throw new Error(TOO_LARGE)
		let nRows = Math.max(DEFAULT_ROWS, ws.rowCount)
		let nCols = Math.max(DEFAULT_COLS, ws.columnCount)
		for (const m of ws.model.merges ?? []) {
			const r = parseRange(m)
			if (r) {
				nRows = Math.max(nRows, r.r1 + 1)
				nCols = Math.max(nCols, r.c1 + 1)
			}
		}
		totalRows += nRows
		totalCols += nCols // same limit: ids cost the same on both axes
		if (totalRows > MAX_ROWS || totalCols > MAX_ROWS) throw new Error(TOO_LARGE)
		ws.eachRow({ includeEmpty: false }, (row) => {
			cellCount += row.actualCellCount
		})
		if (cellCount > MAX_CELLS)
			throw new Error(N_('The spreadsheet has too many cells to import'))
		if (ws.state !== 'visible') warn(N_('Hidden sheets were imported as visible sheets'))
		const p: SheetPlan = {
			id: generateSheetId(),
			name: uniqueName(ws.name, plans),
			rows: generateRowIds(nRows),
			cols: generateColIds(nCols),
			cells: {},
			styles: {},
			rowStyles: {},
			colStyles: {},
			rowHeights: {},
			colWidths: {},
			hiddenRows: {},
			hiddenCols: {},
			merges: {},
			hyperlinks: {},
			validations: {},
			frozen: {},
			condFormats: [],
			color: resolveColor(ws.properties?.tabColor)
		}
		plans.push(p)
		work.push({ p, ws })
	})
	if (!plans.length) throw new Error(N_('The file has no worksheets'))

	const sheets = new Map<SheetId, string>(plans.map((p) => [p.id, p.name]))
	const names = new Map<NameId, NamedRange>()
	/** For a sheet with names of its own: those, then `names` */
	const scoped = new Map<SheetId, Map<NameId, NamedRange>>()
	const { encode, idAt } = planCodec(plans, sheets, (id) => scoped.get(id) ?? names)
	/** For rule operands */
	const encodeRule: Encode = (p, text) => encode(p, text)?.f ?? null
	const findPlan = (name: string) => {
		const n = name.toLowerCase()
		return plans.find((p) => p.name.toLowerCase() === n)
	}
	const styleReg: Record<string, Style> = {}
	/** A cell's own style: a default one is stored too when it shadows its row's or column's (`below`) */
	const cellStyle = (s: Style, below: StyleId | undefined): StyleId | undefined => {
		const sid = registerStyle(styleReg, s)
		if (sid || !below) return sid
		const plain = styleId({})
		styleReg[plain] ??= {}
		return plain
	}
	/** Id of a range's second end; one past the growth limit is moved back, with a warning */
	const endId = (p: SheetPlan, axis: 'rows' | 'cols', rank: number) => {
		const id = idAt(p, axis, rank)
		if (id) return id
		warn(N_('Some ranges were too long and were shortened'))
		return idAt(p, axis, Math.max(p[axis].length, MAX_TAIL_IDS) - 1)
	}
	/**
	 * Rank range → ids, the axes growing to hold it; one to Excel's last row or column gets the end
	 * id there, and the start id when it holds the first one too. Null when it starts past the growth
	 * limit
	 */
	const idRange = (p: SheetPlan, r: RankRange) => {
		const r0 = idAt(p, 'rows', r.r0)
		const c0 = idAt(p, 'cols', r.c0)
		if (!r0 || !c0) return null
		const [openRows, openCols] = [r.r1 === MAX_ROWS - 1, r.c1 === MAX_COLS - 1]
		return {
			sheet: p.id,
			r0: openRows && r.r0 === 0 ? START_ROW : (r0 as RowId),
			c0: openCols && r.c0 === 0 ? START_COL : (c0 as ColId),
			r1: openRows ? END_ROW : (endId(p, 'rows', r.r1) as RowId),
			c1: openCols ? END_COL : (endId(p, 'cols', r.c1) as ColId)
		}
	}

	// --- values and styles; formulas wait until names exist ---
	const formulas: {
		p: SheetPlan
		row: RowId
		col: ColId
		text: string
		/** Of a shared formula's dependent cell: the master's text, and how far this cell is from it */
		shared?: { text: string; shift: { r: number; c: number } }
	}[] = []
	for (const { p, ws } of work) {
		// the whole sheet first: a shared formula reads its master cell, which may be linked
		ws.eachRow((row, r) => {
			row.eachCell((cell, c) => {
				if (cell.type === ExcelJS.ValueType.Hyperlink) {
					const link = unlink(cell)
					if (p.rows[r - 1] && p.cols[c - 1]) {
						p.hyperlinks[cellKey(p.rows[r - 1], p.cols[c - 1])] = link
					}
				}
			})
		})
		// column properties past the used range are dropped (no cells live there);
		// grow the axis to `ws.columns.length` if formatted empty columns turn out to matter
		for (const [i, col] of (ws.columns ?? []).slice(0, p.cols.length).entries()) {
			const sid = registerStyle(styleReg, toStyle(col.style))
			if (sid) p.colStyles[p.cols[i]] = sid
		}
		ws.eachRow({ includeEmpty: true }, (row, r) => {
			const rowId = p.rows[r - 1]
			if (!rowId) return
			const rowSid = registerStyle(
				styleReg,
				toStyle((row as unknown as { style?: Partial<ExcelJS.Style> }).style)
			)
			if (rowSid) p.rowStyles[rowId] = rowSid
			for (let c = 1; c <= row.cellCount; c++) {
				const cell = (row as unknown as FindCell).findCell(c)
				if (!cell) continue
				const colId = p.cols[c - 1]
				const below = rowSid ?? p.colStyles[colId]
				if (cell.type === ExcelJS.ValueType.Null) {
					const sid = cellStyle(toStyle(cell.style), below)
					if (!sid || sid === below) continue
					// past the used range, or over the limit that the cells with values share
					if (!colId || cellCount >= MAX_CELLS) {
						warn(N_('Some formatting of empty cells was not imported'))
						continue
					}
					cellCount++
					p.styles[cellKey(rowId, colId)] = sid
					continue
				}
				const key = cellKey(rowId, colId)
				// a merged-over cell reads its master's value: keep only its style
				const v = cell.type === ExcelJS.ValueType.Merge ? null : cell.value
				let numFmt = cell.numFmt
				let input: CellInput | undefined
				if (isFormula(v)) {
					const f = cell.formula || ('formula' in v ? v.formula : undefined)
					// ExcelJS's own translation of a shared formula also changes text in strings, and
					// leaves `A:A` as it is: shift the master's instead
					const from = 'sharedFormula' in v ? parseCellA1(v.sharedFormula ?? '') : null
					const master = from && ws.getCell(from.row + 1, from.col + 1).formula
					const shared = master
						? { text: master, shift: { r: r - 1 - from.row, c: c - 1 - from.col } }
						: undefined
					if (f) formulas.push({ p, row: rowId, col: colId, text: f, shared })
					if ('shareType' in v && v.shareType === 'array') {
						warn(N_('Array formulas were imported as single-cell formulas'))
					}
				} else if (typeof v === 'number') input = { v }
				else if (typeof v === 'string') input = v ? { v } : undefined
				else if (typeof v === 'boolean') input = { v, t: 'b' }
				else if (v instanceof Date) {
					// past what a Date holds: ExcelJS has replaced the number, so it is lost
					if (Number.isNaN(v.getTime())) {
						warn(N_('Some dates were out of range and could not be imported'))
					} else {
						input = { v: excelJsToSerial(v), t: 'd' }
						if (!numFmt || numFmt === 'General') numFmt = 'yyyy-mm-dd'
					}
				} else if (isRichText(v)) input = { rt: richOps(v.richText) }
				else if (isError(v)) input = { v: v.error, t: 'e' }
				if (input) {
					p.cells[rowId] ??= {}
					p.cells[rowId][colId] = input
				}
				const sid = cellStyle(toStyle({ ...cell.style, numFmt }), below)
				if (sid) p.styles[key] = sid
			}
		})
	}

	// --- merges, sizes, hidden, frozen, tab colour ---
	for (const { p, ws } of work) {
		for (const m of ws.model.merges ?? []) {
			const r = parseRange(m)
			if (!r) continue
			p.merges[cellKey(p.rows[r.r0], p.cols[r.c0])] = {
				startRow: p.rows[r.r0],
				endRow: p.rows[r.r1],
				startCol: p.cols[r.c0],
				endCol: p.cols[r.c1]
			}
		}
		ws.eachRow({ includeEmpty: true }, (row, r) => {
			const id = p.rows[r - 1]
			if (!id) return
			// ExcelJS height is in points → px (96 DPI / 72 pt/in)
			if (row.height) p.rowHeights[id] = Math.round((row.height * 96) / 72)
			if (row.hidden) p.hiddenRows[id] = true
		})
		const nCols = Math.min(p.cols.length, ws.columns?.length ?? 0)
		for (let c = 1; c <= nCols; c++) {
			const col = ws.getColumn(c)
			const id = p.cols[c - 1]
			// ExcelJS width is in characters → px (~7px per char)
			if (col.width) p.colWidths[id] = Math.round(col.width * 7)
			if (col.hidden) p.hiddenCols[id] = true
		}
		const view = ws.views?.find((v) => v.state === 'frozen') as
			| Partial<ExcelJS.WorksheetViewFrozen>
			| undefined
		if (view?.ySplit && view.ySplit <= p.rows.length) p.frozen.rowId = p.rows[view.ySplit - 1]
		if (view?.xSplit && view.xSplit <= p.cols.length) p.frozen.colId = p.cols[view.xSplit - 1]
	}

	// --- defined names (single-range). Ours are workbook-wide: one of a single sheet may need another
	// name, but that sheet's formulas find it under its own (`scoped`) ---
	interface Defined {
		name: string
		ranges: string[]
		localSheetId?: number
	}
	const defined = new Map<string, Defined>() // the last of two equal names in one scope wins
	for (const { name, ranges, localSheetId } of (workbook.definedNames.model ?? []) as Defined[]) {
		if (name.startsWith('_xlnm.')) continue // print areas and other built-ins
		// what is no `$A$1` range (constants, formulas, whole columns) goes without a warning
		defined.set(`${localSheetId ?? ''}:${name}`, {
			name,
			ranges: ranges.filter((r) => /\$\w+\$\d+/.test(r.slice(r.lastIndexOf('!') + 1))),
			localSheetId
		})
	}
	const locals = [...defined.values()].filter((d) => d.localSheetId !== undefined)
	const wides = [...defined.values()].filter((d) => d.localSheetId === undefined)
	const tabIds = scan.zip && locals.length ? await readSheetIds(scan.zip) : []
	const taken = new Set<string>()
	const noRange: string[] = []
	for (const { name, ranges: refs, localSheetId } of [...wides, ...locals]) {
		if (!refs.length) {
			noRange.push(name.toLowerCase())
			continue
		}
		const owner =
			localSheetId === undefined
				? undefined
				: work.find(({ ws }) => ws.id === tabIds[localSheetId])?.p
		const target = refs.length === 1 ? parseQualified(refs[0]) : null
		const p = target?.sheet ? findPlan(target.sheet) : undefined
		const r = target && p && (owner || localSheetId === undefined) && idRange(p, target.range)
		if (!r) {
			warn(BAD_NAME)
			continue
		}
		const { sheet: sheetId, ...anchor } = r
		const id = generateNameId()
		let free = name
		if (owner) {
			for (let i = 2; taken.has(free.toLowerCase()); i++) free = `${name}_${i}`
			if (free !== name) warn(N_('Some names of single sheets were renamed'))
			const own = scoped.get(owner.id) ?? new Map<NameId, NamedRange>()
			own.set(id, { sheetId, ...anchor, name })
			scoped.set(owner.id, own)
		}
		taken.add(free.toLowerCase())
		names.set(id, { sheetId, ...anchor, name: free })
	}
	// formulas that mean a name without a range now find one of another scope
	if (noRange.some((n) => taken.has(n))) warn(BAD_NAME)
	// an own name stays as the sheet's formulas write it, so not the renamed entry
	for (const own of scoped.values()) {
		for (const [id, n] of names) if (!own.has(id)) own.set(id, n)
	}

	// --- formulas (A1 → token text); unparseable ones are kept as ⟦x:…⟧ ---
	for (const { p, row, col, text, shared } of formulas) {
		const r = encode(p, `=${stripPrefixes(shared?.text ?? text)}`, shared?.shift)
		p.cells[row] ??= {}
		p.cells[row][col] = { f: r?.f ?? `=${formatRefToken({ kind: 'text', text })}` }
		if (!r || r.ext) warn(BAD_FORMULA)
	}

	// --- conditional formats ---
	for (const { p, ws } of work) {
		const cfs = (
			ws as unknown as { conditionalFormattings?: ExcelJS.ConditionalFormattingOptions[] }
		).conditionalFormattings
		const rules: { prio: number; rule: CondFormatRule }[] = []
		for (const cf of cfs ?? []) {
			const ranges = cf.ref
				.split(/\s+/)
				.map((s) => parseRange(s))
				.filter((r): r is RankRange => !!r)
				.map((r) => idRange(p, r))
				.filter((r): r is IdRange => r !== null)
			if (!ranges.length) continue
			for (const x of cf.rules) {
				const rule = toCondFormat(x, ranges, p, encodeRule, generateRuleId())
				if (rule) rules.push({ prio: x.priority ?? 0, rule })
				else warn(N_('Some conditional formats could not be imported'))
			}
		}
		p.condFormats = rules.sort((a, b) => a.prio - b.prio).map((r) => r.rule)
	}

	// --- data validations (ExcelJS expands them per cell: regroup by rule object) ---
	for (const { p, ws } of work) {
		const model = (
			ws as unknown as {
				dataValidations: { model: Record<string, ExcelJS.DataValidation> }
			}
		).dataValidations.model
		const groups = new Map<ExcelJS.DataValidation, { r: number; c: number }[]>()
		for (const [addr, dv] of Object.entries(model ?? {})) {
			const a = parseCellA1(addr)
			if (!a) continue
			const list = groups.get(dv) ?? []
			list.push({ r: a.row, c: a.col })
			groups.set(dv, list)
		}
		for (const [dv, cells] of groups) {
			const ranges = toRects(cells)
				.map((r) => idRange(p, r))
				.filter((r): r is IdRange => r !== null)
			const rule = ranges.length ? toValidation(dv, ranges, p, encodeRule) : null
			if (rule) p.validations[generateRuleId()] = rule
			else warn(BAD_VALIDATION)
		}
	}

	return { plans, styleReg, names, warnings }
}

/** `A1` / `$A$1:$B$2` → 0-based rank range (normalized); null otherwise (e.g. `A:A`) */
function parseRange(s: string): RankRange | null {
	const [a, b = a] = s.split(':')
	const p = parseCellA1(a)
	const q = parseCellA1(b)
	if (!p || !q) return null
	return {
		r0: Math.min(p.row, q.row),
		c0: Math.min(p.col, q.col),
		r1: Math.max(p.row, q.row),
		c1: Math.max(p.col, q.col)
	}
}

/** `'My Sheet'!$A$1:$B$2` → sheet name + range */
function parseQualified(s: string): { sheet?: string; range: RankRange } | null {
	const bang = s.lastIndexOf('!')
	const range = parseRange(bang < 0 ? s : s.slice(bang + 1))
	if (!range) return null
	return bang < 0 ? { range } : { sheet: unquoteSheetName(s.slice(0, bang)), range }
}

/** Cells → rectangles: horizontal runs per row, then identical runs on consecutive rows merged */
function toRects(cells: { r: number; c: number }[]): RankRange[] {
	cells.sort((a, b) => a.r - b.r || a.c - b.c)
	const runs: RankRange[] = []
	for (const { r, c } of cells) {
		const last = runs[runs.length - 1]
		if (last && last.r0 === r && last.c1 === c - 1) last.c1 = c
		else runs.push({ r0: r, r1: r, c0: c, c1: c })
	}
	const out: RankRange[] = []
	/** The last rectangle over each pair of columns: rows ascend, so only it can still grow */
	const open = new Map<string, RankRange>()
	for (const run of runs) {
		const key = `${run.c0}:${run.c1}`
		const m = open.get(key)
		if (m && m.r1 === run.r0 - 1) m.r1 = run.r0
		else {
			out.push(run)
			open.set(key, run)
		}
	}
	return out
}

/** Excel writes newer functions as `_xlfn.NAME(` / `_xlfn._xlws.NAME(` */
function stripPrefixes(f: string): string {
	return f.replace(/_xlfn\.(_xlws\.)?/g, '')
}

function isFormula(
	v: ExcelJS.CellValue
): v is ExcelJS.CellFormulaValue | ExcelJS.CellSharedFormulaValue {
	return typeof v === 'object' && v !== null && ('formula' in v || 'sharedFormula' in v)
}

function isRichText(v: ExcelJS.CellValue): v is ExcelJS.CellRichTextValue {
	return typeof v === 'object' && v !== null && 'richText' in v
}

function isError(v: ExcelJS.CellValue): v is ExcelJS.CellErrorValue {
	return typeof v === 'object' && v !== null && 'error' in v
}

/**
 * Take the link off a cell. ExcelJS 4.4.0 loads any linked cell as a Hyperlink one, with its native
 * value (of a formula: the result) as `text`; this puts that back.
 */
function unlink(cell: ExcelJS.Cell): Hyperlink {
	// the formula fields are not in the typings
	const m = cell.model as unknown as {
		text?: ExcelJS.CellValue
		hyperlink: string
		tooltip?: string
		formula?: string
		sharedFormula?: string
		shareType?: string
		ref?: string
	}
	const { text, hyperlink: url, tooltip, formula, sharedFormula, shareType, ref } = m
	cell.value = (
		formula || sharedFormula ? { formula, sharedFormula, shareType, ref, result: text } : text
	) as ExcelJS.CellValue
	return tooltip ? { url, tooltip } : { url }
}

function richOps(parts: ExcelJS.RichText[]): DeltaOp[] {
	return parts.map(({ text, font }) => {
		const a: Record<string, unknown> = {}
		if (font?.bold) a.bold = true
		if (font?.italic) a.italic = true
		if (font?.underline) a.underline = true
		if (font?.strike) a.strike = true
		const color = textColor(font?.color)
		if (color) a.color = color
		return Object.keys(a).length ? { insert: text, attributes: a } : { insert: text }
	})
}

/**
 * Default Office theme palette. Indices 0 and 1 are swapped in OOXML theme refs vs the
 * scheme order (theme index 0 = lt1, 1 = dk1).
 */
const DEFAULT_THEME_COLORS = [
	'FFFFFF', // 0: lt1 (background 1)
	'000000', // 1: dk1 (text 1)
	'E7E6E6', // 2: lt2 (background 2)
	'44546A', // 3: dk2 (text 2)
	'4472C4', // 4: accent 1
	'ED7D31', // 5: accent 2
	'A5A5A5', // 6: accent 3
	'FFC000', // 7: accent 4
	'5B9BD5', // 8: accent 5
	'70AD47', // 9: accent 6
	'0563C1', // 10: hyperlink
	'954F72' // 11: followed hyperlink
]

/** OOXML tint: > 0 lightens toward white, < 0 darkens toward black */
function applyTint(hex: string, tint: number): string {
	const mixed = mixColor(hex, tint > 0 ? 'FFFFFF' : '000000', Math.abs(tint))
	return mixed.replace('#', '').toUpperCase()
}

/** ExcelJS colour → `#RRGGBB`; undefined for indexed/automatic colours */
function resolveColor(color: Partial<ExcelJS.Color> | undefined): string | undefined {
	if (!color) return undefined
	if (color.argb) {
		const rgb = color.argb.length === 8 ? color.argb.slice(2) : color.argb
		return `#${rgb.toUpperCase()}`
	}
	if (
		color.theme !== undefined &&
		color.theme >= 0 &&
		color.theme < DEFAULT_THEME_COLORS.length
	) {
		const tint = (color as { tint?: number }).tint
		const rgb = DEFAULT_THEME_COLORS[color.theme]
		return `#${tint ? applyTint(rgb, tint) : rgb}`
	}
	return undefined
}

/** Theme 1 without tint is the automatic text colour — undefined keeps it theme-dependent */
function textColor(color: Partial<ExcelJS.Color> | undefined): string | undefined {
	const auto = color?.theme === 1 && !(color as { tint?: number }).tint
	return auto ? undefined : resolveColor(color)
}

function toStyle(s: Partial<ExcelJS.Style> | undefined): Style {
	if (!s) return {}
	const out: Style = {}
	const { font, fill, alignment: al, border, numFmt } = s
	if (font) {
		// Excel's default font (Calibri 11) is dropped so plain cells stay unstyled;
		// read the workbook's own default font from styles.xml if other defaults matter
		if (font.name && font.name !== 'Calibri') out.fontFamily = font.name
		if (font.size && font.size !== 11) out.fontSize = font.size
		if (font.bold) out.bold = true
		if (font.italic) out.italic = true
		if (font.underline) out.underline = true
		if (font.strike) out.strike = true
		const color = textColor(font.color)
		if (color) out.color = color
	}
	if (fill?.type === 'pattern' && fill.pattern !== 'none') {
		const c = resolveColor(fill.fgColor)
		if (c) out.fill = c
	}
	if (al) {
		const h = al.horizontal
		if (h === 'left' || h === 'center' || h === 'right' || h === 'justify') out.hAlign = h
		if (al.vertical === 'top' || al.vertical === 'middle' || al.vertical === 'bottom') {
			out.vAlign = al.vertical
		}
		if (al.wrapText) out.wrap = true
		const rot = al.textRotation
		if (typeof rot === 'number' && rot) out.rotation = Math.max(-90, Math.min(90, rot))
	}
	if (numFmt && numFmt !== 'General') out.numFmt = numFmt
	if (border) {
		const sides = [
			['t', border.top],
			['r', border.right],
			['b', border.bottom],
			['l', border.left]
		] as const
		for (const [k, b] of sides) {
			const style = BORDER_STYLES.find((s) => s === b?.style)
			if (!style) continue
			out.borders ??= {}
			const color = resolveColor(b?.color)
			out.borders[k] = color ? { style, color } : { style }
		}
	}
	return out
}

type Encode = (p: SheetPlan, text: string) => string | null
type Ranges = IdRange[]

const OPS: Record<string, CompareOp | 'notBetween'> = {
	greaterThan: 'gt',
	lessThan: 'lt',
	greaterThanOrEqual: 'ge',
	lessThanOrEqual: 'le',
	equal: 'eq',
	notEqual: 'ne',
	between: 'between',
	notBetween: 'notBetween'
}

function cfPatch(s: Partial<ExcelJS.Style> | undefined): CondFormatPatch {
	const p: CondFormatPatch = {}
	if (s?.font?.bold) p.bold = true
	if (s?.font?.italic) p.italic = true
	if (s?.font?.strike) p.strike = true
	const color = resolveColor(s?.font?.color)
	if (color) p.color = color
	// dxf solid fills carry the colour in bgColor; fgColor in some writers
	const f = s?.fill as ExcelJS.FillPattern | undefined
	const fill =
		f?.type === 'pattern' ? (resolveColor(f.bgColor) ?? resolveColor(f.fgColor)) : undefined
	if (fill) p.fill = fill
	return p
}

function threshold(c: ExcelJS.Cvfo | undefined): CfThreshold | null {
	if (!c) return null
	switch (c.type) {
		case 'min':
		case 'autoMin':
			return { type: 'min' }
		case 'max':
		case 'autoMax':
			return { type: 'max' }
		case 'num':
		case 'percent':
		case 'percentile':
		case 'formula': {
			const value = Number(c.value)
			if (!Number.isFinite(value)) return null
			return { type: c.type === 'formula' ? 'num' : c.type, value }
		}
	}
	return null
}

/** The text in the formula of a "contains" rule: `NOT(ISERROR(SEARCH("text",A1)))` */
const SEARCH_TEXT = /^NOT\(ISERROR\(SEARCH\("((?:[^"]|"")+)",/i

function toCondFormat(
	x: ExcelJS.ConditionalFormattingRule,
	ranges: Ranges,
	p: SheetPlan,
	encode: Encode,
	id: RuleId
): CondFormatRule | null {
	const base = { id, ranges, ...('stopIfTrue' in x && x.stopIfTrue ? { stopIfTrue: true } : {}) }
	const expr = (v: unknown) =>
		v === undefined || v === null ? null : encode(p, String(v).replace(/^=/, ''))
	switch (x.type) {
		case 'cellIs': {
			const op = OPS[x.operator ?? '']
			const a = expr(x.formulae?.[0])
			if (!op || op === 'notBetween' || a === null) return null
			const b = op === 'between' ? expr(x.formulae?.[1]) : undefined
			if (b === null) return null
			return { ...base, kind: 'value', op, a, ...(b ? { b } : {}), patch: cfPatch(x.style) }
		}
		case 'expression': {
			const f = expr(x.formulae?.[0])
			return f === null ? null : { ...base, kind: 'formula', f, patch: cfPatch(x.style) }
		}
		case 'containsText': {
			if (x.operator !== 'containsText') return null
			// ExcelJS does not read the `text` attribute
			const formula = (x as { formulae?: unknown[] }).formulae?.[0]
			const literal = SEARCH_TEXT.exec(String(formula ?? ''))?.[1]
			const patch = cfPatch(x.style)
			if (literal) {
				const text = literal.replace(/""/g, '"')
				return { ...base, kind: 'text', op: 'contains', text, patch }
			}
			const f = expr(formula)
			return f === null ? null : { ...base, kind: 'formula', f, patch }
		}
		case 'colorScale': {
			const n = x.cfvo?.length ?? 0
			if (n !== 2 && n !== 3) return null
			const stops: { at: CfThreshold; color: string }[] = []
			for (let i = 0; i < n; i++) {
				const at = threshold(x.cfvo?.[i])
				const color = resolveColor(x.color?.[i])
				if (!at || !color) return null
				stops.push({ at, color })
			}
			return {
				...base,
				kind: 'colorScale',
				stops: stops as Extract<CondFormatRule, { kind: 'colorScale' }>['stops']
			}
		}
		case 'dataBar': {
			const color = resolveColor((x as { color?: Partial<ExcelJS.Color> }).color) ?? '#638EC6'
			const min = threshold(x.cfvo?.[0]) ?? undefined
			const max = threshold(x.cfvo?.[1]) ?? undefined
			return {
				...base,
				kind: 'dataBar',
				color,
				...(min ? { min } : {}),
				...(max ? { max } : {})
			}
		}
		case 'iconSet': {
			const icons =
				x.iconSet === '3Arrows'
					? '3arrows'
					: x.iconSet === '3TrafficLights1' || x.iconSet === undefined
						? '3trafficLights'
						: null
			const t1 = threshold(x.cfvo?.[1])
			const t2 = threshold(x.cfvo?.[2])
			if (!icons || !t1 || !t2) return null
			return {
				...base,
				kind: 'iconSet',
				icons,
				thresholds: [t1, t2],
				...(x.reverse ? { reverse: true } : {})
			}
		}
	}
	return null
}

const DV_TYPES = new Set(['whole', 'decimal', 'list', 'date', 'time', 'textLength', 'custom'])

function toValidation(
	dv: ExcelJS.DataValidation,
	ranges: Ranges,
	p: SheetPlan,
	encode: Encode
): ValidationRule | null {
	// see `markValidations`
	const [, type, hide] = /^(?:raw:)?(.*?)(:hide)?$/s.exec(dv.type) ?? []
	if (!DV_TYPES.has(type)) return null
	const expr = (v: unknown): string | undefined | null => {
		if (v === undefined || v === null) return undefined
		// a limit that ExcelJS could not read, in a tag that `markValidations` missed
		if (Number.isNaN(v instanceof Date ? v.getTime() : v)) return null
		if (v instanceof Date) return String(excelJsToSerial(v))
		return encode(p, String(v).replace(/^=/, ''))
	}
	const f1 = expr(dv.formulae?.[0])
	const f2 = expr(dv.formulae?.[1])
	if (f1 === null || f2 === null) return null
	const rule: ValidationRule = { ranges, type: type as ValidationRule['type'] }
	// ExcelJS sets a default `between` for every marked type
	const op = type !== 'list' && type !== 'custom' && dv.operator && OPS[dv.operator]
	if (op) rule.op = op
	if (f1 !== undefined) rule.f1 = f1
	if (f2 !== undefined) rule.f2 = f2
	if (dv.allowBlank) rule.allowBlank = true
	// xlsx `showDropDown="1"` hides the in-cell dropdown
	if (hide) rule.hideDropdown = true
	if (dv.showInputMessage && (dv.prompt || dv.promptTitle)) {
		rule.prompt = { title: dv.promptTitle, text: dv.prompt }
	}
	if (dv.showErrorMessage) {
		const style =
			dv.errorStyle === 'warning' || dv.errorStyle === 'information' ? dv.errorStyle : 'stop'
		rule.error = { style, title: dv.errorTitle, text: dv.error }
	} else rule.noAlert = true
	return rule
}

// vim: ts=4
