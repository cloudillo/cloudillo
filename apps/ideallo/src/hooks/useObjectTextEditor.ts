// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The single text-editing slot, for every kind of object that can carry text.
 *
 * There is only ever ONE editor on screen, and exactly one rule for closing it, so there is one
 * piece of state and one close path here. useStickyHandler and useTextHandler hold only the
 * CREATION halves - they build very different objects - and hand the result to `startEditing`.
 *
 * Closing always COMMITS: every keystroke went straight into the CRDT and is already on every
 * collaborator's screen, so there is nothing to write back and nothing to discard. Ctrl+Z is the
 * way out. The single exception is an object that would be invisible without text, which
 * `shouldRemoveOnEditEnd` decides.
 */

import type { EditFn } from '@cloudillo/crdt'
import * as React from 'react'
import type * as Y from 'yjs'

import type { IdealloObject, ObjectId, YIdealloDocument } from '../crdt/index.js'
import {
	deleteObjectsWithBindingCleanup,
	ensureObjectYText,
	getObject,
	getObjectYText
} from '../crdt/index.js'
import { shouldRemoveOnEditEnd } from '../tools/lifecycle.js'
import type { CaretPoint, ObjectEditState } from '../tools/types.js'
import { objectTextBox } from '../utils/object-text.js'

export interface UseObjectTextEditorOptions {
	yDoc: Y.Doc
	doc: YIdealloDocument
	edit: EditFn
	/** Turning true closes an open editor */
	isReadOnly: boolean
	/** Undo and redo one step of the document. Stable, as the results below depend on them. */
	undo: () => unknown
	redo: () => unknown
	/** An empty text object is removed on close; the selection must let go of it. */
	onObjectDeleted?: (id: ObjectId) => void
	onEditStart?: (id: ObjectId) => void
	onEditEnd?: () => void
}

export interface ObjectTextEditor {
	editing: ObjectEditState | null
	startEditing: (object: IdealloObject, caretPoint?: CaretPoint) => void
	endEditing: () => void
	isEditing: (objectId: ObjectId) => boolean
	/** Undo from inside the editor, which closes when its text is gone with the step. Stable. */
	undoWhileEditing: () => void
	redoWhileEditing: () => void
}

export function useObjectTextEditor(options: UseObjectTextEditorOptions): ObjectTextEditor {
	const { yDoc, doc, edit, isReadOnly, undo, redo, onObjectDeleted, onEditStart, onEditEnd } =
		options

	const [editing, setEditing] = React.useState<ObjectEditState | null>(null)

	// Assigned during render, so the close path never reads a value one render behind. NOT
	// useLatestRef: startEditing writes this eagerly (see there), and an insertion-effect write
	// would land after the close that must already see the editor opening.
	const editingRef = React.useRef<ObjectEditState | null>(null)
	editingRef.current = editing

	/**
	 * Close the editor, and drop the object if nothing was typed into one that needs text.
	 *
	 * Read-and-clear: the click that ends an edit and the blur it causes both land here, and the
	 * second call must not try to delete an object the first one already removed.
	 */
	const endEditing = React.useCallback(() => {
		const current = editingRef.current
		editingRef.current = null
		setEditing(null)
		if (!current) return
		onEditEnd?.()

		// Gone already - a collaborator deleted it, or an earlier close cleaned it up
		const object = getObject(doc, current.id)
		if (!object) return

		const text = getObjectYText(doc, current.id)?.toString() ?? ''
		if (!shouldRemoveOnEditEnd(object.type, text)) return

		// Refused when the editor closes because write access was lost: the object then stays
		const deleted = edit(() => {
			deleteObjectsWithBindingCleanup(yDoc, doc, [current.id])
			return true
		})
		if (deleted) onObjectDeleted?.(current.id)
	}, [yDoc, doc, edit, onObjectDeleted, onEditEnd])

	// Quill writes straight to the Y.Text, past `edit`, so an open editor has to close when write
	// access is lost. This close writes nothing.
	React.useEffect(() => {
		if (isReadOnly) endEditing()
	}, [isReadOnly, endEditing])

	/**
	 * Open the editor on an object, from a double-click, from Enter, or from a tool that just
	 * created it.
	 *
	 * The Y.Text is created HERE rather than in addObject: a board full of empty Y.Texts is pure
	 * overhead, and a shape is born without text.
	 */
	const startEditing = React.useCallback(
		(object: IdealloObject, caretPoint?: CaretPoint) => {
			// Gone already - a collaborator deleted it between the gesture and this call - or the
			// board cannot be written
			if (!edit(() => ensureObjectYText(yDoc, doc, object.id))) return
			const next: ObjectEditState = { id: object.id, ...objectTextBox(object), caretPoint }
			// Eagerly, not just via the render assignment: a close arriving before the next render
			// must see the editor that is opening, not the one that just closed
			editingRef.current = next
			setEditing(next)
			onEditStart?.(object.id)
		},
		[yDoc, doc, edit, onEditStart]
	)

	const isEditing = React.useCallback((objectId: ObjectId) => editing?.id === objectId, [editing])

	// Stepped back past the creation of its text: the editor would go on writing to a dead Y.Text
	const closeIfTextGone = React.useCallback(() => {
		const current = editingRef.current
		if (current && !getObjectYText(doc, current.id)) endEditing()
	}, [doc, endEditing])

	const undoWhileEditing = React.useCallback(() => {
		undo()
		closeIfTextGone()
	}, [undo, closeIfTextGone])

	const redoWhileEditing = React.useCallback(() => {
		redo()
		closeIfTextGone()
	}, [redo, closeIfTextGone])

	return React.useMemo(
		() => ({
			editing,
			startEditing,
			endEditing,
			isEditing,
			undoWhileEditing,
			redoWhileEditing
		}),
		[editing, startEditing, endEditing, isEditing, undoWhileEditing, redoWhileEditing]
	)
}

// vim: ts=4
