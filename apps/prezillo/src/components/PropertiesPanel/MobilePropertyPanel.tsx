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
import { ViewPropertiesPanel } from './ViewPropertiesPanel'

export interface MobilePropertyPanelProps
	extends Pick<
		PropertySectionListProps,
		| 'onPreview'
		| 'quillRef'
		| 'editingTextId'
		| 'onNotice'
		| 'onEnterMode'
		| 'canvasMode'
		| 'onReplaceImage'
		| 'onCropImage'
	> {
	prezillo: UsePrezilloDocumentResult
	snapPoint: BottomSheetSnapPoint
	onSnapChange: (snapPoint: BottomSheetSnapPoint) => void
}

/** Bottom sheet: the header of the selection at peek, all its sections when expanded */
export function MobilePropertyPanel({
	prezillo,
	snapPoint,
	onSnapChange,
	...sectionProps
}: MobilePropertyPanelProps) {
	const { t } = useTranslation()
	const { doc, yDoc, edit, selectedIds, activeViewId, isViewFocused } = prezillo
	// Subscribe to object changes
	useY(doc.o)
	// A layer's lock covers its objects
	useY(doc.c)

	const objects = [...selectedIds].flatMap((id) => getObject(doc, id) ?? [])
	const showViewProperties = isViewFocused && activeViewId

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
		if (showViewProperties) {
			return (
				<ViewPropertiesPanel
					doc={doc}
					yDoc={yDoc}
					activeViewId={activeViewId}
					synced={prezillo.cloudillo.synced}
				/>
			)
		}
		if (objects.length === 0) {
			return <div className="c-empty-message">{t('Select an object to edit')}</div>
		}
		if (snapPoint === 'peek') return <ObjectHeader doc={doc} yDoc={yDoc} objects={objects} />
		return (
			<PropertySectionList
				{...sectionProps}
				doc={doc}
				yDoc={yDoc}
				objects={objects}
				unlock={unlock}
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
				// Drag handle and one header row
				peek: 80,
				half: 0.45,
				full: 0.85
			}}
		>
			<div className="c-mobile-property-content">{renderContent()}</div>
		</BottomSheet>
	)
}

// vim: ts=4
