// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// One `ChangeSet` per transaction, derived from `observeDeep` on the workbook roots and flushed
// on `afterTransaction` (which Yjs emits after every observer has run).

import type * as Y from 'yjs'

import { type CellKey, type ColId, cellKey, type RowId, type SheetId } from '../model/ids'
import { getWorkbook } from './doc'

export interface SheetChanges {
	/** Cells whose content changed */
	cells: Set<CellKey>
	/** Cells whose style pointer changed */
	styles: Set<CellKey>
	/** Axis changed: order, hidden lines, or a whole row of cells */
	axis: { rows: boolean; cols: boolean }
	/** row/col size or line style: layout only, no formula impact */
	sizes: boolean
	/** merges, hyperlinks, condFormats, validations, frozen */
	ranges: boolean
	/** name, color */
	meta: boolean
}

export interface ChangeSet {
	/** Sheets touched; a sheet added or deleted has every flag set (check `getSheet`) */
	sheets: Map<SheetId, SheetChanges>
	workbook: { order: boolean; names: boolean; styles: boolean }
}

const ROW_FIELDS = new Set(['rowOrder', 'hiddenRows'])
const COL_FIELDS = new Set(['colOrder', 'hiddenCols'])
const SIZE_FIELDS = new Set(['rowHeights', 'colWidths', 'rowStyles', 'colStyles'])

function markAll(s: SheetChanges): void {
	s.axis.rows = true
	s.axis.cols = true
	s.sizes = true
	s.ranges = true
	s.meta = true
}

/** A change to sheet field `field` (styles keys are handled by the caller) */
function markField(s: SheetChanges, field: string): void {
	if (field === 'name' || field === 'color') s.meta = true
	else if (ROW_FIELDS.has(field)) s.axis.rows = true
	else if (COL_FIELDS.has(field)) s.axis.cols = true
	else if (SIZE_FIELDS.has(field)) s.sizes = true
	else s.ranges = true
}

type Events = Y.YEvent<Y.AbstractType<unknown>>[]

export function observeWorkbook(
	yDoc: Y.Doc,
	cb: (cs: ChangeSet, origin: unknown, local: boolean) => void
): () => void {
	const wb = getWorkbook(yDoc)
	let cs: ChangeSet | null = null
	const cur = (): ChangeSet => {
		cs ??= { sheets: new Map(), workbook: { order: false, names: false, styles: false } }
		return cs
	}
	const sheet = (id: string): SheetChanges => {
		const sheets = cur().sheets
		let s = sheets.get(id as SheetId)
		if (!s) {
			s = {
				cells: new Set(),
				styles: new Set(),
				axis: { rows: false, cols: false },
				sizes: false,
				ranges: false,
				meta: false
			}
			sheets.set(id as SheetId, s)
		}
		return s
	}

	const onSheets = (events: Events) => {
		for (const ev of events) {
			const [sid, field, row] = ev.path as string[]
			const keys = Array.from(ev.changes.keys.keys())
			if (sid === undefined) {
				// whole sheets added / deleted
				for (const id of keys) markAll(sheet(id))
				continue
			}
			const s = sheet(sid)
			if (field === undefined) {
				// a field of the sheet map itself was (re)set: color, or a wholesale replacement
				for (const k of keys) {
					if (k === 'color' || k === 'name') s.meta = true
					else markAll(s)
				}
			} else if (field === 'cells') {
				if (row !== undefined) {
					for (const col of keys) s.cells.add(cellKey(row as RowId, col as ColId))
				} else {
					// a row map added / replaced / removed: only an empty new row is a no-op
					for (const k of keys) {
						const m = (ev.target as Y.Map<unknown>).get(k) as Y.Map<unknown> | undefined
						if (ev.changes.keys.get(k)?.action !== 'add' || (m && m.size > 0)) {
							s.axis.rows = true
						}
					}
				}
			} else if (field === 'styles') {
				for (const k of keys) s.styles.add(k as CellKey)
			} else {
				markField(s, field)
			}
		}
	}
	const onOrder = () => {
		cur().workbook.order = true
	}
	const onNames = () => {
		cur().workbook.names = true
	}
	const onStyles = () => {
		cur().workbook.styles = true
	}
	const flush = (txn: Y.Transaction) => {
		if (!cs) return
		const out = cs
		cs = null
		cb(out, txn.origin, txn.local)
	}

	wb.sheets.observeDeep(onSheets)
	wb.sheetOrder.observeDeep(onOrder)
	wb.names.observeDeep(onNames)
	wb.styleReg.observeDeep(onStyles)
	yDoc.on('afterTransaction', flush)
	return () => {
		wb.sheets.unobserveDeep(onSheets)
		wb.sheetOrder.unobserveDeep(onOrder)
		wb.names.unobserveDeep(onNames)
		wb.styleReg.unobserveDeep(onStyles)
		yDoc.off('afterTransaction', flush)
	}
}

// vim: ts=4
