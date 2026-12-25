// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	createEditor,
	createLivePresence,
	type EditFn,
	type Editor,
	type LivePresence
} from '@cloudillo/crdt'
import * as React from 'react'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'

export interface UseDocEditorOptions {
	yDoc: Y.Doc
	synced: boolean
	access: string | undefined
	awareness: Awareness | null
	/** The app's own manager, memoized. This hook destroys it. */
	undoManager: Y.UndoManager
	/** Awareness fields holding gesture previews, removed on unmount. A module-level constant. */
	liveFields: readonly string[]
}

export interface DocEditorResult<Sel> {
	/** The guarded write path; undo and redo go through it too */
	editor: Editor<Sel>
	/** Throttled publishing of our own previews; null while there is no provider */
	live: LivePresence | null
	canUndo: boolean
	canRedo: boolean
}

/** What every canvas app wires around its UndoManager: guarded edits, undo state, live previews */
export function useDocEditor<Sel>({
	yDoc,
	synced,
	access,
	awareness,
	undoManager,
	liveFields
}: UseDocEditorOptions): DocEditorResult<Sel> {
	// Read live, because drags, dialogs and pickers commit from closures older than the current render
	const accessRef = React.useRef(access)
	accessRef.current = access
	const editor = React.useMemo(
		() =>
			createEditor<Sel>({
				yDoc,
				undo: undoManager,
				canEdit: () => accessRef.current === 'write'
			}),
		[yDoc, undoManager]
	)

	/*
	 * Runs on unmount and on any yDoc/doc change, when the app's memo builds a replacement.
	 * Without destroy() the manager keeps observing the live document, and its whole undo/redo stack
	 * stays reachable for as long as the document lives.
	 */
	React.useEffect(
		() => () => {
			editor.destroy()
			undoManager.destroy()
		},
		[editor, undoManager]
	)

	/*
	 * openYDoc can assign a reused clientID late, and local edits land on the undo stack only while
	 * that id is tracked. The previous id is removed again: a peer may later write under it.
	 */
	React.useEffect(() => {
		if (!synced) return
		const clientID = yDoc.clientID
		if (undoManager.trackedOrigins.has(clientID)) return
		undoManager.trackedOrigins.add(clientID)
		return () => {
			undoManager.trackedOrigins.delete(clientID)
		}
	}, [synced, yDoc, undoManager])

	const [canUndo, setCanUndo] = React.useState(false)
	const [canRedo, setCanRedo] = React.useState(false)
	React.useEffect(() => {
		const updateState = () => {
			setCanUndo(undoManager.undoStack.length > 0)
			setCanRedo(undoManager.redoStack.length > 0)
		}

		undoManager.on('stack-item-added', updateState)
		undoManager.on('stack-item-popped', updateState)
		undoManager.on('stack-cleared', updateState)

		return () => {
			undoManager.off('stack-item-added', updateState)
			undoManager.off('stack-item-popped', updateState)
			undoManager.off('stack-cleared', updateState)
		}
	}, [undoManager])

	const live = React.useMemo(() => awareness && createLivePresence(awareness), [awareness])
	// Whatever gesture is in flight ends with the component, so its preview has to go too
	React.useEffect(() => {
		if (!live) return
		return () => {
			live.clear(...liveFields)
			live.dispose()
		}
	}, [live, liveFields])

	return { editor, live, canUndo, canRedo }
}

export interface UseSelectionEditOptions<Id extends string> {
	editor: Pick<Editor<Id[]>, 'edit' | 'undo' | 'redo'>
	selectedIds: ReadonlySet<Id>
	exists: (id: Id) => boolean
}

export interface SelectionEdit<Id extends string> {
	/** A user action: one undo step that remembers the selection of the moment */
	edit: EditFn
	/** Undo one step; returns the ids to select: the step's, else the current ones, that still exist */
	undo: () => Id[]
	redo: () => Id[]
	/** Merge key of an arrow key press: the repeats of a held key share its undo step */
	nudgeKey: (repeat: boolean) => symbol
}

/** An editor bound to the selection. The result is stable, so async code may hold it. */
export function useSelectionEdit<Id extends string>(
	options: UseSelectionEditOptions<Id>
): SelectionEdit<Id> {
	const latest = React.useRef(options)
	latest.current = options

	const [result] = React.useState((): SelectionEdit<Id> => {
		const toSelect = (stored: Id[] | null) => {
			const { selectedIds, exists } = latest.current
			return (stored ?? Array.from(selectedIds)).filter((id) => exists(id))
		}
		let nudge = Symbol('nudge')
		return {
			edit: (fn, mergeKey) => {
				const { editor, selectedIds } = latest.current
				return editor.edit(Array.from(selectedIds), fn, mergeKey)
			},
			undo: () => toSelect(latest.current.editor.undo()),
			redo: () => toSelect(latest.current.editor.redo()),
			nudgeKey: (repeat) => {
				if (!repeat) nudge = Symbol('nudge')
				return nudge
			}
		}
	})
	return result
}

// vim: ts=4
