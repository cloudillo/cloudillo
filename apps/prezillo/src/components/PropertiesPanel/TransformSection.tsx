// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { NumberInput, PropertyField, PropertySection } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type * as Y from 'yjs'

import type { ObjectId, PrezilloObject, YPrezilloDocument } from '../../crdt'
import {
	resizeObject,
	updateObjectOpacity,
	updateObjectPosition,
	updateObjectRotation
} from '../../crdt'
import { useLockableProperty } from '../../hooks'
import { useEdit } from '../../hooks/useEdit'
import type { PropertyPreview } from './PrezilloPropertiesPanel'
import { PropertyGroupHeader } from './PropertyGroupHeader'

export interface TransformSectionProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	object: PrezilloObject
	onPreview?: (preview: PropertyPreview | null) => void
}

export function TransformSection({ doc, yDoc, object, onPreview }: TransformSectionProps) {
	const { t } = useTranslation()
	const edit = useEdit()
	const objectId = object.id as ObjectId

	// Use centralized hook for lockable property groups
	const position = useLockableProperty(yDoc, doc, objectId, 'position')
	const size = useLockableProperty(yDoc, doc, objectId, 'size')
	const rotation = useLockableProperty(yDoc, doc, objectId, 'rotation')
	const opacity = useLockableProperty(yDoc, doc, objectId, 'opacity')

	// Value change handlers (only work when unlocked)
	const handleXChange = React.useCallback(
		(value: number) => {
			if (position.isDisabled) return
			edit(() => updateObjectPosition(yDoc, doc, objectId, value, object.y), `${objectId}:x`)
		},
		[edit, yDoc, doc, objectId, object.y, position.isDisabled]
	)

	const handleYChange = React.useCallback(
		(value: number) => {
			if (position.isDisabled) return
			edit(() => updateObjectPosition(yDoc, doc, objectId, object.x, value), `${objectId}:y`)
		},
		[edit, yDoc, doc, objectId, object.x, position.isDisabled]
	)

	const handleWidthChange = React.useCallback(
		(value: number) => {
			if (size.isDisabled) return
			edit(
				() => resizeObject(yDoc, doc, objectId, { width: Math.max(1, value) }),
				`${objectId}:width`
			)
		},
		[edit, yDoc, doc, objectId, size.isDisabled]
	)

	const handleHeightChange = React.useCallback(
		(value: number) => {
			if (size.isDisabled) return
			edit(
				() => resizeObject(yDoc, doc, objectId, { height: Math.max(1, value) }),
				`${objectId}:height`
			)
		},
		[edit, yDoc, doc, objectId, size.isDisabled]
	)

	const handleRotationChange = React.useCallback(
		(value: number) => {
			if (rotation.isDisabled) return
			// Normalize rotation to 0-360
			const normalized = ((value % 360) + 360) % 360
			edit(
				() => updateObjectRotation(yDoc, doc, objectId, normalized),
				`${objectId}:rotation`
			)
		},
		[edit, yDoc, doc, objectId, rotation.isDisabled]
	)

	const handleOpacityChange = React.useCallback(
		(value: number) => {
			if (opacity.isDisabled) return
			// Convert percentage to 0-1
			const opacityValue = Math.max(0, Math.min(100, value)) / 100
			edit(
				() => updateObjectOpacity(yDoc, doc, objectId, opacityValue),
				`${objectId}:opacity`
			)
			// Clear preview on commit
			onPreview?.(null)
		},
		[edit, yDoc, doc, objectId, onPreview, opacity.isDisabled]
	)

	const handleOpacityScrub = React.useCallback(
		(value: number) => {
			if (opacity.isDisabled) return
			// Convert percentage to 0-1 for preview
			const opacityValue = Math.max(0, Math.min(100, value)) / 100
			onPreview?.({ objectId, opacity: opacityValue })
		},
		[objectId, onPreview, opacity.isDisabled]
	)

	return (
		<PropertySection title={t('Transform')} defaultExpanded>
			{/* Position group (X, Y) */}
			<PropertyGroupHeader
				label={t('Position')}
				isInstance={position.isInstance}
				isLocked={position.isLocked}
				onUnlock={position.handleUnlock}
				onReset={position.handleReset}
			/>
			<div className={`c-hbox g-2 ${position.isDisabled ? 'c-property-field--locked' : ''}`}>
				<PropertyField label="X" labelWidth={20}>
					<NumberInput
						value={Math.round(object.x)}
						onChange={handleXChange}
						step={1}
						className="c-input--full"
						disabled={position.isDisabled}
					/>
				</PropertyField>
				<PropertyField label="Y" labelWidth={20}>
					<NumberInput
						value={Math.round(object.y)}
						onChange={handleYChange}
						step={1}
						className="c-input--full"
						disabled={position.isDisabled}
					/>
				</PropertyField>
			</div>

			{/* Size group (W, H) */}
			<PropertyGroupHeader
				label={t('Size')}
				isInstance={size.isInstance}
				isLocked={size.isLocked}
				onUnlock={size.handleUnlock}
				onReset={size.handleReset}
				className="mt-2"
			/>
			<div className={`c-hbox g-2 ${size.isDisabled ? 'c-property-field--locked' : ''}`}>
				<PropertyField label="W" labelWidth={20}>
					<NumberInput
						value={Math.round(object.width)}
						onChange={handleWidthChange}
						min={1}
						step={1}
						className="c-input--full"
						disabled={size.isDisabled}
					/>
				</PropertyField>
				<PropertyField label="H" labelWidth={20}>
					<NumberInput
						value={Math.round(object.height)}
						onChange={handleHeightChange}
						min={1}
						step={1}
						className="c-input--full"
						disabled={size.isDisabled}
					/>
				</PropertyField>
			</div>

			{/* Rotation and Opacity row */}
			<div className="c-hbox g-2 mt-2">
				{/* Rotation */}
				<div className="flex-1">
					<PropertyGroupHeader
						label="Rot"
						isInstance={rotation.isInstance}
						isLocked={rotation.isLocked}
						onUnlock={rotation.handleUnlock}
						onReset={rotation.handleReset}
					/>
					<div className={rotation.isDisabled ? 'c-property-field--locked' : ''}>
						<NumberInput
							aria-label={t('Rotation')}
							value={Math.round(object.rotation)}
							onChange={handleRotationChange}
							min={0}
							max={360}
							step={1}
							suffix="°"
							className="c-input--full"
							disabled={rotation.isDisabled}
						/>
					</div>
				</div>

				{/* Opacity */}
				<div className="flex-1">
					<PropertyGroupHeader
						label="Op"
						isInstance={opacity.isInstance}
						isLocked={opacity.isLocked}
						onUnlock={opacity.handleUnlock}
						onReset={opacity.handleReset}
					/>
					<div className={opacity.isDisabled ? 'c-property-field--locked' : ''}>
						<NumberInput
							aria-label={t('Opacity')}
							value={Math.round(object.opacity * 100)}
							onChange={handleOpacityChange}
							onScrub={handleOpacityScrub}
							min={0}
							max={100}
							step={1}
							suffix="%"
							className="c-input--full"
							disabled={opacity.isDisabled}
						/>
					</div>
				</div>
			</div>
		</PropertySection>
	)
}

// vim: ts=4
