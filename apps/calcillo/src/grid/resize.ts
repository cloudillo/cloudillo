// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Header resize: edge-drag math, the ranks a resize applies to, auto-fit from measured text,
// and the writes (one undo step each). Ranks in the virtual tail get ids appended first.

import { getSheet } from '../crdt/doc'
import { extendAxis, setColWidth, setRowHeight } from '../crdt/mutations'
import { CELL_PAD, estimateWidth, fontPx, type SheetGeometry } from '../layout/cells'
import { DEFAULT_ROW_HEIGHT } from '../layout/geometry'
import { type ColId, generateColIds, generateRowIds, type RowId, type SheetId } from '../model/ids'
import type { SheetSession } from '../session/session'
import { userStep } from '../session/user-step'
import type { Selection } from './selection'
import { COL_TAIL, ROW_TAIL } from './viewport'

export type Axis = 'row' | 'col'

/** Smallest size a drag leaves, px (hiding is a separate action) */
export const MIN_SIZE = 5

export const dragSize = (start: number, delta: number) =>
	Math.max(MIN_SIZE, Math.round(start + delta))

/**
 * Ids at `ranks`; ranks past the materialized axis get fresh ids appended (`extendAxis`) —
 * call inside the write's transact so the extension is part of the same undo step.
 */
export function axisIds(
	session: SheetSession,
	sheetId: SheetId,
	axis: Axis,
	ranks: readonly number[]
): (RowId | ColId)[] {
	const a = session.axis(sheetId)
	if (!a || !ranks.length) return []
	const map = axis === 'row' ? a.rows : a.cols
	const len = map.length
	const need = ranks.reduce((a, b) => Math.max(a, b)) - len + 1
	const tail: (RowId | ColId)[] =
		need > 0 ? (axis === 'row' ? generateRowIds(need) : generateColIds(need)) : []
	if (tail.length) {
		extendAxis(
			session.yDoc,
			sheetId,
			axis === 'row' ? { rows: tail as RowId[] } : { cols: tail as ColId[] }
		)
	}
	return ranks.map((r) => (r < len ? map.idAt(r) : tail[r - len])).filter((id) => !!id) as (
		| RowId
		| ColId
	)[]
}

/**
 * `ranks` without those in the virtual tail when they run to its very end: a selection of whole
 * lines means the ones there are, not a thousand new ones
 */
export function dropTail(
	session: SheetSession,
	sheetId: SheetId,
	axis: Axis,
	ranks: readonly number[]
): readonly number[] {
	const a = session.axis(sheetId)
	const len = (axis === 'row' ? a?.rows.length : a?.cols.length) ?? 0
	const last = len + (axis === 'row' ? ROW_TAIL : COL_TAIL) - 1
	return ranks.length > 1 && ranks.includes(last) ? ranks.filter((r) => r < len) : ranks
}

/** `size: null` resets to the default */
export function applySize(
	session: SheetSession,
	sheetId: SheetId,
	sel: Selection,
	axis: Axis,
	ranks: readonly number[],
	size: number | null
) {
	userStep(session, sheetId, sel, () => {
		const ids = axisIds(session, sheetId, axis, dropTail(session, sheetId, axis, ranks))
		if (axis === 'row') setRowHeight(session.yDoc, sheetId, ids as RowId[], size)
		else setColWidth(session.yDoc, sheetId, ids as ColId[], size)
	})
}

/**
 * Ranks a resize of `rank` applies to: every rank of the selection's full-line ranges along
 * `axis` when `rank` is one of them (Excel), else just `rank`.
 */
export function resizeRanks(
	sel: Selection,
	axis: Axis,
	rank: number,
	nav: { rows: number; cols: number }
): number[] {
	const full = sel.ranges.filter((g) =>
		axis === 'col' ? g.r0 === 0 && g.r1 === nav.rows - 1 : g.c0 === 0 && g.c1 === nav.cols - 1
	)
	const lo = (g: (typeof full)[number]) => (axis === 'col' ? g.c0 : g.r0)
	const hi = (g: (typeof full)[number]) => (axis === 'col' ? g.c1 : g.r1)
	if (!full.some((g) => rank >= lo(g) && rank <= hi(g))) return [rank]
	const out = new Set<number>()
	for (const g of full) for (let i = lo(g); i <= hi(g); i++) out.add(i)
	return [...out]
}

/**
 * Size that fits the content of `rank`, or null (default) when it holds nothing larger.
 * Columns: widest measured display text; rows: tallest font. Wrapped text and
 * multi-line content are not measured for row height.
 */
export function autoFit(
	session: SheetSession,
	sheetId: SheetId,
	geom: SheetGeometry,
	axis: Axis,
	rank: number
): number | null {
	const a = session.axis(sheetId)
	const sheet = getSheet(session.yDoc, sheetId)
	if (!a || !sheet) return null
	const measure = geom.measure ?? estimateWidth
	let best = 0
	if (axis === 'col') {
		const col = a.cols.idAt(rank)
		if (!col) return null
		for (const [rowId, row] of sheet.cells.entries()) {
			if (!row.has(col)) continue
			const r = a.rows.rankOf(rowId as RowId)
			const m = r >= 0 ? geom.merges.mergeAt(r, rank) : undefined
			if (m && m.c0 !== m.c1) continue
			const d = session.display(sheetId, rowId as RowId, col)
			if (d.text)
				best = Math.max(best, Math.ceil(measure(d.text, d.style) + 2 * CELL_PAD + 1))
		}
		return best ? Math.max(MIN_SIZE, best) : null
	}
	const row = a.rows.idAt(rank)
	const cells = row && sheet.cells.get(row)
	if (!row || !cells) return null
	for (const col of cells.keys()) {
		const d = session.display(sheetId, row, col as ColId)
		if (d.text) best = Math.max(best, Math.ceil(fontPx(d.style) * 1.3 + 2 * CELL_PAD))
	}
	return best > DEFAULT_ROW_HEIGHT ? best : null
}

/** Auto-fit each of `ranks` (sizes differ per rank) in one undo step */
export function autoFitRanks(
	session: SheetSession,
	sheetId: SheetId,
	sel: Selection,
	geom: SheetGeometry,
	axis: Axis,
	ranks: readonly number[]
) {
	const at = dropTail(session, sheetId, axis, ranks)
	const sizes = at.map((r) => autoFit(session, sheetId, geom, axis, r))
	userStep(session, sheetId, sel, () => {
		const ids = axisIds(session, sheetId, axis, at)
		ids.forEach((id, i) => {
			const size = sizes[i] ?? null
			if (axis === 'row') setRowHeight(session.yDoc, sheetId, [id as RowId], size)
			else setColWidth(session.yDoc, sheetId, [id as ColId], size)
		})
	})
}

// vim: ts=4
