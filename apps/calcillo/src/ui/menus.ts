// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Context-menu definitions. Pure data: labels are English i18n keys translated by <ContextMenu>;
// `visibleItems` drops every item without `readOnly` for viewers.

import { docBaseName, downloadBlob, sanitizeFilename } from '@cloudillo/core'
import { downloadYDocExport } from '@cloudillo/crdt'
import { N_ } from '@cloudillo/react'

import { getSheet, readLink, readSheetOrder } from '../crdt/doc'
import {
	clearCells,
	deleteCols,
	deleteRows,
	deleteSheet,
	duplicateSheet,
	insertCols,
	insertRows,
	moveSheet,
	setFrozen,
	setHidden,
	setSheetColor,
	unmerge
} from '../crdt/mutations'
import { editRanges, mergeSelection } from '../grid/edit-ranges'
import { openLink } from '../grid/pointer'
import { type Axis, applySize, axisIds, dropTail } from '../grid/resize'
import { currentRange, type Selection } from '../grid/selection'
import { exportXlsx } from '../io/xlsx-export'
import { isEmptyDoc, NOT_SYNCED } from '../io/xlsx-import'
import { safeLinkUrl } from '../layout/cells'
import { DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT } from '../layout/geometry'
import { sheetMerges } from '../layout/sheet-geometry'
import { movedRank, type RankMap } from '../model/axis'
import { type ColId, cellKey, type RowId, type SheetId } from '../model/ids'
import { normalizeRange, type RankRange } from '../model/range'
import type { CommitResult, SheetSession } from '../session/session'
import { userStep } from '../session/user-step'
import { sortRows } from './sort'

declare const __APP_VERSION__: string

export interface MenuItemDef<C> {
	id: string
	/** English i18n key */
	label: string
	danger?: boolean
	/** Shown to read-only users too (it must not write) */
	readOnly?: boolean
	/** Rule above this item */
	divider?: boolean
	/** English i18n key shown under the label while `disabled` is true */
	disabledReason?: string | ((ctx: C) => string)
	/** Swatch icon (CSS colour) */
	color?: string
	disabled?: (ctx: C) => boolean
	/** Present → a submenu; `run` is then ignored */
	children?: MenuItemDef<C>[]
	run: (ctx: C) => void | Promise<void>
}

export type GridMenuZone = 'cell' | 'row' | 'col'

export interface GridMenuCtx {
	session: SheetSession
	sheetId: SheetId
	/** Already moved onto the clicked cell/header when it was outside */
	sel: Selection
	clipboard: { cut(): void; copy(): void; paste(): void }
	/** Number prompt (dialog); undefined = cancelled */
	askNumber(title: string, value: number): Promise<number | undefined>
	showNotice(notice: CommitResult['notice']): void
	openCondFormat(): void
	openValidation(): void
	/** Opens the hyperlink dialog on the active cell; absent = disabled (e.g. a virtual-tail cell) */
	openHyperlink?(): void
	openFind(): void
	/** Copies a `cl:` embed link to the current range (synchronously, in the click); absent =
	 * disabled (no resId, or the range reaches the virtual tail) */
	copyEmbedLink?(): void
	/** Opens the sort dialog on the current range; the item is disabled while absent */
	openSort?(): void
	/** Opens the PDF export dialog on the current range */
	exportPdf(): void
}

/** Fewer than two rows: nothing to sort */
const sortable = (c: GridMenuCtx) => {
	const g = normalizeRange(currentRange(c.sel))
	return g.r1 > g.r0
}

const sortBy = (c: GridMenuCtx, desc: boolean) => {
	const keys = [{ col: c.sel.active.c, desc }]
	c.showNotice(sortRows(c.session, c.sheetId, c.sel, currentRange(c.sel), keys))
}

/**
 * The active cell, or the one that shows when a merge covers it (a peer or an undo may have merged
 * the cells under the selection); undefined for a virtual-tail cell (no ids)
 */
export function activeCell(session: SheetSession, sheetId: SheetId, sel: Selection) {
	const { r, c } = sel.active
	const merged = sheetMerges(session, sheetId)?.mergeAt(r, c)
	const axis = session.axis(sheetId)
	const row = axis?.rows.idAt(merged?.r0 ?? r)
	const col = axis?.cols.idAt(merged?.c0 ?? c)
	return row && col ? { row, col } : undefined
}

/** Navigable link of the active cell (null: none or unsafe scheme) */
function activeLink(c: GridMenuCtx): string | null {
	const cell = activeCell(c.session, c.sheetId, c.sel)
	const sheet = getSheet(c.session.yDoc, c.sheetId)
	const link = sheet && cell ? readLink(sheet, cellKey(cell.row, cell.col)) : undefined
	return link ? safeLinkUrl(link.url) : null
}

export interface TabMenuCtx {
	session: SheetSession
	sheetId: SheetId
	rename(): void
	confirm(title: string, descr: string): Promise<boolean>
	/** New sheet name for a copy of `name` */
	copyName(name: string): string
	onSelect(sheetId: SheetId): void
}

export function visibleItems<C>(defs: readonly MenuItemDef<C>[], readOnly: boolean) {
	return readOnly ? defs.filter((d) => d.readOnly) : [...defs]
}

const span = (g: RankRange, axis: Axis): [number, number] =>
	axis === 'row' ? [g.r0, g.r1] : [g.c0, g.c1]

/** The lines of every selected range as `[lo, hi]`, ascending; overlapping and adjacent ones merged */
function spans(ctx: GridMenuCtx, axis: Axis): [number, number][] {
	const out: [number, number][] = []
	const all = ctx.sel.ranges.map((g) => span(g, axis)).sort((a, b) => a[0] - b[0])
	for (const [lo, hi] of all) {
		const last = out.at(-1)
		if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi)
		else out.push([lo, hi])
	}
	return out
}

/** Materialized length of an axis (inserts/deletes are clipped to it) */
function axisLen(ctx: GridMenuCtx, axis: Axis): number {
	const a = ctx.session.axis(ctx.sheetId)
	return (axis === 'row' ? a?.rows.length : a?.cols.length) ?? 0
}

function insertAt(ctx: GridMenuCtx, axis: Axis, after: boolean) {
	const len = axisLen(ctx, axis)
	userStep(ctx.session, ctx.sheetId, ctx.sel, () => {
		// from the last one, so that the ranks of the others stay
		for (const [lo, hi] of spans(ctx, axis).reverse()) {
			const at = Math.min(after ? hi + 1 : lo, len)
			const count = Math.min(hi - lo + 1, len)
			if (axis === 'row') insertRows(ctx.session.yDoc, ctx.sheetId, at, count)
			else insertCols(ctx.session.yDoc, ctx.sheetId, at, count)
		}
	})
}

function deleteSpan(ctx: GridMenuCtx, axis: Axis) {
	userStep(ctx.session, ctx.sheetId, ctx.sel, () => {
		for (const [lo, hi] of spans(ctx, axis).reverse()) {
			if (axis === 'row') deleteRows(ctx.session.yDoc, ctx.sheetId, lo, hi - lo + 1)
			else deleteCols(ctx.session.yDoc, ctx.sheetId, lo, hi - lo + 1)
		}
	})
}

const ranksIn = ([lo, hi]: [number, number]) =>
	Array.from({ length: hi - lo + 1 }, (_, i) => lo + i)

/** Ranks of every selected range along `axis`, ascending */
const ranksOf = (ctx: GridMenuCtx, axis: Axis): number[] => spans(ctx, axis).flatMap(ranksIn)

/** `ranks` without the virtual tail of whole-line selections */
const realRanks = (ctx: GridMenuCtx, axis: Axis, ranks: number[]) =>
	dropTail(ctx.session, ctx.sheetId, axis, ranks)

function hiddenIn(ctx: GridMenuCtx, axis: Axis): (RowId | ColId)[] {
	const sheet = getSheet(ctx.session.yDoc, ctx.sheetId)
	const a = ctx.session.axis(ctx.sheetId)
	if (!sheet || !a) return []
	const map = axis === 'row' ? sheet.hiddenRows : sheet.hiddenCols
	const ids = axis === 'row' ? a.rows : a.cols
	return ranksOf(ctx, axis)
		.map((r) => ids.idAt(r))
		.filter((id): id is RowId | ColId => !!id && map.has(id))
}

function hideLines(ctx: GridMenuCtx, axis: Axis, ranks: number[]) {
	userStep(ctx.session, ctx.sheetId, ctx.sel, () => {
		const ids = axisIds(ctx.session, ctx.sheetId, axis, realRanks(ctx, axis, ranks))
		setHidden(ctx.session.yDoc, ctx.sheetId, axis, ids, true)
	})
}

function unhide(ctx: GridMenuCtx, axis: Axis) {
	userStep(ctx.session, ctx.sheetId, ctx.sel, () => {
		setHidden(ctx.session.yDoc, ctx.sheetId, axis, hiddenIn(ctx, axis), false)
	})
}

function frozenId(ctx: { session: SheetSession; sheetId: SheetId }, axis: Axis) {
	return getSheet(ctx.session.yDoc, ctx.sheetId)?.frozen.get(axis === 'row' ? 'rowId' : 'colId')
}

function freeze(ctx: GridMenuCtx, axis: Axis, on: boolean) {
	// up to the current range, whatever else is selected
	const cur = ranksIn(span(currentRange(ctx.sel), axis))
	const last = realRanks(ctx, axis, cur).slice(-1)
	if (on && !last.length) return
	userStep(ctx.session, ctx.sheetId, ctx.sel, () => {
		const id = on ? axisIds(ctx.session, ctx.sheetId, axis, last)[0] : undefined
		// setFrozen deletes an omitted key: carry the other axis over
		const rowId = (axis === 'row' ? id : frozenId(ctx, 'row')) as RowId | undefined
		const colId = (axis === 'col' ? id : frozenId(ctx, 'col')) as ColId | undefined
		setFrozen(ctx.session.yDoc, ctx.sheetId, { rowId, colId })
	})
}

async function resize(ctx: GridMenuCtx, axis: Axis) {
	const axisMap = (): RankMap<string> | undefined => {
		const a = ctx.session.axis(ctx.sheetId)
		return axis === 'row' ? a?.rows : a?.cols
	}
	const [lo] = span(currentRange(ctx.sel), axis)
	const ranks = ranksOf(ctx, axis)
	const before = axisMap()
	const sheet = getSheet(ctx.session.yDoc, ctx.sheetId)
	const id = before?.idAt(lo)
	const cur = id
		? axis === 'row'
			? sheet?.rowHeights.get(id)
			: sheet?.colWidths.get(id)
		: undefined
	const size = await ctx.askNumber(
		axis === 'row' ? N_('Row height') : N_('Column width'),
		cur ?? (axis === 'row' ? DEFAULT_ROW_HEIGHT : DEFAULT_COL_WIDTH)
	)
	const after = axisMap()
	if (size === undefined || !before || !after) return
	// a peer may have inserted or deleted lines while the prompt was open
	const now = ranks.map((r) => movedRank(before, after, r)).filter((r) => r >= 0)
	if (!now.length) return
	// as Excel does: a line stored with size 0 would be out of reach of 'unhide'
	if (size === 0) hideLines(ctx, axis, now)
	else applySize(ctx.session, ctx.sheetId, ctx.sel, axis, now, size)
}

const clip = (k: 'cut' | 'copy' | 'paste', readOnly = false): MenuItemDef<GridMenuCtx> => ({
	id: k,
	label: k === 'cut' ? N_('Cut') : k === 'copy' ? N_('Copy') : N_('Paste'),
	readOnly,
	run: (c) => c.clipboard[k]()
})

function lineMenu(axis: Axis): MenuItemDef<GridMenuCtx>[] {
	const row = axis === 'row'
	return [
		clip('cut'),
		clip('copy', true),
		clip('paste'),
		{
			id: 'insert-before',
			label: row ? N_('Insert row above') : N_('Insert column left'),
			divider: true,
			run: (c) => insertAt(c, axis, false)
		},
		{
			id: 'insert-after',
			label: row ? N_('Insert row below') : N_('Insert column right'),
			run: (c) => insertAt(c, axis, true)
		},
		{
			id: 'delete',
			label: row ? N_('Delete row') : N_('Delete column'),
			danger: true,
			run: (c) => deleteSpan(c, axis)
		},
		{
			id: 'hide',
			label: row ? N_('Hide row') : N_('Hide column'),
			divider: true,
			run: (c) => hideLines(c, axis, ranksOf(c, axis))
		},
		{
			id: 'unhide',
			label: row ? N_('Unhide rows') : N_('Unhide columns'),
			disabled: (c) => !hiddenIn(c, axis).length,
			run: (c) => unhide(c, axis)
		},
		{
			id: 'resize',
			label: row ? N_('Row height…') : N_('Column width…'),
			run: (c) => resize(c, axis)
		},
		{
			id: 'freeze',
			label: N_('Freeze up to here'),
			divider: true,
			run: (c) => freeze(c, axis, true)
		},
		{
			id: 'unfreeze',
			label: row ? N_('Unfreeze rows') : N_('Unfreeze columns'),
			disabled: (c) => !frozenId(c, axis),
			run: (c) => freeze(c, axis, false)
		}
	]
}

export const GRID_MENUS: Record<GridMenuZone, MenuItemDef<GridMenuCtx>[]> = {
	cell: [
		clip('cut'),
		clip('copy', true),
		clip('paste'),
		{
			id: 'insert-row',
			label: N_('Insert row above'),
			divider: true,
			run: (c) => insertAt(c, 'row', false)
		},
		{
			id: 'insert-col',
			label: N_('Insert column left'),
			run: (c) => insertAt(c, 'col', false)
		},
		{
			id: 'delete-row',
			label: N_('Delete row'),
			danger: true,
			run: (c) => deleteSpan(c, 'row')
		},
		{
			id: 'delete-col',
			label: N_('Delete column'),
			danger: true,
			run: (c) => deleteSpan(c, 'col')
		},
		{
			id: 'clear',
			label: N_('Clear'),
			divider: true,
			run: (c) =>
				editRanges(c.session, c.sheetId, c.sel, (g) =>
					clearCells(c.session.yDoc, c.sheetId, g)
				)
		},
		{
			id: 'merge',
			label: N_('Merge cells'),
			run: (c) => mergeSelection(c.session, c.sheetId, c.sel)
		},
		{
			id: 'unmerge',
			label: N_('Unmerge cells'),
			run: (c) =>
				editRanges(c.session, c.sheetId, c.sel, (g) =>
					unmerge(c.session.yDoc, c.sheetId, g)
				)
		},
		{
			id: 'cond-format',
			label: N_('Conditional formatting…'),
			divider: true,
			readOnly: true,
			run: (c) => c.openCondFormat()
		},
		{
			id: 'validation',
			label: N_('Data validation…'),
			readOnly: true,
			run: (c) => c.openValidation()
		},
		{
			id: 'open-link',
			label: N_('Open link'),
			divider: true,
			readOnly: true,
			disabled: (c) => !activeLink(c),
			run: (c) => {
				const href = activeLink(c)
				if (href) openLink(href)
			}
		},
		{
			id: 'edit-link',
			label: N_('Hyperlink…'),
			disabled: (c) => !c.openHyperlink,
			run: (c) => c.openHyperlink?.()
		},
		{
			id: 'find',
			label: N_('Find and replace…'),
			readOnly: true,
			run: (c) => c.openFind()
		},
		{
			id: 'copy-embed-link',
			label: N_('Copy embed link to selection'),
			readOnly: true,
			disabled: (c) => !c.copyEmbedLink,
			run: (c) => c.copyEmbedLink?.()
		},
		{
			id: 'export-pdf',
			label: N_('Export to PDF'),
			readOnly: true,
			run: (c) => c.exportPdf()
		},
		{
			id: 'sort-asc',
			label: N_('Sort A→Z'),
			divider: true,
			disabled: (c) => !sortable(c),
			run: (c) => sortBy(c, false)
		},
		{
			id: 'sort-desc',
			label: N_('Sort Z→A'),
			disabled: (c) => !sortable(c),
			run: (c) => sortBy(c, true)
		},
		{
			id: 'sort-range',
			label: N_('Sort range…'),
			disabled: (c) => !c.openSort || !sortable(c),
			run: (c) => c.openSort?.()
		}
	],
	row: lineMenu('row'),
	col: lineMenu('col')
}

/** Tab colours as stored; `resolveTabColor` (`model/palette.ts`) has the value of each */
export const TAB_COLORS = [
	N_('Red'),
	N_('Orange'),
	N_('Yellow'),
	N_('Green'),
	N_('Teal'),
	N_('Blue'),
	N_('Purple'),
	N_('Pink')
].map((label) => ({ label, color: `var(--palette-${label.toLowerCase()})` }))

/** One undo step on the tab's sheet; undo goes there but keeps its selection */
const tabStep = <T>(c: TabMenuCtx, fn: () => T): T | undefined =>
	userStep(c.session, c.sheetId, null, fn)

const sheetIndex = (c: TabMenuCtx) => readSheetOrder(c.session.yDoc).indexOf(c.sheetId)

export const TAB_MENU: MenuItemDef<TabMenuCtx>[] = [
	{ id: 'rename', label: N_('Rename'), run: (c) => c.rename() },
	{
		id: 'color',
		label: N_('Colour'),
		run: () => {},
		children: [
			...TAB_COLORS.map(({ label, color }) => ({
				id: `color-${label.toLowerCase()}`,
				label,
				color,
				run: (c: TabMenuCtx) =>
					tabStep(c, () => setSheetColor(c.session.yDoc, c.sheetId, color))
			})),
			{
				id: 'color-none',
				label: N_('No colour'),
				divider: true,
				run: (c: TabMenuCtx) =>
					tabStep(c, () => setSheetColor(c.session.yDoc, c.sheetId, null))
			}
		]
	},
	{
		id: 'duplicate',
		label: N_('Duplicate'),
		run: (c) => {
			const name = getSheet(c.session.yDoc, c.sheetId)?.name ?? ''
			const id = tabStep(c, () => duplicateSheet(c.session.yDoc, c.sheetId, c.copyName(name)))
			if (id) c.onSelect(id)
		}
	},
	{
		id: 'move-left',
		label: N_('Move left'),
		divider: true,
		disabled: (c) => sheetIndex(c) <= 0,
		run: (c) => tabStep(c, () => moveSheet(c.session.yDoc, c.sheetId, sheetIndex(c) - 1))
	},
	{
		id: 'move-right',
		label: N_('Move right'),
		disabled: (c) => sheetIndex(c) >= readSheetOrder(c.session.yDoc).length - 1,
		run: (c) => tabStep(c, () => moveSheet(c.session.yDoc, c.sheetId, sheetIndex(c) + 1))
	},
	{
		id: 'delete',
		label: N_('Delete'),
		danger: true,
		divider: true,
		disabled: (c) => readSheetOrder(c.session.yDoc).length <= 1,
		run: async (c) => {
			const name = getSheet(c.session.yDoc, c.sheetId)?.name ?? ''
			if (!(await c.confirm(N_('Delete sheet'), name))) return
			tabStep(c, () => deleteSheet(c.session.yDoc, c.sheetId))
		}
	}
]

export interface DocMenuCtx {
	session: SheetSession
	/** The document has the server's state: only then an import can tell that it is empty */
	online: boolean
	/** Open the file picker (synchronously, inside the click) */
	importXlsx(): void
}

const notEmpty = (c: DocMenuCtx) => !isEmptyDoc(c.session.yDoc)

/** Whole-workbook actions in the DocBar's menu */
export const DOC_MENU: MenuItemDef<DocMenuCtx>[] = [
	{
		id: 'download-xlsx',
		label: N_('Download as xlsx'),
		readOnly: true,
		run: async (c) => {
			const blob = await exportXlsx(c.session)
			downloadBlob(blob, `${sanitizeFilename(docBaseName() || 'spreadsheet')}.xlsx`)
		}
	},
	{
		id: 'export-json',
		label: N_('Export to JSON'),
		readOnly: true,
		run: (c) => {
			downloadYDocExport(c.session.yDoc, docBaseName() || 'spreadsheet', {
				contentType: 'application/vnd.cloudillo.calcillo+json',
				appVersion: __APP_VERSION__,
				// 4: schema 2 layout; the old app exported up to 3.0.0
				formatVersion: '4.0.0',
				extension: 'calcillo'
			})
		}
	},
	{
		id: 'import-xlsx',
		label: N_('Import xlsx…'),
		divider: true,
		disabled: (c) => !c.online || notEmpty(c),
		disabledReason: (c) =>
			notEmpty(c) ? N_('Only an empty spreadsheet can import') : NOT_SYNCED,
		run: (c) => c.importXlsx()
	}
]

// vim: ts=4
