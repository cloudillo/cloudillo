// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { QuillBinding } from 'y-quill'
import * as Y from 'yjs'

import type { YPrezilloDocument } from './stored-types'

/** Covers everything but `doc.m`, which holds only document-level markers. */
export function createCanvasUndo(yDoc: Y.Doc, doc: YPrezilloDocument): Y.UndoManager {
	return new Y.UndoManager(
		[
			doc.o,
			doc.c,
			doc.r,
			doc.v,
			doc.vo,
			doc.rt,
			doc.vn,
			doc.st,
			doc.pl,
			doc.ch,
			doc.tpl,
			doc.tpo,
			doc.sp,
			doc.se
		],
		{
			// QuillBinding transacts with itself as the origin; Yjs matches the class through
			// `origin.constructor`
			trackedOrigins: new Set<unknown>([yDoc.clientID, QuillBinding]),
			// `vn` is in scope so that undoing a slide deletion restores its notes, but typing notes
			// belongs to NotesEditor's own UndoManager
			captureTransaction: (tr) =>
				!(tr.origin instanceof QuillBinding) ||
				// Widened: the event types of Yjs's `AbstractType` do not accept a `Y.Map`
				(tr.changedParentTypes as Map<unknown, unknown>).has(doc.rt)
		}
	)
}

// vim: ts=4
