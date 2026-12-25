// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Typed access to the Yjs document layout. Readers here never write, except
// `ensureWorkbook`, which `openWorkbook` runs only for writers of non-embedded documents.

import * as Y from 'yjs'

import type { CodecCtx, SheetAxes } from '../engine/codec'
import { DEFAULT_COLS, DEFAULT_ROWS, edgeRank, RankMap } from '../model/axis'
import { type CellInput, isCellInput } from '../model/cell'
import { decodeCondFormatRule } from '../model/condfmt'
import {
	type CellKey,
	type ColId,
	cellKey,
	generateColIds,
	generateRowIds,
	generateSheetId,
	type NameId,
	type RowId,
	type RuleId,
	type SheetId
} from '../model/ids'
import {
	type CondFormatRule,
	type Hyperlink,
	isReadableRule,
	type MergeInfo,
	type NamedRange,
	type ValidationRule
} from '../model/records'
import { decodeStyle, type Style, type StyleId } from '../model/style'
import { anchorRule, fromTopLeft } from './anchor'
import { INIT_ORIGIN } from './origins'

/**
 * The document's root types. Schema 2 stores three of them under other names than the fields
 * here (`getWorkbook`): the old names belong to schema 0/1 (`io/legacy-v1.ts`).
 */
export interface Workbook {
	m: Y.Map<unknown>
	meta: Y.Map<unknown>
	sheetOrder: Y.Array<SheetId>
	sheets: Y.Map<Y.Map<unknown>>
	names: Y.Map<NamedRange>
	styleReg: Y.Map<Style>
}

/** The per-sheet Yjs structures */
export interface Sheet {
	id: SheetId
	map: Y.Map<unknown> // also holds `color: string | undefined`
	/** A plain string (last writer wins) */
	name: string
	rowOrder: Y.Array<RowId>
	colOrder: Y.Array<ColId>
	cells: Y.Map<Y.Map<CellInput>>
	styles: Y.Map<StyleId> // CellKey → StyleId
	rowStyles: Y.Map<StyleId>
	colStyles: Y.Map<StyleId>
	rowHeights: Y.Map<number>
	colWidths: Y.Map<number>
	hiddenRows: Y.Map<true>
	hiddenCols: Y.Map<true>
	merges: Y.Map<MergeInfo> // key = top-left CellKey
	hyperlinks: Y.Map<Hyperlink> // CellKey → Hyperlink
	condFormats: Y.Array<CondFormatRule>
	validations: Y.Map<ValidationRule>
	frozen: Y.Map<string> // { rowId?, colId? }
}

/** Plain Y.Map fields of a sheet (everything except name, axes, cells, condFormats) */
export const MAP_FIELDS = [
	'styles',
	'rowStyles',
	'colStyles',
	'rowHeights',
	'colWidths',
	'hiddenRows',
	'hiddenCols',
	'merges',
	'hyperlinks',
	'validations',
	'frozen'
] as const

export function getWorkbook(yDoc: Y.Doc): Workbook {
	return {
		m: yDoc.getMap('m'),
		meta: yDoc.getMap('meta'),
		sheetOrder: yDoc.getArray('sheetIds'),
		sheets: yDoc.getMap('sheetData'),
		names: yDoc.getMap('namedRanges'),
		styleReg: yDoc.getMap('styleReg')
	}
}

/**
 * Read-only view of one sheet; null when it does not exist, or when a peer left one of its
 * structures out or of another type (its data stays in the document)
 */
export function getSheet(yDoc: Y.Doc, sheetId: SheetId): Sheet | null {
	const map = yDoc.getMap('sheetData').get(sheetId)
	if (!(map instanceof Y.Map)) return null
	if (typeof map.get('name') !== 'string') return null
	const s = sheetView(sheetId, map)
	// every cell read comes through here, so the MAP_FIELDS are spelled out: a loop slows a load
	const ok =
		s.rowOrder instanceof Y.Array &&
		s.colOrder instanceof Y.Array &&
		s.condFormats instanceof Y.Array &&
		s.cells instanceof Y.Map &&
		s.styles instanceof Y.Map &&
		s.rowStyles instanceof Y.Map &&
		s.colStyles instanceof Y.Map &&
		s.rowHeights instanceof Y.Map &&
		s.colWidths instanceof Y.Map &&
		s.hiddenRows instanceof Y.Map &&
		s.hiddenCols instanceof Y.Map &&
		s.merges instanceof Y.Map &&
		s.hyperlinks instanceof Y.Map &&
		s.validations instanceof Y.Map &&
		s.frozen instanceof Y.Map
	return ok ? s : null
}

function sheetView(id: SheetId, map: Y.Map<unknown>): Sheet {
	const get = <T>(k: string) => map.get(k) as T
	return {
		id,
		map,
		name: get('name'),
		rowOrder: get('rowOrder'),
		colOrder: get('colOrder'),
		cells: get('cells'),
		styles: get('styles'),
		rowStyles: get('rowStyles'),
		colStyles: get('colStyles'),
		rowHeights: get('rowHeights'),
		colWidths: get('colWidths'),
		hiddenRows: get('hiddenRows'),
		hiddenCols: get('hiddenCols'),
		merges: get('merges'),
		hyperlinks: get('hyperlinks'),
		condFormats: get('condFormats'),
		validations: get('validations'),
		frozen: get('frozen')
	}
}

/**
 * A new (unattached) sheet map. Every row gets its (empty) `cells` row map up front, created
 * together with its RowId: two clients lazily creating the same row map concurrently would
 * lose one side's cells (Y.Map last-writer-wins on the key). `src` is a sheet's `toJSON()`
 * to copy its content (rows/cells outside `rowOrder` are dropped). Its rules may be stored ones or
 * new ones, which get their `anchor` here.
 */
export function buildSheetMap(
	name: string,
	rowOrder: readonly RowId[],
	colOrder: readonly ColId[],
	src?: Record<string, unknown>
): Y.Map<unknown> {
	const map = new Y.Map<unknown>()
	map.set('name', name)
	map.set('rowOrder', Y.Array.from([...rowOrder]))
	map.set('colOrder', Y.Array.from([...colOrder]))
	const srcCells = (src?.cells ?? {}) as Record<string, Record<string, CellInput>>
	const cells = new Y.Map<Y.Map<CellInput>>()
	for (const row of rowOrder)
		cells.set(row, new Y.Map<CellInput>(Object.entries(srcCells[row] ?? {})))
	map.set('cells', cells)
	const axes = { rows: new RankMap(rowOrder), cols: new RankMap(colOrder) }
	const stored = <T extends CondFormatRule | ValidationRule>(rule: T): T =>
		isReadableRule(rule) && !rule.anchor ? anchorRule(rule, axes) : rule
	for (const f of MAP_FIELDS) {
		const entries = Object.entries((src?.[f] ?? {}) as Record<string, unknown>)
		map.set(
			f,
			new Y.Map(
				f === 'validations'
					? entries.map(([k, v]) => [k, stored(v as ValidationRule)])
					: entries
			)
		)
	}
	map.set('condFormats', Y.Array.from(((src?.condFormats ?? []) as CondFormatRule[]).map(stored)))
	if (typeof src?.color === 'string') map.set('color', src.color)
	return map
}

/**
 * Create the first sheet (DEFAULT_ROWS × DEFAULT_COLS ids) and `meta.locale`. No-op when
 * `sheetIds` is non-empty. `openWorkbook` stamps the schema (`m.schema`).
 */
export function ensureWorkbook(yDoc: Y.Doc, locale: string, sheetName = 'Sheet1'): void {
	const wb = getWorkbook(yDoc)
	if (wb.sheetOrder.length > 0) return
	yDoc.transact(() => {
		const id = generateSheetId()
		wb.meta.set('locale', locale)
		wb.sheets.set(
			id,
			buildSheetMap(sheetName, generateRowIds(DEFAULT_ROWS), generateColIds(DEFAULT_COLS))
		)
		wb.sheetOrder.push([id])
	}, INIT_ORIGIN)
}

/**
 * Sheet ids in display order: first occurrence wins, ids missing from `sheetData` are skipped
 * (concurrent move/delete can leave both; `healOnLoad` removes them). Unreadable sheets are only
 * hidden: `healOnLoad` keeps them.
 */
export function readSheetOrder(yDoc: Y.Doc): SheetId[] {
	const { sheetOrder } = getWorkbook(yDoc)
	return [...new Set(sheetOrder.toArray())].filter((id) => getSheet(yDoc, id))
}

const rankCache = new WeakMap<Y.Array<string>, RankMap<string>>()

/**
 * Rank map of an axis, cached until the array next changes (invalidated by its own observer,
 * which runs before any `observeDeep` callback). The observer runs only when the outer
 * transaction ends: inside it the length check catches appended ids, but after an edit that
 * keeps the length (a move) the cache is stale — build `new RankMap(arr.toArray())` there.
 */
function cachedRankMap<Id extends string>(arr: Y.Array<Id>): RankMap<Id> {
	const key = arr as unknown as Y.Array<string>
	const cached = rankCache.get(key)
	let map = cached
	if (!map || map.length !== arr.length) {
		map = new RankMap<string>(arr.toArray())
		if (arr.doc) rankCache.set(key, map)
		if (arr.doc && !cached) {
			const invalidate = () => {
				rankCache.delete(key)
				arr.unobserve(invalidate)
			}
			arr.observe(invalidate)
		}
	}
	return map as unknown as RankMap<Id>
}

export function readSheetAxis(sheet: Sheet): { rows: RankMap<RowId>; cols: RankMap<ColId> } {
	return { rows: cachedRankMap(sheet.rowOrder), cols: cachedRankMap(sheet.colOrder) }
}

/** One cell's content; undefined when it is empty or malformed */
export function readCell(sheet: Sheet, row: RowId, col: ColId): CellInput | undefined {
	const rowMap: unknown = sheet.cells.get(row)
	const input = rowMap instanceof Y.Map ? rowMap.get(col) : undefined
	return isCellInput(input) ? input : undefined
}

/** Every well-formed stored cell of a sheet */
export function* eachCell(sheet: Sheet): Generator<[row: RowId, col: ColId, input: CellInput]> {
	for (const [row, rowMap] of sheet.cells.entries()) {
		if (!(rowMap instanceof Y.Map)) continue
		for (const [col, input] of rowMap.entries()) {
			if (isCellInput(input)) yield [row as RowId, col as ColId, input]
		}
	}
}

/** The merges by key, without malformed ones (any peer can write one, also up to an end id) */
export function readMerges(sheet: Sheet): [string, MergeInfo][] {
	return Array.from(sheet.merges.entries()).filter(
		([, m]) =>
			typeof m === 'object' &&
			m !== null &&
			[m.startRow, m.endRow, m.startCol, m.endCol].every(
				(id) => typeof id === 'string' && edgeRank(id) < 0
			)
	)
}

/** Longest URL Excel accepts */
const MAX_URL = 2083

/** A cell's stored hyperlink, undefined when none or malformed; `safeLinkUrl` says if it may open */
export function readLink(sheet: Sheet, key: CellKey): Hyperlink | undefined {
	const link: unknown = sheet.hyperlinks.get(key)
	if (typeof link !== 'object' || link === null) return undefined
	const { url, tooltip } = link as Record<string, unknown>
	if (typeof url !== 'string' || url.length > MAX_URL) return undefined
	return typeof tooltip === 'string' ? { url, tooltip } : { url }
}

/**
 * A filter for rules in priority order that keeps the first of those with one id: two concurrent
 * edits of a rule each reinsert it. An empty id is no id: such rules are all kept
 */
function firstCopy(): (rule: { id: RuleId }) => boolean {
	const seen = new Set<RuleId>()
	return ({ id }) => {
		if (seen.has(id)) return false
		if (id) seen.add(id)
		return true
	}
}

/**
 * The conditional-format rules that show, as stored and with their stored index, in priority order:
 * no malformed ones, and one copy of each
 */
export function shownCondFormats(sheet: Sheet): { rule: CondFormatRule; index: number }[] {
	const isFirst = firstCopy()
	return sheet.condFormats
		.toArray()
		.map((rule, index) => ({ rule, index }))
		.filter(({ rule }) => isReadableRule(rule) && decodeCondFormatRule(rule) && isFirst(rule))
}

/** `shownCondFormats` decoded; no `anchor` to mind */
export function readCondFormats(sheet: Sheet): CondFormatRule[] {
	return shownCondFormats(sheet)
		.map(({ rule }) => decodeCondFormatRule(rule))
		.filter((r) => r !== null)
		.map((r) => fromTopLeft(r, sheet.id, readSheetAxis(sheet)))
}

/** The validation rules by key, without malformed ones; no `anchor` to mind */
export function readValidations(sheet: Sheet): [string, ValidationRule][] {
	return Array.from(sheet.validations.entries())
		.filter(([, rule]) => isReadableRule(rule))
		.map(([key, rule]) => [key, fromTopLeft(rule, sheet.id, readSheetAxis(sheet))])
}

/** The defined names, without malformed records */
export function readNames(yDoc: Y.Doc): Map<NameId, NamedRange> {
	const out = new Map<NameId, NamedRange>()
	for (const [id, n] of getWorkbook(yDoc).names.entries()) {
		if (typeof n === 'object' && n !== null && typeof n.name === 'string') {
			out.set(id as NameId, n)
		}
	}
	return out
}

/** What the formula codec needs to read or write a formula of `sheetId` */
export function readCodecCtx(yDoc: Y.Doc, sheetId: SheetId): CodecCtx {
	const sheets = new Map<SheetId, string>()
	const axes = new Map<SheetId, SheetAxes>()
	for (const id of readSheetOrder(yDoc)) {
		const sh = getSheet(yDoc, id)
		if (!sh) continue
		sheets.set(id, sh.name)
		axes.set(id, readSheetAxis(sh))
	}
	return { sheetId, sheets, axes, names: readNames(yDoc) }
}

const DEFAULT_STYLE: Style = {}
/** Decoded registry entries by stored object: `styleOf` runs for every painted cell */
const styleCache = new WeakMap<object, Style>()

/**
 * Registry style of an id, without malformed properties; a missing id or registry entry is the
 * default style `{}`. The result is shared: do not change it
 */
export function styleOf(styleReg: Y.Map<Style>, id: StyleId | undefined): Style {
	const stored: unknown = id && styleReg.get(id)
	if (typeof stored !== 'object' || stored === null) return DEFAULT_STYLE
	let style = styleCache.get(stored)
	if (!style) {
		style = decodeStyle(stored)
		styleCache.set(stored, style)
	}
	return style
}

/** Effective stored style: `styles[cell] ?? rowStyles[row] ?? colStyles[col] ?? default` */
export function resolveStyle(styleReg: Y.Map<Style>, sheet: Sheet, row: RowId, col: ColId): Style {
	return styleOf(
		styleReg,
		sheet.styles.get(cellKey(row, col)) ?? sheet.rowStyles.get(row) ?? sheet.colStyles.get(col)
	)
}

/** Number format input at the cell is parsed for; a virtual-tail row or column has no id yet */
export function numFmtAt(
	yDoc: Y.Doc,
	sheetId: SheetId,
	row: RowId | undefined,
	col: ColId | undefined
): string | undefined {
	const sheet = getSheet(yDoc, sheetId)
	if (!sheet) return undefined
	// an empty id matches no cell or line style, so the other axis' style still applies
	const { styleReg } = getWorkbook(yDoc)
	return resolveStyle(styleReg, sheet, row ?? ('' as RowId), col ?? ('' as ColId)).numFmt
}

// vim: ts=4
