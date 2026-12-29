// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { PropertyPanel, Tab, Tabs } from '@cloudillo/react'
import type Quill from 'quill'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type { ContainerId, ObjectId, TemplateId } from '../../crdt'
import type { UsePrezilloDocumentResult } from '../../hooks/usePrezilloDocument'
import { TemplatePanel } from '../'
import type { BarMode } from '../PropertyBar/bar-slots'
import { LayerBrowser } from './LayerBrowser'
import { PropertyEditor } from './PropertyEditor'

export interface PropertyPreview {
	objectId: ObjectId
	lineHeight?: number
}

/** The canvas mode `app.tsx` is in: it edits one aspect of the selected object */
export interface CanvasMode {
	kind: BarMode
	id: ObjectId
	/** The step it was started at: another one ends it, as `captured` is only right for this one */
	stepId: string | null
	/** Every write of the mode passes it to `edit`, which makes them one undo step */
	mergeKey: symbol
	/** What Cancel restores: the stored keys as they were, undefined for an absent one */
	captured: [key: string, value: unknown][]
}

/** Passed down to every control that has an entry to a canvas mode */
export interface CanvasModeProps {
	/** Missing while the selection can't enter a mode: hide the entry. `init` is the first write. */
	onEnterMode?: (kind: BarMode, id: ObjectId, init?: () => void) => void
	canvasMode?: CanvasMode | null
	/** A step is selected: crop and pivot belong to the whole slide, so their controls are blocked */
	stepActive?: boolean
}

export interface PrezilloPropertiesPanelProps extends CanvasModeProps {
	prezillo: UsePrezilloDocumentResult
	/** Callback for live preview during scrubbing */
	onPreview?: (preview: PropertyPreview | null) => void
	/** Currently selected container (layer) ID */
	selectedContainerId?: ContainerId | null
	/** Callback when a container is selected */
	onSelectContainer?: (id: ContainerId | null) => void
	/** Quill instance ref for inline formatting */
	quillRef?: React.MutableRefObject<Quill | null>
	/** ID of the text object currently being edited */
	editingTextId?: ObjectId | null
	/** Template list selection (explicit navigation); defaults to `prezillo.selectTemplate` */
	onSelectTemplate?: (id: TemplateId | null) => void
	/** Shows a message to the user, e.g. how many objects an edit skipped */
	onNotice?: (message: string) => void
	/** Opens the file picker to swap the file of an image */
	onReplaceImage?: (id: ObjectId) => void
	onCropImage?: (id: ObjectId) => void
	/** Ends an open canvas mode too, unlike `prezillo.setActiveStepId`; null = *Slide* */
	onSelectStep: (id: string | null) => void
	/** Plays the step once on the canvas */
	onPlayStep: (id: string) => void
}

export function PrezilloPropertiesPanel({
	prezillo,
	onPreview,
	selectedContainerId,
	onSelectContainer,
	quillRef,
	editingTextId,
	onSelectTemplate = prezillo.selectTemplate,
	onNotice,
	onEnterMode,
	canvasMode,
	stepActive,
	onReplaceImage,
	onCropImage,
	onSelectStep,
	onPlayStep
}: PrezilloPropertiesPanelProps) {
	const { t } = useTranslation()
	const {
		doc,
		baseDoc,
		yDoc,
		selectedIds,
		selectObject: onSelectObject,
		activeViewId,
		activeStepId,
		isViewFocused,
		isTemplateFocused,
		selectedTemplateId
	} = prezillo
	const [activeTab, setActiveTab] = React.useState<'properties' | 'layers' | 'templates'>(
		'properties'
	)

	// The stops of the gradient are edited there
	const gradientModeKey = canvasMode?.kind === 'gradient' ? canvasMode.mergeKey : undefined
	React.useEffect(() => {
		if (gradientModeKey) setActiveTab('properties')
	}, [gradientModeKey])

	return (
		<PropertyPanel width={280} data-properties-panel="true">
			<div className="c-panel-tabs">
				<Tabs value={activeTab} onTabChange={setActiveTab as (v: string) => void}>
					<Tab value="properties">{t('Properties')}</Tab>
					<Tab value="layers">{t('Layers')}</Tab>
					<Tab value="templates">{t('Templates')}</Tab>
				</Tabs>
			</div>

			<div className="c-panel-tab-content">
				{activeTab === 'properties' && (
					<PropertyEditor
						doc={doc}
						baseDoc={baseDoc}
						yDoc={yDoc}
						selectedIds={selectedIds}
						activeViewId={activeViewId ?? undefined}
						synced={prezillo.cloudillo.synced}
						isViewFocused={isViewFocused}
						selectedTemplateId={selectedTemplateId}
						isTemplateFocused={isTemplateFocused}
						onPreview={onPreview}
						quillRef={quillRef}
						editingTextId={editingTextId}
						onNotice={onNotice}
						onEnterMode={onEnterMode}
						canvasMode={canvasMode}
						onReplaceImage={onReplaceImage}
						stepActive={stepActive}
						onCropImage={onCropImage}
						activeStepId={activeStepId}
						onSelectStep={onSelectStep}
						onPlayStep={onPlayStep}
					/>
				)}
				{activeTab === 'layers' && (
					<LayerBrowser
						doc={doc}
						yDoc={yDoc}
						selectedIds={selectedIds}
						onSelectObject={onSelectObject}
						activeViewId={activeViewId}
						selectedContainerId={selectedContainerId}
						onSelectContainer={onSelectContainer}
					/>
				)}
				{activeTab === 'templates' && (
					<TemplatePanel
						doc={baseDoc}
						yDoc={yDoc}
						selectedTemplateId={selectedTemplateId ?? null}
						onSelectTemplate={onSelectTemplate}
						onEditTemplate={onSelectTemplate}
					/>
				)}
			</div>
		</PropertyPanel>
	)
}

// vim: ts=4
