// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The text of an open cell edit, for the grid and the embed. What the edit writes to, where the
// focus and the selection go afterwards, and reference pointing stay with the owner.

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { readCodecCtx } from '../crdt/doc'
import type { CommitResult, SheetSession } from '../session/session'
import { useNotice } from '../ui/useNotice'
import { type EditText, syncEdit } from './ref-pointing'

export interface EditBuffer extends EditText {
	/** Why the last commit was rejected */
	error?: string
	/** See `EditorProps` */
	focusAt?: { caret: number }
}

/** `moved`: what else of the edit follows when rows or columns changed (`after` has the new text) */
export function useEditBuffer<E extends EditBuffer>(
	session: SheetSession,
	moved: (before: E, after: E) => E = (_, after) => after
) {
	const { t } = useTranslation()
	const showNotice = useNotice()
	const [edit, setEditState] = React.useState<E | null>(null)
	const editRef = React.useRef<E | null>(null)
	// the ref changes at once: a commit and the click or nav change behind it share one event
	const setEdit = (next: E | null) => {
		editRef.current = next
		setEditState(next)
	}
	/** The open edit, its references following rows and columns that changed since */
	const current = (): E | null => {
		const e = editRef.current
		if (!e) return null
		const next = syncEdit(e, readCodecCtx(session.yDoc, e.ctx.sheetId))
		return next === e ? e : moved(e, next)
	}
	/** For the owner's session subscription */
	const follow = () => {
		const e = editRef.current
		const next = current()
		if (!e || !next || next === e) return
		setEdit(next.text === e.text ? next : { ...next, focusAt: { caret: next.caret } })
	}
	/** Text or caret changed by the user */
	const change = (text: string, caret: number) => {
		const e = editRef.current
		if (!e) return
		const same = e.text === text
		if (same && e.caret === caret) return
		setEdit({
			...e,
			text,
			caret,
			span: same ? e.span : undefined,
			error: same ? e.error : undefined,
			focusAt: undefined
		})
	}
	/**
	 * `write`s a changed text and closes the edit, then `done`. False when the input was rejected
	 * (the edit stays open with the message). `write` gives null when the cell is gone: the edit
	 * closes without `done`
	 */
	const commit = (write: (e: E) => CommitResult | null, done: () => void): boolean => {
		// the subscription is scheduled: this commit can come before it
		const e = current()
		if (!e) return true
		if (e.text !== e.orig) {
			const res = write(e)
			if (!res) {
				setEdit(null)
				return true
			}
			if (res.error) {
				const error = res.verbatim ? res.error : t(res.error)
				setEdit({ ...e, error, focusAt: { caret: e.caret } })
				return false
			}
			showNotice(res.notice)
		}
		setEdit(null)
		done()
		return true
	}
	return { edit, editRef, setEdit, current, follow, change, commit }
}

// vim: ts=4
