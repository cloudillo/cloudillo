// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Schema 0/1 → 2. The old layout (FortuneSheet cells under the roots `sheets`, `sheetOrder` and
// `names`) is read into plain plans, then written under the new roots in one transaction, so an
// interruption can never leave half a document. Sheet/row/column/name ids are kept.

import { stampDocSchema } from '@cloudillo/crdt'
import * as Y from 'yjs'

import { buildSheetMap, getWorkbook } from '../crdt/doc'
import { IMPORT_ORIGIN } from '../crdt/origins'
import { planCodec } from '../engine/codec'
import { uniqueName } from '../model/a1'
import type { CellInput, DeltaOp } from '../model/cell'
import {
	type ColId,
	cellKey,
	generateRuleId,
	type NameId,
	type RowId,
	type SheetId
} from '../model/ids'
import type { IdRange } from '../model/range'
import type {
	CompareOp,
	CondFormatPatch,
	CondFormatRule,
	MergeInfo,
	NamedRange,
	ValidationRule
} from '../model/records'
import { type BorderStyle, registerStyle, type Style } from '../model/style'
import { formatRefToken } from '../model/token'
import { N_ } from '../n'
import { CALCILLO_SCHEMA } from '../schema'
// type only: the module brings ExcelJS, which belongs in the worker
import type { SheetPlan } from './xlsx-parse'

/** The FortuneSheet `Cell` fields the old app stored (all optional, loosely typed on disk) */
interface FCell {
	v?: unknown
	f?: unknown
	ct?: unknown
	bl?: unknown
	it?: unknown
	ff?: unknown
	fs?: unknown
	fc?: unknown
	bg?: unknown
	ht?: unknown
	vt?: unknown
	un?: unknown
	cl?: unknown
	tb?: unknown
	tr?: unknown
	ps?: unknown
}

interface FCt {
	t?: string
	fa?: string
	s?: Pick<FCell, 'v' | 'bl' | 'it' | 'un' | 'cl' | 'fc' | 'fs' | 'ff'>[]
}

type FBorderSide = { style?: number; color?: string } | null | undefined

interface LegacyPlan extends Omit<SheetPlan, 'rowStyles' | 'colStyles' | 'color'> {
	/** The old sheet map */
	src: Y.Map<unknown>
}

/** The old-layout sheet `id` with its axes; undefined when it is missing or has no axis */
function legacySheet(yDoc: Y.Doc, id: string) {
	const map = yDoc.getMap('sheets').get(id)
	if (!(map instanceof Y.Map)) return undefined
	const rows = map.get('rowOrder')
	const cols = map.get('colOrder')
	if (!(rows instanceof Y.Array) || !(cols instanceof Y.Array)) return undefined
	return {
		map: map as Y.Map<unknown>,
		rows: rows.toArray() as RowId[],
		cols: cols.toArray() as ColId[]
	}
}

/** True when the old roots hold at least one usable sheet. Does not look at `m.schema`. */
export function hasLegacy(yDoc: Y.Doc): boolean {
	return yDoc
		.getArray<string>('sheetOrder')
		.toArray()
		.some((id) => legacySheet(yDoc, id) !== undefined)
}

/**
 * Convert the old-layout content of `src` into `target`, another document with no sheet under the
 * new roots, and stamp it with the current schema. `src` is never written. Throws when `target` is
 * `src` or has sheets, or `src` has no usable one; whenever it throws, nothing has been written.
 */
export function convertLegacy(src: Y.Doc, target: Y.Doc, locale: string): { warnings: string[] } {
	if (src === target) throw new Error('Cannot convert a document in place')
	const wb = getWorkbook(target)
	if (wb.sheetOrder.length > 0) throw new Error('The document is already converted')
	const warnings: string[] = []
	const warn = (w: string) => {
		if (!warnings.includes(w)) warnings.push(w)
	}

	// --- sheets in order, ids kept ---
	const plans: LegacyPlan[] = []
	for (const id of (src.getArray('sheetOrder') as Y.Array<string>).toArray()) {
		if (plans.some((p) => p.id === id)) continue
		const old = legacySheet(src, id)
		if (!old) continue
		plans.push({
			id: id as SheetId,
			name: uniqueName(String(old.map.get('name') ?? ''), plans),
			rows: old.rows,
			cols: old.cols,
			src: old.map,
			// Null-prototype: keyed by ids from the foreign document (`__proto__` included)
			cells: Object.create(null),
			styles: Object.create(null),
			rowHeights: Object.create(null),
			colWidths: Object.create(null),
			hiddenRows: Object.create(null),
			hiddenCols: Object.create(null),
			merges: Object.create(null),
			hyperlinks: Object.create(null),
			validations: {},
			frozen: {},
			condFormats: []
		})
	}
	if (!plans.length) throw new Error('The document has no sheets')

	const sheets = new Map<SheetId, string>(plans.map((p) => [p.id, p.name]))

	// --- names (same shape and ids); before formulas so they resolve ---
	const names = new Map<NameId, NamedRange>()
	for (const [id, n] of (src.getMap('names') as Y.Map<NamedRange>).entries()) {
		const name = toName(n)
		if (name && sheets.has(name.sheetId)) names.set(id as NameId, name)
		else warn('Some named ranges could not be imported')
	}

	const { encode } = planCodec(plans, sheets, () => names)
	const styleReg: Record<string, Style> = {}

	for (const p of plans) {
		const get = <T>(k: string) => p.src.get(k) as T | undefined
		const rowSet = new Set<string>(p.rows)
		const colSet = new Set<string>(p.cols)
		const styleOf = Object.create(null) as Record<string, Style>

		// --- cells: values, formulas, rich text, styles ---
		for (const [rowId, row] of get<Y.Map<Y.Map<FCell> | FCell>>('rows')?.entries() ?? []) {
			if (!rowSet.has(rowId) || !(row instanceof Y.Map)) continue
			for (const [colId, cell] of (row as Y.Map<FCell>).entries()) {
				if (!colSet.has(colId) || !cell || typeof cell !== 'object') continue
				const input = toInput(p, cell, encode, warn)
				if (input) {
					p.cells[rowId] ??= Object.create(null) as Record<string, CellInput>
					p.cells[rowId][colId] = input
				}
				const s = cellStyle(cell, warn)
				if (Object.keys(s).length) styleOf[cellKey(rowId as RowId, colId as ColId)] = s
				if (cell.ps) warn('Cell comments were not imported')
			}
		}

		// --- borders (separate map, keyed like cells) → Style.borders ---
		for (const b of get<Y.Map<BorderInfoLike>>('borders')?.values() ?? []) {
			if (!b?.style || !rowSet.has(b.rowId) || !colSet.has(b.colId)) continue
			const sides = [
				['t', b.style.top],
				['r', b.style.right],
				['b', b.style.bottom],
				['l', b.style.left]
			] as const
			const key = cellKey(b.rowId as RowId, b.colId as ColId)
			for (const [k, side] of sides) {
				const border = toBorder(side)
				if (!border) continue
				styleOf[key] ??= {}
				styleOf[key].borders = { ...styleOf[key].borders, [k]: border }
			}
		}
		for (const [key, s] of Object.entries(styleOf)) {
			const sid = registerStyle(styleReg, s)
			if (sid) p.styles[key] = sid
		}

		// --- merges, sizes, hidden (same shapes) ---
		// Never the source key: the old xlsx importer wrote `row:col`, which `healOnLoad` deletes
		for (const m of get<Y.Map<MergeInfo>>('merges')?.values() ?? []) {
			const merge = toMerge(m)
			if (merge) p.merges[cellKey(merge.startRow, merge.startCol)] = merge
			else warn('Some merged cells could not be imported')
		}
		for (const [id, h] of get<Y.Map<number>>('rowHeights')?.entries() ?? []) {
			if (typeof h === 'number' && h > 0) p.rowHeights[id] = h
		}
		for (const [id, w] of get<Y.Map<number>>('colWidths')?.entries() ?? []) {
			if (typeof w === 'number' && w > 0) p.colWidths[id] = w
		}
		for (const [id, h] of get<Y.Map<boolean>>('hiddenRows')?.entries() ?? []) {
			if (h) p.hiddenRows[id] = true
		}
		for (const [id, h] of get<Y.Map<boolean>>('hiddenCols')?.entries() ?? []) {
			if (h) p.hiddenCols[id] = true
		}

		// --- hyperlinks: linkAddress → url, linkTooltip → tooltip ---
		for (const h of get<Y.Map<HyperlinkLike>>('hyperlinks')?.values() ?? []) {
			if (!h?.linkAddress || !h.rowId || !h.colId) continue
			p.hyperlinks[cellKey(h.rowId as RowId, h.colId as ColId)] = h.linkTooltip
				? { url: h.linkAddress, tooltip: h.linkTooltip }
				: { url: h.linkAddress }
		}

		// --- frozen: Fortune `row_focus`/`column_focus` is the index of the last frozen row/col ---
		const frozen = get<Y.Map<string | number>>('frozen')
		const type = String(frozen?.get('type') ?? '')
		const focus = (k: string) => {
			const n = Number(frozen?.get(k) ?? 0)
			return Number.isInteger(n) && n >= 0 ? n : 0
		}
		if (/^(row|rangeRow|both|rangeBoth)$/.test(type)) {
			const id = p.rows[focus('rowFocus')]
			if (id) p.frozen.rowId = id
		}
		if (/^(column|rangeColumn|both|rangeBoth)$/.test(type)) {
			const id = p.cols[focus('colFocus')]
			if (id) p.frozen.colId = id
		}

		// --- validations and conditional formats → schema 2 rule shapes (new rule ids) ---
		const range = (r: RangeLike): IdRange[] | null =>
			rowSet.has(r.startRow) &&
			rowSet.has(r.endRow) &&
			colSet.has(r.startCol) &&
			colSet.has(r.endCol)
				? [
						{
							sheet: p.id,
							r0: r.startRow as RowId,
							c0: r.startCol as ColId,
							r1: r.endRow as RowId,
							c1: r.endCol as ColId
						}
					]
				: null
		for (const v of get<Y.Map<ValidationLike>>('validations')?.values() ?? []) {
			const ranges = v ? range(v) : null
			const rule = ranges ? toValidation(v, ranges) : null
			if (rule) p.validations[generateRuleId()] = rule
			else warn('Some data validations could not be imported')
		}
		for (const cf of get<Y.Array<CondFormatLike>>('conditionalFormats')?.toArray() ?? []) {
			const ranges = cf ? range(cf) : null
			const rule = ranges ? toCondFormat(cf, ranges, (t) => encode(p, t)?.f ?? null) : null
			if (rule) p.condFormats.push(rule)
			else warn('Some conditional formats could not be imported')
		}
	}

	// --- write, in one transaction. The sheet maps are built before it: Yjs keeps what a
	// throwing transaction has already written ---
	const maps = plans.map(
		(p) =>
			[
				p.id,
				buildSheetMap(p.name, p.rows, p.cols, p as unknown as Record<string, unknown>)
			] as const
	)
	target.transact(() => {
		if (!wb.meta.has('locale')) wb.meta.set('locale', locale)
		for (const [id, s] of Object.entries(styleReg)) {
			if (!wb.styleReg.has(id)) wb.styleReg.set(id, s)
		}
		for (const [id, n] of names) wb.names.set(id, n)
		for (const [id, map] of maps) wb.sheets.set(id, map)
		wb.sheetOrder.push(plans.map((p) => p.id))
		stampDocSchema(wb.m, CALCILLO_SCHEMA)
	}, IMPORT_ORIGIN)
	return { warnings }
}

// --- source shapes (the old app's, read loosely) ---

interface RangeLike {
	startRow: string
	endRow: string
	startCol: string
	endCol: string
}

interface BorderInfoLike {
	rowId: string
	colId: string
	style?: { top?: FBorderSide; bottom?: FBorderSide; left?: FBorderSide; right?: FBorderSide }
}

interface HyperlinkLike {
	rowId: string
	colId: string
	linkAddress: string
	linkTooltip?: string
}

interface ValidationLike extends RangeLike {
	type: string
	options?: { dropdown?: string[]; min?: number; max?: number; allowBlank?: boolean }
}

interface CondFormatLike extends RangeLike {
	type: string
	format?: {
		cellStyle?: { bg?: string; fc?: string; bold?: boolean; italic?: boolean }
		operator?: string
		value?: string | number
		value2?: string | number
	}
}

// --- helpers ---

const flag = (v: unknown) => Number(v) === 1
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

/**
 * Heal legacy `ct` corruption: documents saved by older versions hold the bare format string in
 * place of the `ct` object.
 */
function normalizeCt(ct: unknown): FCt | undefined {
	if (typeof ct === 'string') {
		const tokens = ct.replace(/"[^"]*"/g, '').replace(/\\./g, '')
		const t = /yy|dd|MM|HH|hh|mm|ss|\bM\b|\bd\b/.test(tokens) ? 'd' : 'n'
		return { t, fa: ct }
	}
	return ct && typeof ct === 'object' ? (ct as FCt) : undefined
}

/** Fortune `ct` format (ICU month `M`) → Excel number format (`m`); quotes/brackets/escapes kept */
function fortuneFmtToExcel(fa: string): string {
	return fa.replace(/"[^"]*"|\[[^\][]*\]|\\.|M/g, (m) => (m === 'M' ? 'm' : m))
}

const BLACK = /^(#000000|rgb\(0,0,0\))$/i

/** A segment's font or size is set and is not the cell's (`own`, else the default) */
const differs = (seg: unknown, own: unknown, dflt: number) =>
	seg !== undefined && seg !== null && seg !== '' && String(seg) !== String(own || dflt)

/** Cell → literal / formula / rich-text input; undefined for an empty cell */
function toInput(
	p: LegacyPlan,
	cell: FCell,
	encode: (p: LegacyPlan, text: string) => { f: string; ext: boolean } | null,
	warn: (w: string) => void
): CellInput | undefined {
	if (typeof cell.f === 'string' && cell.f.trim()) {
		const text = cell.f.trim().replace(/^=/, '')
		const r = encode(p, `=${text}`)
		if (!r || r.ext) warn('Some formulas could not be parsed and show #REF!')
		return { f: r?.f ?? `=${formatRefToken({ kind: 'text', text })}` }
	}
	const ct = normalizeCt(cell.ct)
	if (ct?.t === 'inlineStr' && Array.isArray(ct.s)) {
		const rt: DeltaOp[] = ct.s
			.filter((s) => typeof s === 'object' && s !== null)
			.map((s) => {
				const a: Record<string, unknown> = {}
				if (flag(s.bl)) a.bold = true
				if (flag(s.it)) a.italic = true
				if (Number(s.un) > 0) a.underline = true
				if (flag(s.cl)) a.strike = true
				const color = str(s.fc)
				// FortuneSheet wrote black into every styled segment of a cell without a colour; kept,
				// it would be unreadable in dark mode
				const filledIn = !str(cell.fc) && BLACK.test(color?.replace(/\s/g, '') ?? '')
				if (color && !filledIn) a.color = color
				if (differs(s.fs, cell.fs, 10) || differs(s.ff, cell.ff, 0)) {
					warn(N_('Fonts and font sizes of single words were not kept'))
				}
				const insert = String(s.v ?? '')
				return Object.keys(a).length ? { insert, attributes: a } : { insert }
			})
		// Without any text the plain value counts, as for every other cell
		if (rt.some((op) => op.insert !== '')) return { rt }
	}
	const v = cell.v
	if (v === undefined || v === null || v === '') return undefined
	const num = typeof v === 'number' ? v : Number(v)
	switch (ct?.t) {
		case 'n':
			return Number.isFinite(num) ? { v: num } : { v: String(v) }
		case 'd':
			return Number.isFinite(num) ? { v: num, t: 'd' } : { v: String(v) }
		case 'b':
			return {
				v: v === true || v === 1 || v === '1' || String(v).toUpperCase() === 'TRUE',
				t: 'b'
			}
		case 'e':
			return { v: String(v), t: 'e' }
	}
	if (typeof v === 'number' || typeof v === 'string') return { v }
	if (typeof v === 'boolean') return { v, t: 'b' }
	return { v: String(v) }
}

/** Fortune text rotation code (`tr`) → degrees; 3 (vertical stacked text) has no counterpart */
const ROTATION: Record<string, number> = { '1': 45, '2': -45, '4': 90, '5': -90 }
const H_ALIGN = ['center', 'left', 'right'] as const
const V_ALIGN = ['middle', 'top', 'bottom'] as const

// The source is peer-authored: copy only the known fields, and only when they are strings
const isStr = (v: unknown): v is string => typeof v === 'string'

function toName(v: unknown): NamedRange | undefined {
	const n = v as Partial<Record<keyof NamedRange, unknown>> | null
	if (!n || typeof n !== 'object') return undefined
	const { sheetId, r0, c0, r1, c1, name, desc } = n
	if (![sheetId, r0, c0, r1, c1, name].every(isStr)) return undefined
	return {
		sheetId: sheetId as SheetId,
		r0: r0 as RowId,
		c0: c0 as ColId,
		r1: r1 as RowId,
		c1: c1 as ColId,
		name: name as string,
		...(isStr(desc) && { desc })
	}
}

function toMerge(v: unknown): MergeInfo | undefined {
	const m = v as Partial<Record<keyof MergeInfo, unknown>> | null
	if (!m || typeof m !== 'object') return undefined
	const { startRow, endRow, startCol, endCol } = m
	if (![startRow, endRow, startCol, endCol].every(isStr)) return undefined
	return {
		startRow: startRow as RowId,
		endRow: endRow as RowId,
		startCol: startCol as ColId,
		endCol: endCol as ColId
	}
}

/** What a numeric `ff` (also as a string) stands for; 0 is the default font */
const FONT_BY_INDEX = [undefined, 'Arial', 'Tahoma', 'Verdana']

function cellStyle(cell: FCell, warn: (w: string) => void): Style {
	const s: Style = {}
	if (cell.ff !== undefined && cell.ff !== null && cell.ff !== '') {
		const i = Number(cell.ff)
		const font = Number.isNaN(i) ? str(cell.ff) : FONT_BY_INDEX[i]
		if (font) s.fontFamily = font
		else if (i !== 0) warn('Some fonts given by index were not imported')
	}
	const fs = Number(cell.fs)
	if (cell.fs !== undefined && Number.isFinite(fs) && fs > 0) s.fontSize = fs
	if (flag(cell.bl)) s.bold = true
	if (flag(cell.it)) s.italic = true
	if (Number(cell.un) > 0) s.underline = true
	if (flag(cell.cl)) s.strike = true
	const color = str(cell.fc)
	if (color) s.color = color
	const fill = str(cell.bg)
	if (fill) s.fill = fill
	if (cell.ht !== undefined && cell.ht !== null) {
		const h = H_ALIGN[Number(cell.ht)]
		if (h) s.hAlign = h
	}
	if (cell.vt !== undefined && cell.vt !== null) {
		const v = V_ALIGN[Number(cell.vt)]
		if (v) s.vAlign = v
	}
	// Fortune: '2' = wrap; the old app's xlsx importer wrote '1', and its exporter reads both as wrap
	if (String(cell.tb) === '1' || String(cell.tb) === '2') s.wrap = true
	if (cell.tr !== undefined && cell.tr !== null && String(cell.tr) !== '0') {
		const r = ROTATION[String(cell.tr)]
		if (r) s.rotation = r
		else warn('Vertical text was imported as horizontal text')
	}
	const fa = normalizeCt(cell.ct)?.fa
	if (fa && fa !== 'General') s.numFmt = fortuneFmtToExcel(fa)
	return s
}

/** Fortune border style codes (FortuneSheet core `borderType`) → xlsx style names */
const BORDER: Record<number, BorderStyle> = {
	1: 'thin',
	2: 'hair',
	3: 'dotted',
	4: 'dashed',
	5: 'dashDot',
	6: 'dashDotDot',
	7: 'double',
	8: 'medium',
	9: 'mediumDashed',
	10: 'mediumDashDot',
	11: 'mediumDashDotDot',
	12: 'slantDashDot',
	13: 'thick'
}

function toBorder(side: FBorderSide): { style: BorderStyle; color?: string } | null {
	if (!side) return null
	// the old app's renderer treated a side without a style as thin
	const style = BORDER[side.style ?? 1]
	if (!style) return null
	const color = str(side.color)
	return color ? { style, color } : { style }
}

/** Bound for an unbounded schema 1 "number" rule (xlsx decimal rules need an operator) */
const NUM_ANY = '99999999999999'

const VALIDATION_TYPE = { number: 'decimal', date: 'date', text: 'textLength' } as const

function toValidation(v: ValidationLike, ranges: IdRange[]): ValidationRule | null {
	const o = v.options ?? {}
	const base = o.allowBlank ? { ranges, allowBlank: true } : { ranges }
	switch (v.type) {
		case 'dropdown': {
			const items = Array.isArray(o.dropdown) ? o.dropdown.map(String) : []
			if (!items.length) return null
			const q = (s: string) => `"${s.replace(/"/g, '""')}"`
			// a literal list splits on commas; an array constant keeps them inside items.
			// xlsx export writes f1 as is and Excel rejects array constants in list
			// validation; write the items to a hidden range if that matters
			const f1 = items.some((s) => s.includes(','))
				? `{${items.map(q).join(',')}}`
				: q(items.join(','))
			return { ...base, type: 'list', f1 }
		}
		case 'checkbox':
			return { ...base, type: 'list', f1: '"TRUE,FALSE"' }
		case 'number':
		case 'date':
		case 'text': {
			const type = VALIDATION_TYPE[v.type]
			const min = typeof o.min === 'number' ? String(o.min) : undefined
			const max = typeof o.max === 'number' ? String(o.max) : undefined
			if (min !== undefined && max !== undefined)
				return { ...base, type, op: 'between', f1: min, f2: max }
			if (min !== undefined) return { ...base, type, op: 'ge', f1: min }
			if (max !== undefined) return { ...base, type, op: 'le', f1: max }
			// "any number" as a huge between; a dedicated type if the validator grows one
			return type === 'decimal'
				? { ...base, type, op: 'between', f1: `-${NUM_ANY}`, f2: NUM_ANY }
				: null
		}
	}
	return null
}

const CF_OPS: Record<string, CompareOp> = {
	greaterThan: 'gt',
	lessThan: 'lt',
	between: 'between',
	equal: 'eq',
	notEqual: 'ne'
}

function toCondFormat(
	cf: CondFormatLike,
	ranges: IdRange[],
	encode: (text: string) => string | null
): CondFormatRule | null {
	const base = { id: generateRuleId(), ranges }
	const fmt = cf.format ?? {}
	switch (cf.type) {
		case 'cellValue': {
			const op = fmt.operator ? CF_OPS[fmt.operator] : undefined
			const a = operand(fmt.value, encode)
			if (!op || a === null) return null
			const b = op === 'between' ? operand(fmt.value2, encode) : undefined
			if (b === null) return null
			const cs = fmt.cellStyle ?? {}
			const patch: CondFormatPatch = {}
			if (cs.bg) patch.fill = cs.bg
			if (cs.fc) patch.color = cs.fc
			if (cs.bold) patch.bold = true
			if (cs.italic) patch.italic = true
			return { ...base, kind: 'value', op, a, ...(b ? { b } : {}), patch }
		}
		// schema 1 keeps no parameters for these (only cellStyle/operator/value): Excel's defaults
		case 'colorScale':
			return {
				...base,
				kind: 'colorScale',
				stops: [
					{ at: { type: 'min' }, color: '#F8696B' },
					{ at: { type: 'percentile', value: 50 }, color: '#FFEB84' },
					{ at: { type: 'max' }, color: '#63BE7B' }
				]
			}
		case 'dataBar':
			return { ...base, kind: 'dataBar', color: '#638EC6' }
		case 'iconSet':
			return {
				...base,
				kind: 'iconSet',
				icons: '3trafficLights',
				thresholds: [
					{ type: 'percent', value: 33 },
					{ type: 'percent', value: 67 }
				]
			}
	}
	return null
}

/** CF operand → expression token text: number as is, `=…` through the codec, else quoted text */
function operand(v: unknown, encode: (text: string) => string | null): string | null {
	if (v === undefined || v === null || v === '') return null
	if (typeof v === 'number') return Number.isFinite(v) ? String(v) : null
	const s = String(v).trim()
	if (s.startsWith('=')) return encode(s.slice(1))
	if (s !== '' && Number.isFinite(Number(s))) return s
	return `"${s.replace(/"/g, '""')}"`
}

// vim: ts=4
