// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// document → xlsx, the inverse of `xlsx-import.ts`: units, frozen splits,
// CF/DV operator names and colours are mapped back so an export → import round-trips.

import ExcelJS from 'exceljs'
import JSZip from 'jszip'

import {
	eachCell,
	getSheet,
	getWorkbook,
	readCell,
	readCondFormats,
	readLink,
	readMerges,
	readNames,
	readSheetAxis,
	readValidations,
	resolveStyle,
	type Sheet,
	styleOf
} from '../crdt/doc'
import { liveRank } from '../crdt/repair'
import {
	type CodecCtx,
	formulaFromInput,
	formulaToDisplay,
	type SheetAxes,
	serialize,
	tailAxes
} from '../engine/codec'
import { parse } from '../engine/parser'
import { offsetRefs } from '../engine/refs'
import { isErr, topLeft } from '../engine/value'
import { safeLinkUrl } from '../layout/cells'
import { boundedSize, DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT } from '../layout/geometry'
import { MergeIndex } from '../layout/merges'
import { formatCellA1, quoteSheetName } from '../model/a1'
import { type CellInput, type DeltaOp, decodeRunStyle, plainText } from '../model/cell'
import {
	type CellKey,
	type ColId,
	cellKey,
	type RowId,
	type SheetId,
	splitCellKey
} from '../model/ids'
import { resolveTabColor } from '../model/palette'
import type { IdRange, RankRange } from '../model/range'
import { idRangeToRank, intersectRanges, subtractRange } from '../model/range'
import type { CfThreshold, CondFormatPatch, CondFormatRule, ValidationRule } from '../model/records'
import type { Style } from '../model/style'
import type { SheetSession } from '../session/session'
import { XLFN } from './xlfn'
import { serialToExcelJs } from './xlsx-date'

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

const XLFN_RE = new RegExp(
	`"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\\p{L}\\p{N}_.])(${XLFN.replace(/\./g, '\\.').replace(/ /g, '|')})\\(`,
	'gu'
)

/** Such functions need an `_xlfn.` prefix in the file; string literals and sheet names are skipped */
const addPrefixes = (f: string): string =>
	f.replace(XLFN_RE, (m, name?: string) => (name ? `_xlfn.${m}` : m))

/**
 * Calls that reach outside the workbook when Excel opens the file: any peer can store one. String
 * literals and sheet names match too, without the group. Other functions that Calcillo does not know
 * are kept
 */
const OUTSIDE_RE =
	/"(?:[^"]|"")*"|'(?:[^']|'')*'|(?<![\p{L}\p{N}_.])(?:_xlfn\.|_xlws\.)*(WEBSERVICE|IMAGE|RTD|CALL|REGISTER\.ID)\s*\(/giu

const reachesOutside = (f: string): boolean => [...f.matchAll(OUTSIDE_RE)].some((m) => m[1])

/**
 * A sheet name Excel (and ExcelJS) accepts, not yet in `taken` (lower case), which it joins:
 * no `* ? : \ / [ ]`, no `'` at either end, not `History`, at most 31 characters, unique
 */
function xlsxSheetName(name: string, taken: Set<string>): string {
	const trim = (s: string) => s.replace(/^'+|'+$/g, '')
	let base = trim(name.replace(/[*?:\\/[\]]/g, '_')) || 'Sheet'
	if (base.toLowerCase() === 'history') base += '_'
	// the cut may leave a quote or half of a surrogate pair at the end
	const cut = (n: number) => trim(base.slice(0, n).replace(/[\uD800-\uDBFF]$/, ''))
	let out = cut(31)
	for (let i = 2; taken.has(out.toLowerCase()); i++) {
		const suffix = ` (${i})`
		out = cut(31 - suffix.length) + suffix
	}
	taken.add(out.toLowerCase())
	return out
}

type Disp = (f: string, ctx?: CodecCtx) => string | null

/** Whether formulas can use `s` as a name: any peer can store any text */
function isNameText(s: string): boolean {
	const r = parse(s)
	return !('error' in r) && r.ast.kind === 'name' && r.ast.text === s
}

/** Every sheet in order, with formulas (A1 text) + cached results and `fullCalcOnLoad` */
export async function exportXlsx(session: SheetSession): Promise<Blob> {
	await session.settled()
	// closed meanwhile: the rest will never be calculated
	if (session.calculating()) throw new Error('Closed before the calculation finished')
	const { yDoc } = session
	const wb = getWorkbook(yDoc)
	const out = new ExcelJS.Workbook()
	out.calcProperties.fullCalcOnLoad = true

	const order = session.sheetIds()
	const sheets = new Map<SheetId, string>()
	const axes = new Map<SheetId, SheetAxes>()
	const views = new Map<SheetId, Sheet>()
	const taken = new Set<string>()
	for (const id of order) {
		const sh = getSheet(yDoc, id)
		if (!sh) continue
		views.set(id, sh)
		sheets.set(id, xlsxSheetName(sh.name, taken))
		axes.set(id, readSheetAxis(sh))
	}
	const names = readNames(yDoc)

	for (const [id, sh] of views) {
		const ctx: CodecCtx = { sheetId: id, sheets, axes, names }
		const { rows, cols } = axes.get(id) as SheetAxes
		const rank = (r: IdRange | RankRange): RankRange | null =>
			'sheet' in r ? idRangeToRank(r, rows, cols) : r
		/**
		 * Stored text → the formula in the file. Null when the engine cannot read it (any peer can
		 * store any text): Excel could, as an external or DDE reference; or when it reaches outside
		 */
		const disp: Disp = (f, c = ctx) => {
			const text = formulaToDisplay(f, c).replace(/^=/, '')
			const r = formulaFromInput(text, c)
			return 'error' in r || r.ext || reachesOutside(text) ? null : addPrefixes(text)
		}
		/** `disp` with the relative references moved */
		const shifted = (f: string, dRow: number, dCol: number) => {
			const p = dRow || dCol ? parse(f) : undefined
			if (!p || 'error' in p) return disp(f)
			const { ast, extend } = offsetRefs(p.ast, dRow, dCol, ctx)
			const longer = new Map([...axes, ...tailAxes(extend, (s) => axes.get(s))])
			return disp(serialize(ast), { ...ctx, axes: longer })
		}

		// frozen: ySplit = rank of the last frozen row + 1 (importer: rows[ySplit - 1])
		const fr = sh.frozen.get('rowId') as RowId | undefined
		const fc = sh.frozen.get('colId') as ColId | undefined
		const ySplit = fr ? liveRank(rows, fr) + 1 : 0
		const xSplit = fc ? liveRank(cols, fc) + 1 : 0
		const tab = toArgb(sh.map.get('color') as string | undefined)
		const ws = out.addWorksheet(sheets.get(id), {
			...(tab ? { properties: { tabColor: { argb: tab } } } : {}),
			...(ySplit > 0 || xSplit > 0
				? { views: [{ state: 'frozen' as const, xSplit, ySplit }] }
				: {})
		})

		// row/col properties first: cells created later inherit the row/col style
		for (const [rowId, h] of sh.rowHeights) {
			const r = liveRank(rows, rowId as RowId)
			// px → pt
			if (r >= 0) ws.getRow(r + 1).height = (boundedSize(h, DEFAULT_ROW_HEIGHT) * 72) / 96
		}
		for (const [rowId] of sh.hiddenRows) {
			const r = liveRank(rows, rowId as RowId)
			if (r < 0) continue
			const row = ws.getRow(r + 1)
			row.hidden = true
			// ExcelJS drops a row with neither cells nor height, and its hidden flag with it
			if (!row.height) row.height = (DEFAULT_ROW_HEIGHT * 72) / 96
		}
		for (const [rowId, sid] of sh.rowStyles) {
			const r = liveRank(rows, rowId as RowId)
			// ExcelJS has `Row.style` at runtime but not in its typings
			if (r >= 0)
				(ws.getRow(r + 1) as unknown as { style: Partial<ExcelJS.Style> }).style =
					toXlsxStyle(styleOf(wb.styleReg, sid))
		}
		for (const [colId, w] of sh.colWidths) {
			const c = liveRank(cols, colId as ColId)
			// px → characters
			if (c >= 0) ws.getColumn(c + 1).width = boundedSize(w, DEFAULT_COL_WIDTH) / 7
		}
		for (const [colId] of sh.hiddenCols) {
			const c = liveRank(cols, colId as ColId)
			if (c >= 0) ws.getColumn(c + 1).hidden = true
		}
		for (const [colId, sid] of sh.colStyles) {
			const c = liveRank(cols, colId as ColId)
			if (c >= 0) ws.getColumn(c + 1).style = toXlsxStyle(styleOf(wb.styleReg, sid))
		}

		// values; every cell holding an input or a cell style gets its resolved style
		const touched = new Set<string>()
		const cell = (rowId: RowId, colId: ColId) => {
			const r = liveRank(rows, rowId)
			const c = liveRank(cols, colId)
			if (r < 0 || c < 0) return null
			const x = ws.getCell(r + 1, c + 1)
			const key = cellKey(rowId, colId)
			if (!touched.has(key)) {
				touched.add(key)
				const s = resolveStyle(wb.styleReg, sh, rowId, colId)
				const numFmt = s.numFmt ?? session.impliedFormat(id, rowId, colId)
				// also when default: ExcelJS made the cell inherit its row's or column's style. It
				// writes no empty cell of the default style, so one that only shadows a styled row
				// or column comes back with that style
				x.style = toXlsxStyle(numFmt ? { ...s, numFmt } : s)
			}
			return x
		}
		for (const [rowId, colId, input] of eachCell(sh)) {
			const x = cell(rowId, colId)
			if (x) x.value = toValue(input, session, id, rowId, colId, disp)
		}
		for (const key of sh.styles.keys()) {
			const { row, col } = splitCellKey(key as CellKey)
			cell(row, col)
		}
		for (const key of sh.hyperlinks.keys()) {
			const { row, col } = splitCellKey(key as CellKey)
			const input = readCell(sh, row, col)
			// ExcelJS writes a linked cell as text: a formula, number, date, boolean or error keeps
			// its value and loses the link
			if (input && !('rt' in input)) {
				if ('f' in input || typeof input.v !== 'string' || input.t === 'e') continue
			}
			// peer-supplied: no javascript:, UNC or other scheme Excel would follow
			const link = readLink(sh, key as CellKey)
			if (!link || !safeLinkUrl(link.url)) continue
			const x = cell(row, col)
			if (!x) continue
			x.value = {
				text: input ? plainText(input) : link.url,
				hyperlink: link.url,
				...(link.tooltip ? { tooltip: link.tooltip } : {})
			}
		}

		// ExcelJS throws on overlapping merges, which concurrent edits may have left
		const merges = readMerges(sh).map(([, m]) => m)
		for (const r of new MergeIndex(merges, rows, cols).ranges) {
			ws.mergeCellsWithoutStyle(r.r0 + 1, r.c0 + 1, r.r1 + 1, r.c1 + 1)
		}

		// conditional formats: one block per rule, array order = priority
		readCondFormats(sh).forEach((rule, i) => {
			const rs = rule.ranges.map((r) => rank(r)).filter((r): r is RankRange => !!r)
			if (!rs.length) return
			const x = toCfRule(rule, i + 1, rs[0], disp)
			if (x)
				ws.addConditionalFormatting({
					ref: rs.map((r) => rangeRef(r)).join(' '),
					rules: [x]
				})
		})

		// Excel allows one validation per cell: the first rule gets it, as in `ruleAt`. The formulas of
		// an entry are relative to its top-left cell. Not in the typings; ExcelJS 4.4.0 also takes a
		// range as the key
		const { dataValidations } = ws as unknown as {
			dataValidations: { add(ref: string, dv: ExcelJS.DataValidation): void }
		}
		const written: RankRange[] = []
		for (const [, rule] of readValidations(sh)) {
			const live = rule.ranges.map((x) => rank(x))
			// what `evalRule` anchors the formulas to
			const anchor = live.find((r) => r !== null)
			if (!anchor) continue
			for (const r of live) {
				if (!r) continue
				const free = written
					.filter((w) => intersectRanges(r, w))
					.reduce((left, w) => left.flatMap((x) => subtractRange(x, w)), [r])
				for (const x of free) {
					const [dRow, dCol] = [x.r0 - anchor.r0, x.c0 - anchor.c0]
					// a range even for one cell: ExcelJS joins equal single-cell entries, whose
					// formulas belong to different cells
					const from = formatCellA1({ row: x.r0, col: x.c0 })
					const to = formatCellA1({ row: x.r1, col: x.c1 })
					const dv = toValidation(rule, (f) => shifted(f, dRow, dCol))
					if (!dv) continue
					dataValidations.add(`${from}:${to}`, dv)
					written.push(x)
				}
			}
		}
	}

	const defined = new Map<string, string[]>()
	for (const n of names.values()) {
		const a = axes.get(n.sheetId)
		const sheetName = sheets.get(n.sheetId)
		const r = a && idRangeToRank({ sheet: n.sheetId, ...n }, a.rows, a.cols)
		if (!r || sheetName === undefined || !isNameText(n.name)) continue
		// concurrent edits can leave two equal names: one entry, as a file must not repeat a name
		const refs = defined.get(n.name) ?? []
		refs.push(`${quoteSheetName(sheetName)}!${rangeRef(r, true)}`)
		defined.set(n.name, refs)
	}
	// ExcelJS 4.4.0 (`doc/defined-names.js`) keeps names cell by cell, a million for a whole column:
	// the writer only reads `model`, so hand it that
	const model = Array.from(defined, ([name, ranges]) => ({ name, ranges }))
	Object.assign(out, { _definedNames: { model } })

	const buf = (await out.xlsx.writeBuffer()) as ArrayBuffer
	const hides = [...sheets.keys()].some((id) =>
		[...(getSheet(session.yDoc, id)?.validations.values() ?? [])].some((r) => r?.hideDropdown)
	)
	return new Blob([hides ? await hideDropdowns(buf) : buf], { type: XLSX_MIME })
}

/** Stands for `showDropDown`, which ExcelJS 4.4.0 never writes, in an attribute that it does */
const HIDE_DROPDOWN = 'hideDropdown'

/** User text cannot hold the marker attribute, as its quotes are escaped */
async function hideDropdowns(xlsx: ArrayBuffer): Promise<ArrayBuffer> {
	const zip = await JSZip.loadAsync(xlsx)
	for (const file of zip.file(/^xl\/worksheets\/sheet[^/]*\.xml$/)) {
		const xml = await file.async('string')
		zip.file(file.name, xml.replaceAll(` operator="${HIDE_DROPDOWN}"`, ' showDropDown="1"'))
	}
	return zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })
}

function toValue(
	input: CellInput,
	session: SheetSession,
	sheetId: SheetId,
	row: RowId,
	col: ColId,
	disp: Disp
): ExcelJS.CellValue {
	if ('rt' in input) return { richText: input.rt.map(richPart) }
	if ('f' in input) {
		const v = topLeft(session.value(sheetId, row, col))
		const result = isErr(v) ? { error: v.err } : (v ?? undefined)
		const formula = disp(input.f)
		// without a usable formula its value is left, normally an error
		return (formula === null ? result : { formula, result }) as ExcelJS.CellValue
	}
	if (input.t === 'd' && typeof input.v === 'number') return serialToExcelJs(input.v)
	if (input.t === 'e') return { error: String(input.v) } as ExcelJS.CellErrorValue
	return input.v
}

function richPart(op: DeltaOp): ExcelJS.RichText {
	const text = typeof op.insert === 'string' ? op.insert : ''
	const a = decodeRunStyle(op.attributes)
	const font: Partial<ExcelJS.Font> = {}
	if (a.bold) font.bold = true
	if (a.italic) font.italic = true
	if (a.underline) font.underline = true
	if (a.strike) font.strike = true
	const color = toArgb(a.color)
	if (color) font.color = { argb: color }
	return Object.keys(font).length ? { text, font } : { text }
}

// a number matches `NUM` in one way only: a long run of digits must not be split at every position
const NUM = String.raw`(?:\d+(?:\.\d+)?|\.\d+)`
const RGB = new RegExp(
	String.raw`^rgba?\(\s*(-?${NUM})\s*,\s*(-?${NUM})\s*,\s*(-?${NUM})\s*(?:,\s*(${NUM})%?\s*)?\)$`,
	'i'
)

/**
 * CSS colour → ExcelJS ARGB: hex, the tab palette, and the `rgb()`/`rgba()` that pasted HTML brings
 * (opaque, as Excel has no alpha; fully transparent is no colour). Undefined for anything else,
 * named colours too
 */
function toArgb(color: string | undefined): string | undefined {
	const css = color && resolveTabColor(color)
	if (!css) return undefined
	const rgb = RGB.exec(css)
	if (rgb) {
		if (rgb[4] !== undefined && Number(rgb[4]) === 0) return undefined
		const hex2 = (ch: string) =>
			Math.round(Math.min(255, Math.max(0, Number(ch))))
				.toString(16)
				.padStart(2, '0')
		return `FF${rgb.slice(1, 4).map(hex2).join('').toUpperCase()}`
	}
	const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(css)
	if (!m) return undefined
	const hex = m[1].length === 3 ? [...m[1]].map((ch) => ch + ch).join('') : m[1]
	return `FF${hex.toUpperCase()}`
}

function toXlsxStyle(s: Style): Partial<ExcelJS.Style> {
	const out: Partial<ExcelJS.Style> = {}
	const font: Partial<ExcelJS.Font> = {}
	if (s.fontFamily) font.name = s.fontFamily
	if (s.fontSize) font.size = s.fontSize
	if (s.bold) font.bold = true
	if (s.italic) font.italic = true
	if (s.underline) font.underline = true
	if (s.strike) font.strike = true
	const color = toArgb(s.color)
	if (color) font.color = { argb: color }
	if (Object.keys(font).length) out.font = font
	const fill = toArgb(s.fill)
	if (fill) out.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fill } }
	const al: Partial<ExcelJS.Alignment> = {}
	if (s.hAlign) al.horizontal = s.hAlign
	if (s.vAlign) al.vertical = s.vAlign
	if (s.wrap) al.wrapText = true
	if (s.rotation) al.textRotation = s.rotation
	if (Object.keys(al).length) out.alignment = al
	if (s.numFmt) out.numFmt = s.numFmt
	if (s.borders) {
		const border: Partial<ExcelJS.Borders> = {}
		const sides = [
			['t', 'top'],
			['r', 'right'],
			['b', 'bottom'],
			['l', 'left']
		] as const
		for (const [k, side] of sides) {
			const b = s.borders[k]
			if (!b) continue
			const c = toArgb(b.color)
			border[side] = c ? { style: b.style, color: { argb: c } } : { style: b.style }
		}
		out.border = border
	}
	return out
}

const OPS = {
	gt: 'greaterThan',
	lt: 'lessThan',
	ge: 'greaterThanOrEqual',
	le: 'lessThanOrEqual',
	eq: 'equal',
	ne: 'notEqual',
	between: 'between',
	notBetween: 'notBetween'
} as const

function rangeRef(r: RankRange, abs = false): string {
	const a = formatCellA1({ row: r.r0, col: r.c0, absRow: abs, absCol: abs })
	const b = formatCellA1({ row: r.r1, col: r.c1, absRow: abs, absCol: abs })
	return a === b ? a : `${a}:${b}`
}

function patchStyle(p: CondFormatPatch): Partial<ExcelJS.Style> {
	const out: Partial<ExcelJS.Style> = {}
	const font: Partial<ExcelJS.Font> = {}
	if (p.bold) font.bold = true
	if (p.italic) font.italic = true
	if (p.strike) font.strike = true
	const color = toArgb(p.color)
	if (color) font.color = { argb: color }
	if (Object.keys(font).length) out.font = font
	// dxf solid fills carry the colour in bgColor (the importer reads it there first)
	const fill = toArgb(p.fill)
	if (fill) out.fill = { type: 'pattern', pattern: 'solid', bgColor: { argb: fill } }
	return out
}

const cfvo = (t: CfThreshold): ExcelJS.Cvfo =>
	(t.value === undefined ? { type: t.type } : { type: t.type, value: t.value }) as ExcelJS.Cvfo

/** Excel string literal */
const quote = (s: string) => `"${s.replace(/"/g, '""')}"`

/** The expressions of a rule that are set, for the file; null when one is unusable */
function exprs(fs: (string | undefined)[], disp: Disp): string[] | null {
	const out = fs.filter((f) => f !== undefined).map((f) => disp(f))
	return out.every((f) => f !== null) ? out : null
}

/** Null when the rule has no equivalent or an unusable expression */
function toCfRule(
	rule: CondFormatRule,
	priority: number,
	first: RankRange,
	disp: Disp
): ExcelJS.ConditionalFormattingRule | null {
	const base = { priority, ...(rule.stopIfTrue ? { stopIfTrue: true } : {}) }
	switch (rule.kind) {
		case 'value': {
			const formulae = exprs([rule.a, rule.b], disp)
			return (
				formulae &&
				({
					...base,
					type: 'cellIs',
					operator: OPS[rule.op],
					formulae,
					style: patchStyle(rule.patch)
				} as ExcelJS.ConditionalFormattingRule)
			)
		}
		case 'formula': {
			const formulae = exprs([rule.f], disp)
			return (
				formulae &&
				({
					...base,
					type: 'expression',
					formulae,
					style: patchStyle(rule.patch)
				} as ExcelJS.ConditionalFormattingRule)
			)
		}
		case 'text': {
			const tl = formatCellA1({ row: first.r0, col: first.c0 })
			if (rule.op === 'contains') {
				return {
					...base,
					type: 'containsText',
					operator: 'containsText',
					text: rule.text,
					// ExcelJS would build it without escaping the text
					formulae: [`NOT(ISERROR(SEARCH(${quote(rule.text)},${tl})))`],
					style: patchStyle(rule.patch)
				} as ExcelJS.ConditionalFormattingRule
			}
			// ExcelJS has no beginsWith/endsWith: an equivalent expression relative to the top-left
			const fn = rule.op === 'begins' ? 'LEFT' : 'RIGHT'
			return {
				...base,
				type: 'expression',
				formulae: [`${fn}(${tl},${rule.text.length})=${quote(rule.text)}`],
				style: patchStyle(rule.patch)
			} as ExcelJS.ConditionalFormattingRule
		}
		case 'colorScale':
			return {
				...base,
				type: 'colorScale',
				cfvo: rule.stops.map((s) => cfvo(s.at)),
				color: rule.stops.map((s) => ({ argb: toArgb(s.color) ?? 'FF000000' }))
			} as ExcelJS.ConditionalFormattingRule
		case 'dataBar':
			return {
				...base,
				type: 'dataBar',
				cfvo: [cfvo(rule.min ?? { type: 'min' }), cfvo(rule.max ?? { type: 'max' })],
				color: { argb: toArgb(rule.color) ?? 'FF638EC6' }
			} as unknown as ExcelJS.ConditionalFormattingRule
		case 'iconSet':
			return {
				...base,
				type: 'iconSet',
				iconSet: rule.icons === '3arrows' ? '3Arrows' : '3TrafficLights1',
				cfvo: [
					{ type: 'percent', value: 0 },
					cfvo(rule.thresholds[0]),
					cfvo(rule.thresholds[1])
				],
				...(rule.reverse ? { reverse: true } : {})
			} as ExcelJS.ConditionalFormattingRule
	}
	return null
}

/** Excel's limit for a list written out in the rule: it repairs a file with a longer one */
const MAX_LIST_TEXT = 255

/** Null when an expression is unusable, or a list too long */
function toValidation(rule: ValidationRule, disp: Disp): ExcelJS.DataValidation | null {
	const formulae = exprs([rule.f1, rule.f2], disp)
	if (!formulae) return null
	const list = rule.type === 'list' ? /^"((?:[^"]|"")*)"$/.exec(formulae[0] ?? '') : null
	if (list && list[1].length > MAX_LIST_TEXT) return null
	const dv: Record<string, unknown> = { type: rule.type }
	if (rule.op) dv.operator = OPS[rule.op]
	// ExcelJS compares the type with `===`, which a String object fails: it then writes the limits of
	// a date as they are, where it would pass `TODAY()` or 45000 through `new Date()`, and the
	// operator of a list
	const hide = rule.type === 'list' && rule.hideDropdown
	if (hide || rule.type === 'date') dv.type = new String(rule.type)
	if (hide) dv.operator = HIDE_DROPDOWN
	if (formulae.length) dv.formulae = formulae
	if (rule.allowBlank) dv.allowBlank = true
	if (rule.prompt) {
		dv.showInputMessage = true
		if (rule.prompt.title) dv.promptTitle = rule.prompt.title
		if (rule.prompt.text) dv.prompt = rule.prompt.text
	}
	if (!rule.noAlert) {
		dv.showErrorMessage = true
		dv.errorStyle = rule.error?.style ?? 'stop'
		if (rule.error?.title) dv.errorTitle = rule.error.title
		if (rule.error?.text) dv.error = rule.error.text
	}
	return dv as unknown as ExcelJS.DataValidation
}

// vim: ts=4
