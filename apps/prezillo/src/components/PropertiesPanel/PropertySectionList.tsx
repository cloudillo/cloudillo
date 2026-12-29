// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

import { isLocked } from '../../crdt'
import { AnimationSection, type StepProps } from './AnimationSection'
import { AppearanceSection } from './AppearanceSection'
import type { SelectionProps } from './common-value'
import { ImageSection, type ImageSectionProps } from './ImageSection'
import { LayoutSection } from './LayoutSection'
import { LineSection } from './LineSection'
import { LockedFields } from './LockedFields'
import { ObjectHeader } from './ObjectHeader'
import type { CanvasModeProps } from './PrezilloPropertiesPanel'
import { QRCodeSection } from './QRCodeSection'
import { ShapeSection } from './ShapeSection'
import { TableGridSection } from './TableGridSection'
import { TextStyleSection, type TextStyleSectionProps } from './TextStyleSection'

export interface PropertySectionListProps
	extends SelectionProps,
		CanvasModeProps,
		StepProps,
		Pick<TextStyleSectionProps, 'onPreview' | 'quillRef' | 'editingTextId'>,
		Pick<ImageSectionProps, 'onReplaceImage' | 'onCropImage'> {
	/** Unlock button shown while all the objects are locked; without it, a hint */
	unlock?: { label: string; onUnlock: () => void }
}

/** Header and sections of the selected objects, for the sidebar and the mobile sheet */
export function PropertySectionList({
	onPreview,
	quillRef,
	editingTextId,
	onReplaceImage,
	onCropImage,
	unlock,
	baseDoc,
	activeViewId,
	activeStepId,
	onSelectStep,
	onPlayStep,
	...props
}: PropertySectionListProps) {
	const { doc, yDoc, objects } = props

	/** The one section specific to the type the objects share, if there is any */
	function typeSection() {
		const [object] = objects
		if (objects.some(({ type }) => type !== object.type)) return null
		switch (object.type) {
			case 'text':
			case 'statevar': // Displays text
				return (
					<TextStyleSection
						{...props}
						onPreview={onPreview}
						quillRef={quillRef}
						editingTextId={editingTextId}
					/>
				)
			case 'line':
			case 'connector':
				return <LineSection {...props} />
			case 'rect':
				return <ShapeSection {...props} />
			case 'image':
				if (objects.length > 1) return null
				// Keyed: it holds an alt text that is not written yet
				return (
					<ImageSection
						key={object.id}
						doc={doc}
						yDoc={yDoc}
						object={object}
						onReplaceImage={onReplaceImage}
						onCropImage={props.onEnterMode && onCropImage}
						canvasMode={props.canvasMode}
						stepActive={props.stepActive}
					/>
				)
			case 'qrcode':
				if (objects.length > 1) return null
				// Keyed: it holds a URL that is not written yet
				return <QRCodeSection key={object.id} doc={doc} yDoc={yDoc} object={object} />
			case 'tablegrid':
				if (objects.length > 1) return null
				return <TableGridSection doc={doc} yDoc={yDoc} object={object} />
			default:
				return null
		}
	}

	return (
		<>
			{/* Outside LockedFields, which would make the unlock button inert */}
			<ObjectHeader doc={doc} yDoc={yDoc} objects={objects} stepActive={props.stepActive} />
			<LockedFields
				locked={objects.every(({ id }) => isLocked(doc, id))}
				onUnlock={unlock?.onUnlock}
				unlockLabel={unlock?.label}
			>
				<LayoutSection {...props} />
				<AnimationSection
					doc={doc}
					yDoc={yDoc}
					objects={objects}
					onNotice={props.onNotice}
					baseDoc={baseDoc}
					activeViewId={activeViewId}
					activeStepId={activeStepId}
					onSelectStep={onSelectStep}
					onPlayStep={onPlayStep}
				/>
				<AppearanceSection {...props} />
				{typeSection()}
			</LockedFields>
		</>
	)
}

// vim: ts=4
