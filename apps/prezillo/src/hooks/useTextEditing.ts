// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Hook for managing text editing state and operations.
 *
 * With rich text, Quill edits Y.Text directly via y-quill binding.
 * Saving just closes the editor; text content is already persisted in CRDT. Opening and closing
 * writes nothing: an inheriting box opens empty, with the template text as a hint.
 * Quill writes past `prezillo.edit`, so losing write access closes the editor too.
 */

import type Quill from 'quill'
import * as React from 'react'
import { QuillBinding } from 'y-quill'
import type * as Y from 'yjs'

import type { ObjectId } from '../crdt'
import { getOrCreateRichText, isLocked, resolveTextStyle, setTextBlank } from '../crdt'
import type { UsePrezilloDocumentResult } from './usePrezilloDocument'
import { useResolvedRichText } from './useResolvedRichText'

export interface UseTextEditingOptions {
	prezillo: UsePrezilloDocumentResult
}

export interface UseTextEditingResult {
	// State
	editingTextId: ObjectId | null
	setEditingTextId: React.Dispatch<React.SetStateAction<ObjectId | null>>
	/** The edited object's own text; another one when a peer's entry replaces it */
	editingText: Y.Text | undefined
	/** The template text the edited object still shows, for the empty editor; else '' */
	editingHint: string
	/** Ref to access the Quill instance for formatting from properties panel */
	quillRef: React.MutableRefObject<Quill | null>

	// Computed
	selectedTextObject: { id: string; obj: unknown } | null
	selectedTextStyle: ReturnType<typeof resolveTextStyle> | null

	// Handlers
	/** Open the editor on a text object; not on a locked one */
	startTextEdit: (id: ObjectId) => void
	handleTextEditSave: () => void
	/** Undo keys inside the editor */
	undoWhileEditing: (step: 'undo' | 'redo') => void
}

export function useTextEditing({ prezillo }: UseTextEditingOptions): UseTextEditingResult {
	// Text editing state - which object is being text-edited
	const [editingTextId, setEditingTextId] = React.useState<ObjectId | null>(null)
	// Ref to access Quill instance for inline formatting from properties panel
	const quillRef = React.useRef<Quill | null>(null)
	const { yDoc, doc, edit, docEditor } = prezillo

	// Not `useResolvedRichText`: while the box inherits it gives the template's text, and the editor
	// would write there
	const subscribeTexts = React.useCallback(
		(onChange: () => void) => {
			doc.rt.observe(onChange)
			return () => doc.rt.unobserve(onChange)
		},
		[doc]
	)
	const editingText = React.useSyncExternalStore(subscribeTexts, () =>
		editingTextId ? doc.rt.get(editingTextId) : undefined
	)

	const shownText = useResolvedRichText(doc, editingTextId)
	const editingHint = shownText && shownText !== editingText ? shownText.toString() : ''

	// Deleting the last letter in the editor blanks an instance on purpose. Only what Quill wrote
	// counts: undoing the first letters goes back to the template text
	React.useEffect(() => {
		if (!editingTextId || !editingText) return
		const onText = (_evt: Y.YTextEvent, tr: Y.Transaction) => {
			if (!(tr.origin instanceof QuillBinding) || editingText.length > 0) return
			if (!doc.o.get(editingTextId)?.proto) return
			// Not in `edit`: the mark must join the undo step of the deletion
			setTextBlank(yDoc, doc, editingTextId)
		}
		editingText.observe(onText)
		return () => editingText.unobserve(onText)
	}, [yDoc, doc, editingTextId, editingText])

	// Check if selection is a text object
	const selectedTextObject = React.useMemo(() => {
		if (prezillo.selectedIds.size !== 1) return null
		const id = Array.from(prezillo.selectedIds)[0]
		const obj = prezillo.doc.o.get(id)
		if (obj?.t !== 'T') return null
		return { id, obj }
	}, [prezillo.selectedIds, prezillo.doc.o])

	// Get current text style for selected text object
	const selectedTextStyle = React.useMemo(() => {
		if (!selectedTextObject) return null
		const freshObj = prezillo.doc.o.get(selectedTextObject.id)
		if (!freshObj) return null
		return resolveTextStyle(prezillo.doc, freshObj)
	}, [selectedTextObject, prezillo.doc.o, prezillo.doc])

	const startTextEdit = React.useCallback(
		(id: ObjectId) => {
			if (isLocked(doc, id)) return
			if (edit(() => getOrCreateRichText(yDoc, doc, id))) setEditingTextId(id)
		},
		[yDoc, doc, edit]
	)

	const canWrite = prezillo.cloudillo.access === 'write'
	React.useEffect(() => {
		if (!canWrite) setEditingTextId(null)
	}, [canWrite])

	// Quill has already written the text to the Y.Text
	const handleTextEditSave = React.useCallback(() => setEditingTextId(null), [])

	// Not `prezillo.undo`: it can change the selection, and the text toolbar with it
	const undoWhileEditing = React.useCallback(
		(step: 'undo' | 'redo') => {
			docEditor[step]()
			// Stepped back past the creation of its text
			if (editingTextId && !doc.rt.has(editingTextId)) setEditingTextId(null)
		},
		[docEditor, doc, editingTextId]
	)

	return {
		editingTextId,
		setEditingTextId,
		editingText,
		editingHint,
		quillRef,
		selectedTextObject,
		selectedTextStyle,
		startTextEdit,
		handleTextEditSave,
		undoWhileEditing
	}
}

// vim: ts=4
