// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The open cell edit of the workbook, shared by the in-cell editor and the formula bar.

import * as React from 'react'

import { readCodecCtx } from '../crdt/doc'
import { cellText } from '../embed/edit'
import type { CommitMove } from '../grid/Editor'
import type { GridHandle } from '../grid/Grid'
import { canPoint, pointRef } from '../grid/ref-pointing'
import type { Selection } from '../grid/selection'
import { type EditBuffer, useEditBuffer } from '../grid/useEditBuffer'
import { sheetMerges } from '../layout/sheet-geometry'
import { movedRank } from '../model/axis'
import type { ColId, RowId, SheetId } from '../model/ids'
import type { RankRange } from '../model/range'
import type { CommitResult, SheetSession } from '../session/session'
import { userStep } from '../session/user-step'

/** `span`: what pointing last inserted; the next click replaces it while the caret is at its end */
export interface EditState extends EditBuffer {
	r: number
	c: number
	/** The cell's ids, so a peer's insert/delete can't move the commit; none in the virtual tail */
	row?: RowId
	col?: ColId
	/** Which input has the buffer */
	src: 'cell' | 'bar'
}

/** The cell of an open edit after rows or columns changed */
function moveCell(e: EditState, next: EditState): EditState {
	// a virtual-tail rank has no id: it moves as the selection does (`movedRank`)
	const before = e.ctx.axes.get(e.ctx.sheetId)
	const after = next.ctx.axes.get(e.ctx.sheetId)
	if (!before || !after) return next
	const r = movedRank(before.rows, after.rows, e.r)
	const c = movedRank(before.cols, after.cols, e.c)
	// a deleted cell keeps its place until `commit` drops the edit
	return r >= 0 && c >= 0 ? { ...next, r, c } : next
}

export interface CellEditOptions {
	session: SheetSession
	sheetId: SheetId
	readOnly: boolean
	/** The live selection */
	selRef: React.RefObject<Selection | undefined>
	gridRef: React.RefObject<GridHandle | null>
}

export function useCellEdit({ session, sheetId, readOnly, selRef, gridRef }: CellEditOptions) {
	const buffer = useEditBuffer<EditState>(session, moveCell)
	const { edit, editRef, setEdit, change, follow } = buffer
	// an open edit does not follow a sheet switch
	React.useEffect(() => setEdit(null), [sheetId])
	// nothing may write once the document turns read-only
	React.useEffect(() => {
		if (readOnly) setEdit(null)
	}, [readOnly])

	const start = (at: { r: number; c: number }, seed?: string, src: EditState['src'] = 'cell') => {
		// a peer or an undo may have merged the cells under the selection: edit the one that shows
		const merged = sheetMerges(session, sheetId)?.mergeAt(at.r, at.c)
		const pos = merged ? { r: merged.r0, c: merged.c0 } : at
		const orig = cellText(session, sheetId, pos.r, pos.c)
		const text = seed ?? orig
		const axis = session.axis(sheetId)
		const row = axis?.rows.idAt(pos.r)
		const col = axis?.cols.idAt(pos.c)
		const ctx = readCodecCtx(session.yDoc, sheetId)
		setEdit({ r: pos.r, c: pos.c, row, col, text, orig, caret: text.length, ctx, src })
	}
	const write = (e: EditState): CommitResult | null => {
		if (readOnly) return {}
		// ranks for the commit: a virtual-tail cell has no ids until this commit extends the axis
		let { r, c } = e
		if (e.row && e.col) {
			const axis = session.axis(sheetId)
			r = axis?.rows.rankOf(e.row) ?? -1
			c = axis?.cols.rankOf(e.col) ?? -1
			if (r < 0 || c < 0) return null // a peer deleted the cell
		}
		const res = userStep(session, sheetId, selRef.current ?? null, () =>
			session.commitInput(sheetId, r, c, e.text, { validate: true })
		)
		return res ?? {}
	}
	/** false when the input was rejected (the edit stays open with the message) */
	const commit = (move: CommitMove): boolean =>
		buffer.commit(write, () => {
			gridRef.current?.focus()
			gridRef.current?.commitMove(move)
		})
	const cancel = () => {
		setEdit(null)
		gridRef.current?.focus()
	}
	const barFocus = () => {
		const e = editRef.current
		if (e) {
			if (e.src !== 'bar') setEdit({ ...e, src: 'bar', focusAt: undefined })
		} else if (selRef.current) start(selRef.current.active, undefined, 'bar')
	}
	const cellFocus = () => {
		const e = editRef.current
		if (e && e.src !== 'cell') setEdit({ ...e, src: 'cell', focusAt: undefined })
	}
	const atSpan = (e: EditState) => !!e.span && e.caret === e.span.end
	const point = (range: RankRange) => {
		const e = buffer.current()
		if (!e) return
		const at = e.span && atSpan(e) ? e.span : { start: e.caret, end: e.caret }
		const { text, span } = pointRef(e.text, at, range)
		setEdit({
			...e,
			text,
			span,
			caret: span.end,
			error: undefined,
			focusAt: { caret: span.end }
		})
	}

	const pointing = !!edit && (atSpan(edit) || canPoint(edit.text, edit.caret))

	return {
		edit,
		editRef,
		change,
		follow,
		start,
		commit,
		cancel,
		barFocus,
		cellFocus,
		point,
		pointing
	}
}

// vim: ts=4
