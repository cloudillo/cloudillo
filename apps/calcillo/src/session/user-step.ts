// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The wrapper every user write goes through: one undo step that restores its selection.

import { type CellRef, type Selection, selectionIds } from '../grid/selection'
import { COL_TAIL, ROW_TAIL } from '../grid/viewport'
import type { SheetId } from '../model/ids'
import type { SheetSession } from './session'

/**
 * One undo step + one transact around `fn` (called once, unlike `editRanges`); returns its result.
 * Undo goes back to `sheetId` and `sel` (null: keeps the selection when that sheet is shown).
 * Without write access it does nothing and returns undefined
 */
export function userStep<T>(
	session: SheetSession,
	sheetId: SheetId,
	sel: Selection | CellRef | null,
	fn: () => T
): T | undefined {
	const axes = session.axis(sheetId)
	const ids =
		sel && 'active' in sel && axes
			? selectionIds(sel, axes, { rows: ROW_TAIL, cols: COL_TAIL })
			: undefined
	return session.undo.edit({ sheetId, selection: sel, ids }, fn)
}
