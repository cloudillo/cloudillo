// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { MAX_COLS, MAX_ROWS, type RankMap } from './axis'
import { type ColId, END_COL, END_ROW, type RowId, type SheetId, START_COL, START_ROW } from './ids'

/** Inclusive rank rectangle (0-based) */
export interface RankRange {
	r0: number
	c0: number
	r1: number
	c1: number
}

/** Inclusive rectangle anchored to ids, so inserts inside it grow it */
export interface IdRange {
	sheet: SheetId
	r0: RowId
	c0: ColId
	r1: RowId
	c1: ColId
}

export function normalizeRange(r: RankRange): RankRange {
	return {
		r0: Math.min(r.r0, r.r1),
		c0: Math.min(r.c0, r.c1),
		r1: Math.max(r.r0, r.r1),
		c1: Math.max(r.c0, r.c1)
	}
}

/** `r` must be normalized */
export function rangeContains(r: RankRange, row: number, col: number): boolean {
	return row >= r.r0 && row <= r.r1 && col >= r.c0 && col <= r.c1
}

/** Both must be normalized; null when disjoint */
export function intersectRanges(a: RankRange, b: RankRange): RankRange | null {
	const r0 = Math.max(a.r0, b.r0)
	const c0 = Math.max(a.c0, b.c0)
	const r1 = Math.min(a.r1, b.r1)
	const c1 = Math.min(a.c1, b.c1)
	return r0 <= r1 && c0 <= c1 ? { r0, c0, r1, c1 } : null
}

/** What is left of `a` without `b`, as 0–4 disjoint rectangles; both must be normalized */
export function subtractRange(a: RankRange, b: RankRange): RankRange[] {
	const x = intersectRanges(a, b)
	if (!x) return [a]
	const out: RankRange[] = []
	if (a.r0 < x.r0) out.push({ ...a, r1: x.r0 - 1 })
	if (a.c0 < x.c0) out.push({ r0: x.r0, c0: a.c0, r1: x.r1, c1: x.c0 - 1 })
	if (a.c1 > x.c1) out.push({ r0: x.r0, c0: x.c1 + 1, r1: x.r1, c1: a.c1 })
	if (a.r1 > x.r1) out.push({ ...a, r0: x.r1 + 1 })
	return out
}

/** Row-major cells of a normalized range */
export function* iterateRange(r: RankRange): Generator<[row: number, col: number]> {
	for (let row = r.r0; row <= r.r1; row++) {
		for (let col = r.c0; col <= r.c1; col++) yield [row, col]
	}
}

/**
 * Normalized rank range, or null when an id is no longer on its axis. Not clamped: `END_ROW` and
 * `END_COL` give the last possible rank, far past the axis.
 */
export function idRangeToRank(
	range: IdRange,
	rows: RankMap<RowId>,
	cols: RankMap<ColId>
): RankRange | null {
	const r0 = rows.rankOf(range.r0)
	const r1 = rows.rankOf(range.r1)
	const c0 = cols.rankOf(range.c0)
	const c1 = cols.rankOf(range.c1)
	if (r0 < 0 || r1 < 0 || c0 < 0 || c1 < 0) return null
	return normalizeRange({ r0, c0, r1, c1 })
}

/** `idRangeToRank` on a sheet's axes; null too when the sheet is gone */
export function rankIn(
	ax: { rows: RankMap<RowId>; cols: RankMap<ColId> } | undefined,
	r: IdRange
): RankRange | null {
	return ax ? idRangeToRank(r, ax.rows, ax.cols) : null
}

/**
 * Id range of a rank range, or null when it reaches the virtual tail (materialize first). One that
 * ends at the last possible row or column gets the end id there, and with it the start id when it
 * starts at the first one.
 */
export function rankRangeToId(
	sheet: SheetId,
	range: RankRange,
	rows: RankMap<RowId>,
	cols: RankMap<ColId>
): IdRange | null {
	const n = normalizeRange(range)
	const r0 = rows.idAt(n.r0)
	const r1 = n.r1 === MAX_ROWS - 1 ? END_ROW : rows.idAt(n.r1)
	const c0 = cols.idAt(n.c0)
	const c1 = n.c1 === MAX_COLS - 1 ? END_COL : cols.idAt(n.c1)
	if (!r0 || !r1 || !c0 || !c1) return null
	return {
		sheet,
		r0: n.r0 === 0 && r1 === END_ROW ? START_ROW : r0,
		c0: n.c0 === 0 && c1 === END_COL ? START_COL : c0,
		r1,
		c1
	}
}

// vim: ts=4
