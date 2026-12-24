// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// A rank range together with its sheet, and its conversions between grid selection, open ends and ids.

import { MAX_COLS, MAX_ROWS } from '../model/axis'
import type { SheetId } from '../model/ids'
import { type IdRange, normalizeRange, type RankRange, rankRangeToId } from '../model/range'
import type { SheetSession } from '../session/session'
import { COL_TAIL, ROW_TAIL } from './viewport'

/** A rank range on a sheet */
export interface SheetRange {
	sheetId: SheetId
	range: RankRange
}

/**
 * A grid selection as the range it means: an end at the end of the virtual tail (whole columns or
 * rows, or from a cell to the very end) is the last possible row or column, which `toIdRange` gives
 * the end id; one elsewhere in the tail is the last existing line. A selection that starts past the
 * end stays as it is, and has no ids.
 */
export function openEnds(session: SheetSession, r: SheetRange): SheetRange {
	const ax = session.axis(r.sheetId)
	const { r0, c0, r1, c1 } = normalizeRange(r.range)
	if (!ax || r0 >= ax.rows.length || c0 >= ax.cols.length) return r
	const end = (rank: number, length: number, tail: number, max: number) =>
		rank >= length + tail - 1 ? max - 1 : Math.min(rank, length - 1)
	return {
		sheetId: r.sheetId,
		range: {
			r0,
			c0,
			r1: end(r1, ax.rows.length, ROW_TAIL, MAX_ROWS),
			c1: end(c1, ax.cols.length, COL_TAIL, MAX_COLS)
		}
	}
}

/** The inverse of `openEnds`, to select in the grid: the last possible line is out of its reach */
export function gridEnds(session: SheetSession, r: SheetRange): SheetRange {
	const ax = session.axis(r.sheetId)
	if (!ax) return r
	const { r1, c1 } = r.range
	return {
		sheetId: r.sheetId,
		range: {
			...r.range,
			r1: r1 === MAX_ROWS - 1 ? ax.rows.length + ROW_TAIL - 1 : r1,
			c1: c1 === MAX_COLS - 1 ? ax.cols.length + COL_TAIL - 1 : c1
		}
	}
}

/** Null when the range reaches past the materialized axes, other than to the last possible line */
export function toIdRange(session: SheetSession, r: SheetRange): IdRange | null {
	const ax = session.axis(r.sheetId)
	return ax ? rankRangeToId(r.sheetId, r.range, ax.rows, ax.cols) : null
}

// vim: ts=4
