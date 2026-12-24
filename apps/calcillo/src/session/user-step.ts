// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The wrapper every user write goes through: one undo step that restores its selection.

import { USER_ORIGIN } from '../crdt/origins'
import type { CellRef, Selection } from '../grid/selection'
import type { SheetId } from '../model/ids'
import type { SheetSession } from './session'

/**
 * One undo step + one transact around `fn` (called once, unlike `editRanges`); returns its result.
 * Undo goes back to `sheetId` and `sel` (null: keeps the selection when that sheet is shown)
 */
export function userStep<T>(
	session: SheetSession,
	sheetId: SheetId,
	sel: Selection | CellRef | null,
	fn: () => T
): T {
	session.undo.stopCapturing()
	session.undo.setMeta({ sheetId, selection: sel })
	return session.yDoc.transact(fn, USER_ORIGIN)
}
