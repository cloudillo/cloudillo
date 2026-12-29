// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { BottomSheet, type BottomSheetSnapPoint } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useY } from 'react-yjs'

import { getObject, lockedContainerOf, toggleContainerLock, toggleObjectLock } from '../../crdt'
import type { UsePrezilloDocumentResult } from '../../hooks/usePrezilloDocument'
import { ObjectHeader } from './ObjectHeader'
import { PropertySectionList, type PropertySectionListProps } from './PropertySectionList'
import { CameraSection, ViewPropertiesPanel } from './ViewPropertiesPanel'

export interface MobilePropertyPanelProps
	extends Pick<
		PropertySectionListProps,
		| 'onPreview'
		| 'quillRef'
		| 'editingTextId'
		| 'onNotice'
		| 'onEnterMode'
		| 'canvasMode'
		| 'stepActive'
		| 'onReplaceImage'
		| 'onCropImage'
		| 'onSelectStep'
		| 'onPlayStep'
	> {
	prezillo: UsePrezilloDocumentResult
	snapPoint: BottomSheetSnapPoint
	/** The camera of the selected step instead of the selection */
	showCamera: boolean
	onSnapChange: (snapPoint: BottomSheetSnapPoint) => void
}

/** Drag handle and one header row (px) */
const PEEK_HEIGHT = 80
const HALF_HEIGHT = 0.45

/** CSS height of the sheet where it leaves room for the step strip above it */
export const SHEET_HEIGHTS: Partial<Record<BottomSheetSnapPoint, string>> = {
	peek: `${PEEK_HEIGHT}px`,
	half: `${HALF_HEIGHT * 100}vh`
}

/** Bottom sheet: the header of the selection at peek, all its sections when expanded */
export function MobilePropertyPanel({
	prezillo,
	snapPoint,
	showCamera,
	onSnapChange,
	...sectionProps
}: MobilePropertyPanelProps) {
	const { t } = useTranslation()
	const { doc, baseDoc, yDoc, edit, selectedIds, activeViewId, activeStepId, isViewFocused } =
		prezillo
	// Subscribe to object changes
	useY(doc.o)
	// A layer's lock covers its objects
	useY(doc.c)

	const objects = [...selectedIds].flatMap((id) => getObject(doc, id) ?? [])
	const showViewProperties = !showCamera && isViewFocused && activeViewId

	// The sheet has no Layers tab, so it unlocks layers too, once no object has its own lock
	const ownLocked = objects.filter((object) => object.locked)
	const unlock = {
		label: ownLocked.length > 0 ? t('Unlock') : t('Unlock layer'),
		onUnlock: () =>
			edit(() => {
				if (ownLocked.length > 0) {
					for (const { id } of ownLocked) toggleObjectLock(yDoc, doc, id)
					return
				}
				const layers = new Set(
					objects.map(({ id }) => lockedContainerOf(doc, doc.o.get(id)?.p))
				)
				for (const layer of layers) if (layer) toggleContainerLock(yDoc, doc, layer)
			})
	}

	function renderContent(): React.ReactNode {
		if (snapPoint === 'closed') return null
		if (showCamera && activeStepId) {
			return (
				<CameraSection
					doc={baseDoc}
					yDoc={yDoc}
					stepId={activeStepId}
					onPlayStep={sectionProps.onPlayStep}
				/>
			)
		}
		if (showViewProperties) {
			return (
				<ViewPropertiesPanel
					doc={baseDoc}
					yDoc={yDoc}
					activeViewId={activeViewId}
					synced={prezillo.cloudillo.synced}
					activeStepId={activeStepId}
					onPlayStep={sectionProps.onPlayStep}
				/>
			)
		}
		if (objects.length === 0) {
			return <div className="c-empty-message">{t('Select an object to edit')}</div>
		}
		if (snapPoint === 'peek') {
			return (
				<ObjectHeader
					doc={doc}
					yDoc={yDoc}
					objects={objects}
					stepActive={sectionProps.stepActive}
				/>
			)
		}
		return (
			<PropertySectionList
				{...sectionProps}
				doc={doc}
				yDoc={yDoc}
				objects={objects}
				unlock={unlock}
				baseDoc={baseDoc}
				activeViewId={activeViewId ?? undefined}
				activeStepId={activeStepId}
			/>
		)
	}

	return (
		<BottomSheet
			// Keeps an open text edit open, see the click-outside guard in `app.tsx`
			data-properties-panel="true"
			snapPoint={snapPoint}
			onSnapChange={onSnapChange}
			header={
				showViewProperties && (
					<div className="c-mobile-property-label">{t('Page Properties')}</div>
				)
			}
			snapConfig={{
				peek: PEEK_HEIGHT,
				half: HALF_HEIGHT,
				full: 0.85
			}}
		>
			<div className="c-mobile-property-content">{renderContent()}</div>
		</BottomSheet>
	)
}

// vim: ts=4
