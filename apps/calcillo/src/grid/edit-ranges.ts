// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Writes over every range of a selection, as one undo step: whole lines, the virtual tail and merges.

import { applyStyle, merge } from '../crdt/mutations'
import type { SheetId } from '../model/ids'
import type { RankRange } from '../model/range'
import type { StylePatch } from '../model/style'
import type { SheetSession } from '../session/session'
import { userStep } from '../session/user-step'
import { axisIds } from './resize'
import type { Selection } from './selection'
import { COL_TAIL, ROW_TAIL } from './viewport'

/**
 * A header selection ends at the end of the virtual tail (`rows` × `cols` navigable lines): make
 * that end infinite, so `applyStyle` sets the line's style. Select all counts as whole columns
 */
export function wholeLines(g: RankRange, rows: number, cols: number): RankRange {
	if (g.r0 === 0 && g.r1 >= rows - 1) return { ...g, r1: Number.POSITIVE_INFINITY }
	if (g.c0 === 0 && g.c1 >= cols - 1) return { ...g, c1: Number.POSITIVE_INFINITY }
	return g
}

/**
 * The ends (one axis) of ranges that need real lines. A longer range ending on the `last` virtual
 * line means "to the end" (as `dropTail`), not a thousand new lines
 */
const lineEnds = (spans: [from: number, to: number][], last: number) =>
	spans.filter(([a, b]) => Number.isFinite(b) && (b !== last || a === b)).map(([, b]) => b)

/**
 * One undo step over every selected range. `extend`: virtual-tail lines in the selection become
 * real ones first, for writes that skip or refuse what is past the axis
 */
export function editRanges(
	session: SheetSession,
	sheetId: SheetId,
	sel: Selection,
	fn: (range: RankRange) => void,
	extend = false
) {
	// nested mutation transacts join this one: one update, one undo item
	userStep(session, sheetId, sel, () => {
		const axis = session.axis(sheetId)
		if (!axis) return sel.ranges.forEach(fn)
		const rows = axis.rows.length + ROW_TAIL
		const cols = axis.cols.length + COL_TAIL
		const ranges = sel.ranges.map((g) => wholeLines(g, rows, cols))
		if (extend) {
			// once per axis: a second call could read a stale axis and append again
			const rowEnds = ranges.map((g): [number, number] => [g.r0, g.r1])
			const colEnds = ranges.map((g): [number, number] => [g.c0, g.c1])
			axisIds(session, sheetId, 'row', lineEnds(rowEnds, rows - 1))
			axisIds(session, sheetId, 'col', lineEnds(colEnds, cols - 1))
		}
		for (const g of ranges) fn(g)
	})
}

/** Merge every selected range. One cell is no merge, so it needs no real lines either */
export function mergeSelection(session: SheetSession, sheetId: SheetId, sel: Selection) {
	editRanges(
		session,
		sheetId,
		sel,
		(g) => merge(session.yDoc, sheetId, g),
		sel.ranges.some((g) => g.r0 !== g.r1 || g.c0 !== g.c1)
	)
}

export function patchSelection(
	session: SheetSession,
	sheetId: SheetId,
	sel: Selection,
	patch: StylePatch
) {
	editRanges(session, sheetId, sel, (g) => applyStyle(session.yDoc, sheetId, g, patch), true)
}

// vim: ts=4
