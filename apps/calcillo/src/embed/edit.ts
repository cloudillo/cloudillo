// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Editing cell values inside an embed: which cells of the shown range can be selected, and the
// only writes an embed makes. No React or DOM.

import { numFmtAt, readCodecCtx } from '../crdt/doc'
import { formulaFromInput } from '../engine/codec'
import { parseInput } from '../format/input'
import type { CellPos, CellRef } from '../grid/selection'
import type { SheetGeometry } from '../layout/cells'
import type { SheetId } from '../model/ids'
import {
	type IdRange,
	iterateRange,
	type RankRange,
	rangeContains,
	rankRangeToId
} from '../model/range'
import type { CommitResult, SheetSession } from '../session/session'
import { userStep } from '../session/user-step'
import { PAST_END } from '../session/validate'
import { rankOf } from './view'

/** Whether an embed may write: `access` is the schema gate's, 'read' until synced and in range */
export function embedEditable(o: {
	access: string | undefined
	viewMode: boolean
	/** An in-memory copy of an old document is shown */
	legacy: boolean
}): boolean {
	return o.access === 'write' && o.viewMode && !o.legacy
}

/** The cell to select at (r, c): itself or its merge's top-left; null when that is not in `range` */
export function cellAt(
	geom: SheetGeometry,
	range: RankRange,
	r: number,
	c: number
): CellPos | null {
	if (!rangeContains(range, r, c)) return null
	const m = geom.merges.mergeAt(r, c)
	const at = m ? { r: m.r0, c: m.c0 } : { r, c }
	return rangeContains(range, at.r, at.c) ? at : null
}

const selectable = (geom: SheetGeometry, r: number, c: number) =>
	geom.rows.sizeOf(r) > 0 && geom.cols.sizeOf(c) > 0 && !geom.merges.isCovered(r, c)

export function firstCell(geom: SheetGeometry, range: RankRange): CellPos | null {
	for (const [r, c] of iterateRange(range)) if (selectable(geom, r, c)) return { r, c }
	return null
}

/** The next visible cell in a direction, past merged-over ones; `from` at the edge of `range` */
export function stepCell(
	geom: SheetGeometry,
	range: RankRange,
	from: CellPos,
	dr: number,
	dc: number
): CellPos {
	if (!dr && !dc) return from
	const m = geom.merges.mergeAt(from.r, from.c)
	let r = (dr > 0 && m ? m.r1 : from.r) + dr
	let c = (dc > 0 && m ? m.c1 : from.c) + dc
	for (; rangeContains(range, r, c); r += dr, c += dc) {
		if (selectable(geom, r, c)) return { r, c }
	}
	return from
}

export function refAt(session: SheetSession, sheet: SheetId, pos: CellPos): CellRef | null {
	const ax = session.axis(sheet)
	const row = ax?.rows.idAt(pos.r)
	const col = ax?.cols.idAt(pos.c)
	return row && col ? { sheet, row, col } : null
}

/** Where `cell` is now; null when it is gone or outside `range` (of sheet `sheet`) */
export function locate(
	session: SheetSession,
	geom: SheetGeometry,
	sheet: SheetId,
	range: RankRange,
	cell: CellRef
): CellPos | null {
	const ax = session.axis(sheet)
	if (!ax || cell.sheet !== sheet) return null
	return cellAt(geom, range, ax.rows.rankOf(cell.row), ax.cols.rankOf(cell.col))
}

/**
 * The default view is the used range, so clearing its last cell would shrink it under the user.
 * `now` grown to still cover `prev`.
 */
export function keepExtent(session: SheetSession, now: IdRange, prev: IdRange): IdRange {
	const ax = session.axis(now.sheet)
	const a = rankOf(session, now)
	const b = prev.sheet === now.sheet ? rankOf(session, prev) : null
	if (!ax || !a || !b) return now
	const union = {
		r0: Math.min(a.r0, b.r0),
		c0: Math.min(a.c0, b.c0),
		r1: Math.max(a.r1, b.r1),
		c1: Math.max(a.c1, b.c1)
	}
	return rankRangeToId(now.sheet, union, ax.rows, ax.cols) ?? now
}

/** Text an edit of the cell starts from; '' for a virtual-tail cell (no ids) */
export function cellText(session: SheetSession, sheet: SheetId, r: number, c: number): string {
	const cell = refAt(session, sheet, { r, c })
	return cell ? session.formulaText(sheet, cell.row, cell.col) : ''
}

/** Whether committing `text` would append rows or columns (a formula that refers past the end) */
function growsSheet(session: SheetSession, cell: CellRef, text: string): boolean {
	const sheetId = cell.sheet
	const numFmt = numFmtAt(session.yDoc, sheetId, cell.row, cell.col)
	const p = parseInput(text, session.locale(), numFmt)
	if (!('formula' in p)) return false
	const r = formulaFromInput(p.formula, readCodecCtx(session.yDoc, sheetId))
	return 'extend' in r && r.extend.size > 0
}

/** Commit typed text ('' clears) as one undo step; writes nothing unless editable and in range */
export function commitCell(
	session: SheetSession,
	scope: { editable: boolean; range: IdRange },
	cell: CellRef,
	text: string
): CommitResult {
	const { sheet } = scope.range
	const ax = session.axis(sheet)
	const range = rankOf(session, scope.range)
	if (!scope.editable || !ax || !range || cell.sheet !== sheet) return {}
	if (!rangeContains(range, ax.rows.rankOf(cell.row), ax.cols.rankOf(cell.col))) return {}
	if (text !== '' && growsSheet(session, cell, text)) return { error: PAST_END }
	const res = userStep(session, sheet, cell, () =>
		session.commitInput(sheet, cell.row, cell.col, text, { validate: true, noSpares: true })
	)
	return res ?? {}
}

/** Undo or redo one step; returns the cell it edited */
export function undoEdit(
	session: SheetSession,
	editable: boolean,
	dir: 'undo' | 'redo'
): CellRef | null {
	if (!editable) return null
	return (session.undo[dir]()?.selection as CellRef | undefined) ?? null
}

// vim: ts=4
