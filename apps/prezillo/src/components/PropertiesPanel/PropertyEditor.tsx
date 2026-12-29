// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type Quill from 'quill'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useY } from 'react-yjs'
import type * as Y from 'yjs'

import type { ObjectId, PrezilloObject, TemplateId, ViewId, YPrezilloDocument } from '../../crdt'
import { getObject } from '../../crdt'
import type { CanvasModeProps, PropertyPreview } from './PrezilloPropertiesPanel'
import { PropertySectionList } from './PropertySectionList'
import { TemplateViewPropertiesPanel } from './TemplateViewPropertiesPanel'
import { ViewPropertiesPanel } from './ViewPropertiesPanel'

export interface PropertyEditorProps extends CanvasModeProps {
	doc: YPrezilloDocument
	/** The real document, also while `doc` is that of a step */
	baseDoc: YPrezilloDocument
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
	/** Shows a message to the user, e.g. how many objects an edit skipped */
	onNotice?: (message: string) => void
	/** Opens the file picker to swap the file of an image */
	onReplaceImage?: (id: ObjectId) => void
	onCropImage?: (id: ObjectId) => void
	/** null = *Slide* */
	activeStepId: string | null
	onSelectStep: (id: string | null) => void
	/** Plays the step once on the canvas */
	onPlayStep: (id: string) => void
}

export function PropertyEditor({
	doc,
	baseDoc,
	yDoc,
	selectedIds,
	activeViewId,
	synced,
	isViewFocused,
	selectedTemplateId,
	isTemplateFocused,
	onPreview,
	quillRef,
	editingTextId,
	onNotice,
	onEnterMode,
	canvasMode,
	stepActive,
	onReplaceImage,
	onCropImage,
	activeStepId,
	onSelectStep,
	onPlayStep
}: PropertyEditorProps) {
	const { t } = useTranslation()
	// Subscribe to object changes - useY returns a version number that changes on updates
	useY(doc.o)
	// A layer's lock covers its objects
	useY(doc.c)

	// No useMemo - we want to recalculate on every render triggered by useY
	const objects = [...selectedIds].flatMap((id): PrezilloObject[] => {
		const object = getObject(doc, id)
		return object ? [object] : []
	})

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
					doc={baseDoc}
					yDoc={yDoc}
					activeViewId={activeViewId}
					synced={synced}
					activeStepId={activeStepId}
					onPlayStep={onPlayStep}
				/>
			</div>
		)
	}

	// No selection and no view to show
	if (selectedIds.size === 0) {
		return <div className="c-empty-message">{t('No selection')}</div>
	}

	// Deleted by someone else
	if (objects.length === 0) {
		return <div className="c-empty-message">{t('Object not found')}</div>
	}

	return (
		<PropertySectionList
			doc={doc}
			yDoc={yDoc}
			objects={objects}
			onPreview={onPreview}
			quillRef={quillRef}
			editingTextId={editingTextId}
			onNotice={onNotice}
			onEnterMode={onEnterMode}
			canvasMode={canvasMode}
			onReplaceImage={onReplaceImage}
			stepActive={stepActive}
			onCropImage={onCropImage}
			baseDoc={baseDoc}
			activeViewId={activeViewId}
			activeStepId={activeStepId}
			onSelectStep={onSelectStep}
			onPlayStep={onPlayStep}
		/>
	)
}

// vim: ts=4
