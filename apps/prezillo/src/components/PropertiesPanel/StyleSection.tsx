// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { NumberInput, PropertyField, PropertySection } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type * as Y from 'yjs'

import type { ObjectId, PrezilloObject, YPrezilloDocument } from '../../crdt'
import {
	isInstance,
	isPropertyGroupLocked,
	resetPropertyGroup,
	resolveShapeStyle,
	resolveTextStyle,
	unlockPropertyGroup,
	updateObjectTextStyle
} from '../../crdt'
import { usePaletteValue } from '../../hooks'
import { useEdit } from '../../hooks/useEdit'
import { type ColorPickerValue, PaletteColorPicker } from './PaletteColorPicker'
import { PropertyLockButton } from './PropertyLockButton'

export interface StyleSectionProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	object: PrezilloObject
}

export function StyleSection({ doc, yDoc, object }: StyleSectionProps) {
	const { t } = useTranslation()
	const edit = useEdit()
	const objectId = object.id as ObjectId

	// Get palette for color picker
	const palette = usePaletteValue(doc)

	// Check if this is a text-based object (text or statevar)
	const isTextObject = object.type === 'text' || object.type === 'statevar'

	// Check if this object is an instance of a template prototype
	const objectIsInstance = isInstance(doc, objectId)

	// Check lock state for style groups
	// For text objects, we use textStyle; for shape objects, we use shapeStyle
	const shapeStyleLocked = isPropertyGroupLocked(doc, objectId, 'shapeStyle')
	const textStyleLocked = isPropertyGroupLocked(doc, objectId, 'textStyle')

	// Determine which lock to use based on object type
	const styleLocked = isTextObject ? textStyleLocked : shapeStyleLocked
	const styleGroup = isTextObject ? 'textStyle' : 'shapeStyle'

	// Unlock/reset handlers
	const handleUnlockStyle = React.useCallback(() => {
		edit(() => unlockPropertyGroup(yDoc, doc, objectId, styleGroup))
	}, [edit, yDoc, doc, objectId, styleGroup])

	const handleResetStyle = React.useCallback(() => {
		edit(() => resetPropertyGroup(yDoc, doc, objectId, styleGroup))
	}, [edit, yDoc, doc, objectId, styleGroup])

	// Get resolved styles
	const stored = doc.o.get(object.id)
	const resolvedShapeStyle = stored ? resolveShapeStyle(doc, stored) : null
	const resolvedTextStyle = stored ? resolveTextStyle(doc, stored) : null

	// Get raw color values (may be palette refs or hex strings)
	const rawFillValue: ColorPickerValue | undefined = isTextObject ? stored?.ts?.fc : stored?.s?.f

	// For text objects, use text fill; for others, use shape fill
	const fillColor = isTextObject ? resolvedTextStyle?.fill : resolvedShapeStyle?.fill
	const hasStroke = !!(resolvedShapeStyle?.stroke && resolvedShapeStyle.stroke !== 'none')

	// Get raw stroke value (may be palette ref or hex string)
	const rawStrokeValue: ColorPickerValue | undefined = stored?.s?.s

	// Determine if style editing is disabled
	const styleDisabled = objectIsInstance && styleLocked

	const handleFillColorChange = React.useCallback(
		(value: ColorPickerValue) => {
			if (styleDisabled) return
			if (isTextObject) {
				// Update text style fill for text objects
				// ColorPickerValue is already in stored format (string | StoredPaletteRef)
				edit(() => updateObjectTextStyle(yDoc, doc, objectId, { fc: value }))
			} else {
				// Update shape style fill for other objects
				// For shape style, we need to update the stored style directly
				edit(() => {
					const storedObj = doc.o.get(object.id)
					if (storedObj) {
						const newObj = { ...storedObj }
						if (!newObj.s) newObj.s = {}
						newObj.s = { ...newObj.s, f: value }
						doc.o.set(object.id, newObj)
					}
				})
			}
		},
		[edit, yDoc, doc, object.id, objectId, isTextObject, styleDisabled]
	)

	const handleStrokeColorChange = React.useCallback(
		(value: ColorPickerValue) => {
			if (styleDisabled) return
			// Update shape style stroke directly in stored format
			edit(() => {
				const storedObj = doc.o.get(object.id)
				if (storedObj) {
					const newObj = { ...storedObj }
					if (!newObj.s) newObj.s = {}
					newObj.s = { ...newObj.s, s: value }
					doc.o.set(object.id, newObj)
				}
			})
		},
		[edit, yDoc, doc, object.id, styleDisabled]
	)

	const handleStrokeWidthChange = React.useCallback(
		(width: number) => {
			if (styleDisabled) return
			edit(() => {
				const storedObj = doc.o.get(object.id)
				if (storedObj) {
					const newObj = { ...storedObj }
					if (!newObj.s) newObj.s = {}
					newObj.s = { ...newObj.s, sw: Math.max(0, width) }
					doc.o.set(object.id, newObj)
				}
			}, `${objectId}:strokeWidth`)
		},
		[edit, yDoc, doc, object.id, styleDisabled]
	)

	if (!resolvedShapeStyle && !resolvedTextStyle) return null

	return (
		<PropertySection title={t('Style')} defaultExpanded>
			<div className={styleDisabled ? 'c-property-field--locked' : ''}>
				{/* Fill (text color for text objects) */}
				<PropertyField label={isTextObject ? t('Color') : t('Fill')} labelWidth={40}>
					<PaletteColorPicker
						value={rawFillValue ?? fillColor ?? 'none'}
						onChange={handleFillColorChange}
						palette={palette}
						showGradients={!isTextObject}
						showTransparent={!isTextObject}
						disabled={styleDisabled}
					/>
					<PropertyLockButton
						isInstance={objectIsInstance}
						isLocked={styleLocked}
						onUnlock={handleUnlockStyle}
						onReset={handleResetStyle}
					/>
				</PropertyField>

				{/* Stroke - only show for non-text objects */}
				{!isTextObject && resolvedShapeStyle && (
					<>
						<PropertyField label={t('Stroke')} labelWidth={40}>
							<PaletteColorPicker
								value={rawStrokeValue ?? resolvedShapeStyle.stroke ?? 'none'}
								onChange={handleStrokeColorChange}
								palette={palette}
								showGradients={false}
								showTransparent={true}
								disabled={styleDisabled}
							/>
						</PropertyField>
						{hasStroke && (
							<PropertyField label={t('Width')} labelWidth={40}>
								<NumberInput
									value={resolvedShapeStyle.strokeWidth}
									onChange={handleStrokeWidthChange}
									min={0}
									max={50}
									step={1}
									className="c-stroke-width-input"
									disabled={styleDisabled}
								/>
							</PropertyField>
						)}
					</>
				)}
			</div>
		</PropertySection>
	)
}

// vim: ts=4
