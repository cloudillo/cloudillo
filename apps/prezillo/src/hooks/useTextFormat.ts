// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Bold, italic, underline and list commands: on the selection while the text is being edited, on
 * the whole object otherwise.
 */

import type { EditFn } from '@cloudillo/crdt'
import type Quill from 'quill'
import * as React from 'react'
import type * as Y from 'yjs'

import type { ObjectId, ResolvedTextStyle, TextStyleField, YPrezilloDocument } from '../crdt'
import {
	isInstance,
	isLocked,
	isTextStyleFieldOverridden,
	resolveTextStyle,
	unlockTextStyleField,
	updateObjectTextStyle
} from '../crdt'

export type InlineTextFormat = 'bold' | 'italic' | 'underline'
export type TextListKind = 'bullet' | 'ordered'

export interface UseTextFormatOptions {
	/** The guarded `edit`; passed in so that the hook also works above the `EditProvider` */
	edit: EditFn
	yDoc: Y.Doc
	doc: YPrezilloDocument
	/** Locked objects and objects without text are skipped */
	objectIds: Iterable<ObjectId>
	quillRef?: React.RefObject<Quill | null>
	/** The text object open in the editor. The commands use Quill if it is one of `objectIds` */
	editingTextId?: ObjectId | null
}

export interface UseTextFormatResult {
	/** What is on: at the cursor while editing, else on every object. Read at render */
	active: Record<InlineTextFormat | 'strike', boolean> & { list?: TextListKind }
	/** Whether the commands go to the open text editor */
	isEditing: boolean
	toggle: (format: InlineTextFormat) => void
	/** Only while editing */
	toggleStrike: () => void
	/** Only while editing */
	toggleList: (kind: TextListKind) => void
}

/** The stored field and values of a whole-object format */
const FORMATS = {
	bold: {
		field: 'fw',
		on: { fw: 'bold' },
		off: { fw: null },
		// Without the key an instance would get the template's value back
		offInstance: { fw: 'normal' },
		isOn: ({ fontWeight }) =>
			typeof fontWeight === 'number' ? fontWeight >= 600 : fontWeight === 'bold'
	},
	italic: {
		field: 'fi',
		on: { fi: true },
		off: { fi: null },
		offInstance: { fi: false },
		isOn: (style) => style.fontItalic
	},
	underline: {
		field: 'td',
		on: { td: 'u' },
		off: { td: null },
		offInstance: { td: null },
		isOn: (style) => style.textDecoration === 'underline'
	}
} satisfies Record<
	InlineTextFormat,
	{
		field: TextStyleField
		on: TextStyleUpdates
		off: TextStyleUpdates
		offInstance: TextStyleUpdates
		isOn: (style: ResolvedTextStyle) => boolean
	}
>

type TextStyleUpdates = Parameters<typeof updateObjectTextStyle>[3]

/** Re-render the caller on changes of `doc.o`, or `active` goes stale */
export function useTextFormat({
	edit,
	yDoc,
	doc,
	objectIds,
	quillRef,
	editingTextId
}: UseTextFormatOptions): UseTextFormatResult {
	const ids = [...objectIds].filter((id) => {
		const type = doc.o.get(id)?.t
		return type === 'T' || type === 'V'
	})
	const isEditing = !!editingTextId && ids.includes(editingTextId)

	// The format at the cursor
	const [selectionFormat, setSelectionFormat] = React.useState<Record<string, unknown>>({})
	React.useEffect(() => {
		const quill = quillRef?.current
		if (!quill || !isEditing) {
			setSelectionFormat({})
			return
		}
		const onChange = () => setSelectionFormat(quill.getFormat() || {})
		quill.on('selection-change', onChange)
		quill.on('text-change', onChange)
		onChange()
		return () => {
			quill.off('selection-change', onChange)
			quill.off('text-change', onChange)
		}
	}, [quillRef, isEditing, editingTextId])

	function isOnEverywhere(format: InlineTextFormat, objectIds: ObjectId[]) {
		return (
			objectIds.length > 0 &&
			objectIds.every((id) => {
				const stored = doc.o.get(id)
				return !!stored && FORMATS[format].isOn(resolveTextStyle(doc, stored))
			})
		)
	}

	function formatSelection(name: string, next: (current: unknown) => unknown) {
		const quill = quillRef?.current
		if (!quill || !editingTextId || isLocked(doc, editingTextId)) return
		quill.format(name, next(quill.getFormat()[name]))
	}

	function toggle(format: InlineTextFormat) {
		if (isEditing) {
			formatSelection(format, (current) => !current)
			return
		}
		const targets = ids.filter((id) => !isLocked(doc, id))
		if (targets.length === 0) return
		const { field, on, off, offInstance } = FORMATS[format]
		const turnOff = isOnEverywhere(format, targets)
		edit(() => {
			for (const id of targets) {
				if (!isTextStyleFieldOverridden(doc, id, field)) {
					unlockTextStyleField(yDoc, doc, id, field)
				}
				const updates = !turnOff ? on : isInstance(doc, id) ? offInstance : off
				updateObjectTextStyle(yDoc, doc, id, updates)
			}
		})
	}

	return {
		active: isEditing
			? {
					bold: !!selectionFormat.bold,
					italic: !!selectionFormat.italic,
					underline: !!selectionFormat.underline,
					strike: !!selectionFormat.strike,
					list: selectionFormat.list as TextListKind | undefined
				}
			: {
					bold: isOnEverywhere('bold', ids),
					italic: isOnEverywhere('italic', ids),
					underline: isOnEverywhere('underline', ids),
					strike: false
				},
		isEditing,
		toggle,
		toggleStrike: () => {
			if (isEditing) formatSelection('strike', (current) => !current)
		},
		toggleList: (kind) => {
			if (isEditing) formatSelection('list', (current) => (current === kind ? false : kind))
		}
	}
}

// vim: ts=4
