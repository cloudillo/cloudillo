// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Binds the document to `layout/`: geometry shared by the grid, the embeds and the SVG renderer.

import { getSheet, readLink, readMerges } from '../crdt/doc'
import { type ColId, cellKey, type RowId, type SheetId } from '../model/ids'
import type { SheetSession } from '../session/session'
import type { SheetGeometry } from './cells'
import { AxisLayout, DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT } from './geometry'
import { MergeIndex } from './merges'

/** The merges of a sheet by rank; null when the sheet is gone */
export function sheetMerges(session: SheetSession, sheetId: SheetId): MergeIndex | null {
	const axis = session.axis(sheetId)
	const sheet = getSheet(session.yDoc, sheetId)
	if (!axis || !sheet) return null
	return new MergeIndex(
		readMerges(sheet).map(([, m]) => m),
		axis.rows,
		axis.cols
	)
}

/** Sizes, merges and links of a sheet; null when the sheet is gone */
export function sheetGeometry(
	session: SheetSession,
	sheetId: SheetId,
	measure?: SheetGeometry['measure']
): SheetGeometry | null {
	const axis = session.axis(sheetId)
	const sheet = getSheet(session.yDoc, sheetId)
	const merges = sheetMerges(session, sheetId)
	if (!axis || !sheet || !merges) return null
	return {
		rows: new AxisLayout<RowId>(
			axis.rows,
			new Map(sheet.rowHeights.entries()) as Map<RowId, number>,
			new Set(sheet.hiddenRows.keys()) as Set<RowId>,
			DEFAULT_ROW_HEIGHT
		),
		cols: new AxisLayout<ColId>(
			axis.cols,
			new Map(sheet.colWidths.entries()) as Map<ColId, number>,
			new Set(sheet.hiddenCols.keys()) as Set<ColId>,
			DEFAULT_COL_WIDTH
		),
		merges,
		measure,
		link: (r, c) => readLink(sheet, cellKey(r, c))
	}
}

// vim: ts=4
