// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// What the grid needs of one sheet: geometry, frozen counts and navigation, built from the session.

import { getSheet } from '../crdt/doc'
import { liveRank } from '../crdt/repair'
import type { SheetGeometry } from '../layout/cells'
import type { AxisLayout } from '../layout/geometry'
import { sheetGeometry } from '../layout/sheet-geometry'
import type { ColId, RowId, SheetId } from '../model/ids'
import type { RankRange } from '../model/range'
import type { SheetSession } from '../session/session'
import type { Nav, Selection } from './selection'
import { COL_TAIL, ROW_TAIL } from './viewport'

export interface SheetLayout {
	geom: SheetGeometry
	frozenRows: number
	frozenCols: number
	nav: Nav
}

export function buildLayout(
	session: SheetSession,
	sheetId: SheetId,
	measure: SheetGeometry['measure']
): SheetLayout | null {
	const axis = session.axis(sheetId)
	const sheet = getSheet(session.yDoc, sheetId)
	const geom = sheetGeometry(session, sheetId, measure)
	if (!axis || !sheet || !geom) return null
	const { rows, cols, merges } = geom
	// frozen *after* the stored row/col
	const fRow = sheet.frozen.get('rowId') as RowId | undefined
	const fCol = sheet.frozen.get('colId') as ColId | undefined
	const nav: Nav = {
		rows: rows.length + ROW_TAIL,
		cols: cols.length + COL_TAIL,
		rowHidden: (r) => rows.sizeOf(r) === 0,
		colHidden: (c) => cols.sizeOf(c) === 0,
		mergeAt: (r, c) => merges.mergeAt(r, c),
		isEmpty: (r, c) => {
			const row = axis.rows.idAt(r)
			const col = axis.cols.idAt(c)
			if (!row || !col) return true
			const v = session.value(sheetId, row, col)
			return v === null || v === ''
		}
	}
	return {
		geom,
		frozenRows: fRow ? liveRank(axis.rows, fRow) + 1 : 0,
		frozenCols: fCol ? liveRank(axis.cols, fCol) + 1 : 0,
		nav
	}
}

/** New scroll offset that brings `rank` into the scrolled band (frozen ranks need none) */
export function revealAxis(
	axis: AxisLayout,
	frozen: number,
	rank: number,
	scroll: number,
	size: number
): number {
	if (rank < frozen) return scroll
	const visible = size - axis.offsetOf(frozen)
	const top = axis.offsetOf(rank) - axis.offsetOf(frozen)
	const len = axis.sizeOf(rank)
	if (top < scroll) return top
	if (top + len > scroll + visible) return Math.max(0, top + len - visible)
	return scroll
}

/** A single-range selection of `g`, active cell at its top-left */
export function rangeSel(sheet: SheetId, g: RankRange): Selection {
	const at = { r: g.r0, c: g.c0 }
	return { sheet, active: at, ranges: [g], anchor: at }
}

// vim: ts=4
