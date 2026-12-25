// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type Quill from 'quill'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useY } from 'react-yjs'
import type * as Y from 'yjs'

import type {
	ObjectId,
	PrezilloObject,
	TableGridObject,
	TemplateId,
	ViewId,
	YPrezilloDocument
} from '../../crdt'
import { getObject, isLocked } from '../../crdt'
import { LockedFields } from './LockedFields'
import type { PropertyPreview } from './PrezilloPropertiesPanel'
import { QRCodeSection } from './QRCodeSection'
import { ShapeSection } from './ShapeSection'
import { StyleSection } from './StyleSection'
import { TableGridSection } from './TableGridSection'
import { TemplateViewPropertiesPanel } from './TemplateViewPropertiesPanel'
import { TextStyleSection } from './TextStyleSection'
import { TransformSection } from './TransformSection'
import { ViewPropertiesPanel } from './ViewPropertiesPanel'

export interface PropertyEditorProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	selectedIds: Set<ObjectId>
	activeViewId?: ViewId
	/** Document synced */
	synced: boolean
	/** True when view background was explicitly clicked */
	isViewFocused?: boolean
	/** Currently selected template ID */
	selectedTemplateId?: TemplateId | null
	/** True when template background was explicitly clicked */
	isTemplateFocused?: boolean
	onPreview?: (preview: PropertyPreview | null) => void
	/** Quill instance ref for inline formatting */
	quillRef?: React.MutableRefObject<Quill | null>
	/** ID of the text object currently being edited */
	editingTextId?: ObjectId | null
}

export function PropertyEditor({
	doc,
	yDoc,
	selectedIds,
	activeViewId,
	synced,
	isViewFocused,
	selectedTemplateId,
	isTemplateFocused,
	onPreview,
	quillRef,
	editingTextId
}: PropertyEditorProps) {
	const { t } = useTranslation()
	// Subscribe to object changes - useY returns a version number that changes on updates
	useY(doc.o)
	// A layer's lock covers its objects
	useY(doc.c)

	// Get selected object if single selection
	// No useMemo - we want to recalculate on every render triggered by useY
	let selectedObject: PrezilloObject | null = null
	if (selectedIds.size === 1) {
		const id = Array.from(selectedIds)[0]
		selectedObject = getObject(doc, id) ?? null
	}

	// Show view properties when view background was explicitly clicked
	const showViewProperties = isViewFocused && activeViewId

	// Calculate page number for display
	const viewIndex = React.useMemo(() => {
		if (!activeViewId) return 0
		const viewOrder = doc.vo?.toArray() ?? []
		const idx = viewOrder.indexOf(activeViewId)
		return idx >= 0 ? idx + 1 : 0
	}, [doc.vo, activeViewId])

	// Show template properties when template background was explicitly clicked
	if (isTemplateFocused && selectedTemplateId) {
		return <TemplateViewPropertiesPanel doc={doc} yDoc={yDoc} templateId={selectedTemplateId} />
	}

	if (showViewProperties && activeViewId) {
		return (
			<div className="c-vbox">
				<div className="c-property-editor-header">Page {viewIndex}</div>
				<ViewPropertiesPanel
					doc={doc}
					yDoc={yDoc}
					activeViewId={activeViewId}
					synced={synced}
				/>
			</div>
		)
	}

	// No selection and no view to show
	if (selectedIds.size === 0) {
		return <div className="c-empty-message">{t('No selection')}</div>
	}

	// Multiple selection
	if (selectedIds.size > 1) {
		return <div className="c-empty-message">{selectedIds.size} objects selected</div>
	}

	// Single selection but object not found
	if (!selectedObject) {
		return <div className="c-empty-message">{t('Object not found')}</div>
	}

	// Check if object is a text type (includes statevar which displays text)
	const isTextObject = selectedObject.type === 'text' || selectedObject.type === 'statevar'

	// Check if object is a rect (has corner radius)
	const isRectObject = selectedObject.type === 'rect'

	// Check if object is a QR code
	const isQrCodeObject = selectedObject.type === 'qrcode'

	// Check if object is a table grid
	const isTableGridObject = selectedObject.type === 'tablegrid'

	return (
		<LockedFields locked={isLocked(doc, selectedObject.id)}>
			<TransformSection doc={doc} yDoc={yDoc} object={selectedObject} onPreview={onPreview} />

			{!isQrCodeObject && <StyleSection doc={doc} yDoc={yDoc} object={selectedObject} />}

			{isTextObject && (
				<TextStyleSection
					doc={doc}
					yDoc={yDoc}
					object={selectedObject}
					onPreview={onPreview}
					quillRef={quillRef}
					isEditing={editingTextId === selectedObject.id}
				/>
			)}

			{isRectObject && <ShapeSection doc={doc} yDoc={yDoc} object={selectedObject} />}

			{isQrCodeObject && <QRCodeSection doc={doc} yDoc={yDoc} object={selectedObject} />}

			{isTableGridObject && (
				<TableGridSection
					doc={doc}
					yDoc={yDoc}
					object={selectedObject as TableGridObject}
				/>
			)}
		</LockedFields>
	)
}

// vim: ts=4
