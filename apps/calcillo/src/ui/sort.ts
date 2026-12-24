// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Sort a range by 1–3 column keys: numbers < text < booleans < errors, blanks always
// last, locale-aware text compare. The comparator lives here so `crdt/` stays engine-free;
// `sortRange` gets the permutation and a `rewrite` that re-anchors moved formulas.

import { extendAxis, sortRange } from '../crdt/mutations'
import { type Scalar, topLeft } from '../engine/value'
import type { Selection } from '../grid/selection'
import { tailCtx } from '../io/clipboard'
import { sheetMerges } from '../layout/sheet-geometry'
import type { SheetId } from '../model/ids'
import { intersectRanges, normalizeRange, type RankRange } from '../model/range'
import { N_ } from '../n'
import type { CommitResult, SheetSession } from '../session/session'
import { userStep } from '../session/user-step'

export interface SortKey {
	/** Column rank (absolute, inside the range) */
	col: number
	desc?: boolean
}

const BLANK = 4
function kind(v: Scalar): number {
	if (v === null || v === '') return BLANK
	if (typeof v === 'number') return 0
	if (typeof v === 'string') return 1
	if (typeof v === 'boolean') return 2
	return 3
}

/** Comparator for one key; blanks sort last in both directions */
export function compareValues(collator: Intl.Collator, a: Scalar, b: Scalar, desc = false): number {
	const ka = kind(a)
	const kb = kind(b)
	if (ka === BLANK || kb === BLANK) return ka - kb
	let d = ka - kb
	if (!d) {
		if (ka === 0 || ka === 2) d = Number(a) - Number(b)
		else if (ka === 1) d = collator.compare(a as string, b as string)
	}
	return desc ? -d : d
}

/**
 * Sort the rows of `range` (clipped to the materialized axis; the first row stays put when
 * `header`) by `keys` — one undo step. No-op with fewer than two data rows. Merged cells among the
 * data rows refuse it, as in Excel: moved values would end up under a merge. So does a sheet still
 * calculating: its values would give a wrong order. Returns the notice then.
 */
export function sortRows(
	session: SheetSession,
	sheetId: SheetId,
	sel: Selection,
	range: RankRange,
	keys: readonly SortKey[],
	header = false
): CommitResult['notice'] {
	const axis = session.axis(sheetId)
	if (!axis || !keys.length) return undefined
	const g = normalizeRange(range)
	const data = {
		r0: g.r0 + (header ? 1 : 0),
		r1: Math.min(g.r1, axis.rows.length - 1),
		c0: g.c0,
		c1: Math.min(g.c1, axis.cols.length - 1)
	}
	if (data.r1 - data.r0 < 1 || data.c1 < data.c0) return undefined
	if (sheetMerges(session, sheetId)?.ranges.some((m) => intersectRanges(m, data))) {
		return {
			style: 'warning',
			message: N_('Cannot sort: the range has merged cells. Unmerge them first.')
		}
	}
	if (session.calculating()) {
		return {
			style: 'warning',
			message: N_('Cannot sort: the sheet is still calculating. Try again when it is done.')
		}
	}
	const keyCols = keys.map((k) => axis.cols.idAt(k.col))
	const collator = new Intl.Collator(session.locale(), { numeric: true, sensitivity: 'base' })
	const vals: Scalar[][] = []
	for (let r = data.r0; r <= data.r1; r++) {
		const row = axis.rows.idAt(r)
		vals.push(
			keyCols.map((col) => (row && col ? topLeft(session.value(sheetId, row, col)) : null))
		)
	}
	const perm = vals.map((_, i) => i)
	perm.sort((a, b) => {
		for (let k = 0; k < keys.length; k++) {
			const d = compareValues(collator, vals[a][k], vals[b][k], keys[k].desc)
			if (d) return d
		}
		return a - b
	})
	if (perm.every((p, i) => p === i)) return undefined
	const tc = tailCtx(session.yDoc, sheetId)
	userStep(session, sheetId, sel, () => {
		sortRange(session.yDoc, sheetId, data, perm, (f, dRow) => tc.shift(f, dRow, 0))
		// refs shifted into the virtual tail need their ids on the axis (same transaction)
		const tail = tc.commit()
		if (tail.rows?.length || tail.cols?.length) extendAxis(session.yDoc, sheetId, tail)
	})
	return undefined
}

// vim: ts=4
