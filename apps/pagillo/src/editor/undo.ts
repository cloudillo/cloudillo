// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Per-user undo/redo: a Y.UndoManager over every root in use (`tx f st ms s secs m`; `ln` is
 * reserved), tracking only the local origin (`yDoc.clientID`). Other origins stay out: remote
 * edits, the bid normaliser (`NORMALIZE_ORIGIN`), a template and the Markdown that fills it
 * (`TEMPLATE_ORIGIN`, which would blank a document others may already be editing), and the engine
 * and export stamps (`META_ORIGIN`), which record facts rather than edits.
 * Undoing a move after a peer moved the same section leaves its id in `secs` twice: read it with
 * `sectionIds`. The caret follows undo via the editor's remote mapping.
 */

import { useDocEditor } from '@cloudillo/react'
import * as React from 'react'
import * as Y from 'yjs'

import type { YPagilloDocument } from '../crdt/stored-types'

export interface Undo {
	undo(): void
	redo(): void
	canUndo: boolean
	canRedo: boolean
	/** Local undo stack depth. */
	depth(): number
	/** Close the open capture group (later edits start a new step) and return `depth()`. */
	mark(): number
	/** Undo local steps until the stack is `depth` deep (Edit layout Discard). */
	undoTo(depth: number): void
}

/** The undo manager of a publication; see the file header for its scope. */
export function createPublicationUndo(yDoc: Y.Doc, doc: YPagilloDocument): Y.UndoManager {
	return new Y.UndoManager([doc.tx, doc.f, doc.st, doc.ms, doc.s, doc.secs, doc.m], {
		trackedOrigins: new Set([yDoc.clientID])
	})
}

/** Pagillo publishes no gesture previews */
const NO_LIVE_FIELDS: readonly string[] = []

/** `undo`, `redo` and `undoTo` do nothing without `canEdit` */
export function useUndo(
	yDoc: Y.Doc,
	doc: YPagilloDocument,
	synced: boolean,
	canEdit: boolean
): Undo {
	const um = React.useMemo(() => createPublicationUndo(yDoc, doc), [yDoc, doc])
	const { editor, canUndo, canRedo } = useDocEditor({
		yDoc,
		synced,
		access: canEdit ? 'write' : 'read',
		awareness: null,
		undoManager: um,
		liveFields: NO_LIVE_FIELDS
	})

	// `depth()` is read during render, and the booleans above stay the same when it goes from 1 to 2
	const [, bump] = React.useReducer((n: number) => n + 1, 0)
	React.useEffect(() => {
		const events = ['stack-item-added', 'stack-item-popped', 'stack-cleared'] as const
		for (const ev of events) um.on(ev, bump)
		return () => {
			for (const ev of events) um.off(ev, bump)
		}
	}, [um])

	return {
		undo: () => {
			editor.undo()
		},
		redo: () => {
			editor.redo()
		},
		canUndo,
		canRedo,
		depth: () => um.undoStack.length,
		mark: () => {
			um.stopCapturing()
			return um.undoStack.length
		},
		undoTo: (depth) => {
			for (let n = um.undoStack.length; n > depth; ) {
				editor.undo()
				// Refused: write access is gone
				if (um.undoStack.length >= n) return
				n = um.undoStack.length
			}
		}
	}
}

// vim: ts=4
