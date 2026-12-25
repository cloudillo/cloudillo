// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	FontPicker,
	IcAlignBottom,
	IcAlignCenter,
	IcAlignJustify,
	IcAlignLeft,
	IcAlignMiddle,
	IcAlignRight,
	IcAlignTop,
	IcBold,
	IcItalic,
	IcList,
	IcListNumbers,
	IcStrikethrough,
	IcUnderline,
	NativeSelect,
	NumberInput,
	PropertyField,
	PropertySection
} from '@cloudillo/react'
import type Quill from 'quill'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type * as Y from 'yjs'

import type { ObjectId, PrezilloObject, TextStyleField, YPrezilloDocument } from '../../crdt'
import {
	isInstance,
	isPropertyGroupLocked,
	isTextInherited,
	isTextStyleFieldOverridden,
	resetPropertyGroup,
	resetText,
	resetTextStyleField,
	resolveTextStyle,
	setTextBlank,
	unlockTextStyleField,
	updateObject,
	updateObjectTextStyle
} from '../../crdt'
import { BULLET_ICONS, getBulletIcon, migrateBullet } from '../../data/bullet-icons'
import { useEdit } from '../../hooks/useEdit'
import { useResolvedRichText } from '../../hooks/useResolvedRichText'
import { IcNone } from '../../icons.js'
import { mergeClasses } from '../../utils'
import { FONT_SIZES } from '../../utils/text-styles'
import type { PropertyPreview } from './PrezilloPropertiesPanel'
import { PropertyLockButton } from './PropertyLockButton'

export interface TextStyleSectionProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	object: PrezilloObject
	onPreview?: (preview: PropertyPreview | null) => void
	/** Quill instance ref for inline formatting (available when editing text) */
	quillRef?: React.MutableRefObject<Quill | null>
	/** Whether a text object is currently being edited */
	isEditing?: boolean
}

/**
 * SVG icon component for bullet preview
 */
function BulletIconPreview({ bulletId, size = 20 }: { bulletId: string; size?: number }) {
	const icon = getBulletIcon(bulletId)
	if (!icon) return null

	const [vbX, vbY, vbW, vbH] = icon.viewBox

	return (
		<svg
			width={size}
			height={size}
			viewBox={`${vbX} ${vbY} ${vbW} ${vbH}`}
			style={{ display: 'block' }}
		>
			<path d={icon.pathData} fill="currentColor" />
		</svg>
	)
}

export function TextStyleSection({
	doc,
	yDoc,
	object,
	onPreview,
	quillRef,
	isEditing
}: TextStyleSectionProps) {
	const { t } = useTranslation()
	const edit = useEdit()
	const objectId = object.id as ObjectId
	const [showBulletPicker, setShowBulletPicker] = React.useState(false)

	// Check if this object is an instance of a template prototype
	const objectIsInstance = isInstance(doc, objectId)
	// Re-renders when the object switches between its own text and the template's
	useResolvedRichText(doc, objectId)
	const textInherited = isTextInherited(doc, objectId)

	// Check per-field override state
	const isFontOverridden = isTextStyleFieldOverridden(doc, objectId, 'ff')
	const isSizeOverridden = isTextStyleFieldOverridden(doc, objectId, 'fs')
	const isAlignOverridden = isTextStyleFieldOverridden(doc, objectId, 'ta')
	const isVAlignOverridden = isTextStyleFieldOverridden(doc, objectId, 'va')
	const isBulletOverridden = isTextStyleFieldOverridden(doc, objectId, 'lb')
	const isLineHeightOverridden = isTextStyleFieldOverridden(doc, objectId, 'lh')

	// Per-field unlock/reset handlers
	const handleUnlockField = React.useCallback(
		(field: TextStyleField) => {
			edit(() => unlockTextStyleField(yDoc, doc, objectId, field))
		},
		[edit, yDoc, doc, objectId]
	)

	const handleResetField = React.useCallback(
		(field: TextStyleField) => {
			edit(() => resetTextStyleField(yDoc, doc, objectId, field))
		},
		[edit, yDoc, doc, objectId]
	)

	// Get resolved text style
	const stored = doc.o.get(object.id)
	const resolvedStyle = stored ? resolveTextStyle(doc, stored) : null

	// Get migrated bullet ID for display
	const currentBulletId = resolvedStyle?.listBullet
		? migrateBullet(resolvedStyle.listBullet)
		: undefined

	const handleBulletChange = React.useCallback(
		(bulletId: string) => {
			edit(() =>
				updateObjectTextStyle(yDoc, doc, objectId, {
					lb: bulletId || null
				})
			)
			setShowBulletPicker(false)
		},
		[edit, yDoc, doc, objectId]
	)

	const handleFontFamilyChange = React.useCallback(
		(family: string) => {
			edit(() => updateObjectTextStyle(yDoc, doc, objectId, { ff: family }))
		},
		[edit, yDoc, doc, objectId]
	)

	const handleFontSizeChange = React.useCallback(
		(e: React.ChangeEvent<HTMLSelectElement>) => {
			const size = parseInt(e.target.value, 10)
			edit(() => updateObjectTextStyle(yDoc, doc, objectId, { fs: size }))
		},
		[edit, yDoc, doc, objectId]
	)

	const handleTextAlignChange = React.useCallback(
		(align: 'left' | 'center' | 'right' | 'justify') => {
			const taMap = { left: 'l', center: 'c', right: 'r', justify: 'j' } as const
			edit(() => updateObjectTextStyle(yDoc, doc, objectId, { ta: taMap[align] }))
		},
		[edit, yDoc, doc, objectId]
	)

	const handleVerticalAlignChange = React.useCallback(
		(align: 'top' | 'middle' | 'bottom') => {
			const vaMap = { top: 't', middle: 'm', bottom: 'b' } as const
			edit(() => updateObjectTextStyle(yDoc, doc, objectId, { va: vaMap[align] }))
		},
		[edit, yDoc, doc, objectId]
	)

	const textFit = (object.type === 'text' && object.textFit) || 'fixed'
	const setTextFit = (value: string) =>
		edit(() =>
			updateObject(yDoc, doc, objectId, { textFit: value === 'grow' ? 'grow' : 'fixed' })
		)

	const handleLineHeightChange = React.useCallback(
		(value: number) => {
			// Round to 2 decimals to avoid floating point errors
			const rounded = Math.round(value * 100) / 100
			edit(
				() => updateObjectTextStyle(yDoc, doc, objectId, { lh: rounded }),
				`${objectId}:lineHeight`
			)
			// Clear preview on commit
			onPreview?.(null)
		},
		[edit, yDoc, doc, objectId, onPreview]
	)

	const handleLineHeightScrub = React.useCallback(
		(value: number) => {
			// Check lock state using base values (lineHeightLocked is computed later)
			if (objectIsInstance && !isLineHeightOverridden) return
			// Round to 2 decimals to avoid floating point errors (e.g., 1.1999999)
			const rounded = Math.round(value * 100) / 100
			onPreview?.({ objectId, lineHeight: rounded })
		},
		[objectId, onPreview, objectIsInstance, isLineHeightOverridden]
	)

	// Inline formatting handlers (apply to Quill selection when editing)
	const handleInlineBold = React.useCallback(() => {
		const quill = quillRef?.current
		if (!quill) return
		const format = quill.getFormat()
		quill.format('bold', !format.bold)
	}, [quillRef])

	const handleInlineItalic = React.useCallback(() => {
		const quill = quillRef?.current
		if (!quill) return
		const format = quill.getFormat()
		quill.format('italic', !format.italic)
	}, [quillRef])

	const handleInlineUnderline = React.useCallback(() => {
		const quill = quillRef?.current
		if (!quill) return
		const format = quill.getFormat()
		quill.format('underline', !format.underline)
	}, [quillRef])

	const handleInlineStrikethrough = React.useCallback(() => {
		const quill = quillRef?.current
		if (!quill) return
		const format = quill.getFormat()
		quill.format('strike', !format.strike)
	}, [quillRef])

	const handleListBullet = React.useCallback(() => {
		const quill = quillRef?.current
		if (!quill) return
		const format = quill.getFormat()
		quill.format('list', format.list === 'bullet' ? false : 'bullet')
	}, [quillRef])

	const handleListOrdered = React.useCallback(() => {
		const quill = quillRef?.current
		if (!quill) return
		const format = quill.getFormat()
		quill.format('list', format.list === 'ordered' ? false : 'ordered')
	}, [quillRef])

	// Get current Quill selection format for button active state
	const [selectionFormat, setSelectionFormat] = React.useState<Record<string, unknown>>({})
	React.useEffect(() => {
		const quill = quillRef?.current
		if (!quill || !isEditing) {
			setSelectionFormat({})
			return
		}
		const onSelectionChange = () => {
			setSelectionFormat(quill.getFormat() || {})
		}
		quill.on('selection-change', onSelectionChange)
		quill.on('text-change', onSelectionChange)
		// Get initial format
		onSelectionChange()
		return () => {
			quill.off('selection-change', onSelectionChange)
			quill.off('text-change', onSelectionChange)
		}
	}, [quillRef, isEditing])

	if (!resolvedStyle) return null

	// Determine field lock states for instances
	const fontLocked = objectIsInstance && !isFontOverridden
	const sizeLocked = objectIsInstance && !isSizeOverridden
	const alignLocked = objectIsInstance && !isAlignOverridden
	const vAlignLocked = objectIsInstance && !isVAlignOverridden
	const bulletLocked = objectIsInstance && !isBulletOverridden
	const lineHeightLocked = objectIsInstance && !isLineHeightOverridden
	const textFitLocked = isPropertyGroupLocked(doc, objectId, 'textFit')

	return (
		<PropertySection title={t('Text')} defaultExpanded>
			{/* Whose text the box shows. Unlocking makes it blank */}
			{object.type === 'text' && objectIsInstance && (
				<PropertyField label={t('Content')} labelWidth={80}>
					<div className="c-hbox ai-center g-1 f-1">
						<span className="flex-fill">
							{textInherited ? t('From template') : t('Own text')}
						</span>
						<PropertyLockButton
							isInstance={objectIsInstance}
							isLocked={textInherited}
							onUnlock={() => edit(() => setTextBlank(yDoc, doc, objectId))}
							onReset={() => edit(() => resetText(yDoc, doc, objectId))}
						/>
					</div>
				</PropertyField>
			)}

			{/* Font Family */}
			<PropertyField label={t('Font')} labelWidth={40}>
				<div className="c-hbox ai-center g-1 f-1">
					<FontPicker
						value={resolvedStyle.fontFamily}
						onChange={handleFontFamilyChange}
						disabled={fontLocked}
					/>
					<PropertyLockButton
						isInstance={objectIsInstance}
						isLocked={fontLocked}
						onUnlock={() => handleUnlockField('ff')}
						onReset={() => handleResetField('ff')}
					/>
				</div>
			</PropertyField>

			{/* Font Size */}
			<PropertyField label={t('Size')} labelWidth={40}>
				<div className="c-hbox ai-center g-1 f-1">
					<NativeSelect
						value={resolvedStyle.fontSize}
						onChange={handleFontSizeChange}
						className="c-input--full"
						disabled={sizeLocked}
					>
						{FONT_SIZES.map((size) => (
							<option key={size} value={size}>
								{size}px
							</option>
						))}
					</NativeSelect>
					<PropertyLockButton
						isInstance={objectIsInstance}
						isLocked={sizeLocked}
						onUnlock={() => handleUnlockField('fs')}
						onReset={() => handleResetField('fs')}
					/>
				</div>
			</PropertyField>

			{/* Inline Formatting (visible when editing) */}
			{isEditing && (
				<PropertyField label={t('Style')} labelWidth={40}>
					<div className="c-hbox">
						<button
							className={mergeClasses(
								'c-button icon xs',
								selectionFormat.bold ? 'active' : ''
							)}
							onClick={handleInlineBold}
							title={t('Bold (Ctrl+B)')}
						>
							<IcBold />
						</button>
						<button
							className={mergeClasses(
								'c-button icon xs',
								selectionFormat.italic ? 'active' : ''
							)}
							onClick={handleInlineItalic}
							title={t('Italic (Ctrl+I)')}
						>
							<IcItalic />
						</button>
						<button
							className={mergeClasses(
								'c-button icon xs',
								selectionFormat.underline ? 'active' : ''
							)}
							onClick={handleInlineUnderline}
							title={t('Underline (Ctrl+U)')}
						>
							<IcUnderline />
						</button>
						<button
							className={mergeClasses(
								'c-button icon xs',
								selectionFormat.strike ? 'active' : ''
							)}
							onClick={handleInlineStrikethrough}
							title={t('Strikethrough')}
						>
							<IcStrikethrough />
						</button>
						<div className="c-toolbar-divider" />
						<button
							className={mergeClasses(
								'c-button icon xs',
								selectionFormat.list === 'bullet' ? 'active' : ''
							)}
							onClick={handleListBullet}
							title={t('Bullet list')}
						>
							<IcList />
						</button>
						<button
							className={mergeClasses(
								'c-button icon xs',
								selectionFormat.list === 'ordered' ? 'active' : ''
							)}
							onClick={handleListOrdered}
							title={t('Numbered list')}
						>
							<IcListNumbers />
						</button>
					</div>
				</PropertyField>
			)}

			{/* Text Align */}
			<PropertyField label={t('Align')} labelWidth={40}>
				<div className="c-hbox ai-center g-1 f-1">
					<div className="c-hbox">
						<button
							className={mergeClasses(
								'c-button icon xs',
								resolvedStyle.textAlign === 'left' ? 'active' : ''
							)}
							onClick={() => handleTextAlignChange('left')}
							title={t('Align left')}
							disabled={alignLocked}
						>
							<IcAlignLeft />
						</button>
						<button
							className={mergeClasses(
								'c-button icon xs',
								resolvedStyle.textAlign === 'center' ? 'active' : ''
							)}
							onClick={() => handleTextAlignChange('center')}
							title={t('Align center')}
							disabled={alignLocked}
						>
							<IcAlignCenter />
						</button>
						<button
							className={mergeClasses(
								'c-button icon xs',
								resolvedStyle.textAlign === 'right' ? 'active' : ''
							)}
							onClick={() => handleTextAlignChange('right')}
							title={t('Align right')}
							disabled={alignLocked}
						>
							<IcAlignRight />
						</button>
						<button
							className={mergeClasses(
								'c-button icon xs',
								resolvedStyle.textAlign === 'justify' ? 'active' : ''
							)}
							onClick={() => handleTextAlignChange('justify')}
							title={t('Justify')}
							disabled={alignLocked}
						>
							<IcAlignJustify />
						</button>
					</div>
					<PropertyLockButton
						isInstance={objectIsInstance}
						isLocked={alignLocked}
						onUnlock={() => handleUnlockField('ta')}
						onReset={() => handleResetField('ta')}
					/>
				</div>
			</PropertyField>

			{/* Vertical Align */}
			<PropertyField label={t('V.Align')} labelWidth={40}>
				<div className="c-hbox ai-center g-1 f-1">
					<div className="c-hbox">
						<button
							className={mergeClasses(
								'c-button icon xs',
								resolvedStyle.verticalAlign === 'top' ? 'active' : ''
							)}
							onClick={() => handleVerticalAlignChange('top')}
							title={t('Align top')}
							disabled={vAlignLocked}
						>
							<IcAlignTop />
						</button>
						<button
							className={mergeClasses(
								'c-button icon xs',
								resolvedStyle.verticalAlign === 'middle' ? 'active' : ''
							)}
							onClick={() => handleVerticalAlignChange('middle')}
							title={t('Align middle')}
							disabled={vAlignLocked}
						>
							<IcAlignMiddle />
						</button>
						<button
							className={mergeClasses(
								'c-button icon xs',
								resolvedStyle.verticalAlign === 'bottom' ? 'active' : ''
							)}
							onClick={() => handleVerticalAlignChange('bottom')}
							title={t('Align bottom')}
							disabled={vAlignLocked}
						>
							<IcAlignBottom />
						</button>
					</div>
					<PropertyLockButton
						isInstance={objectIsInstance}
						isLocked={vAlignLocked}
						onUnlock={() => handleUnlockField('va')}
						onReset={() => handleResetField('va')}
					/>
				</div>
			</PropertyField>

			{/* What happens to text that does not fit the box */}
			{object.type === 'text' && (
				<PropertyField label={t('Overflow')} labelWidth={80}>
					<div className="c-hbox ai-center g-1 f-1">
						<NativeSelect
							value={textFit}
							onChange={(e) => setTextFit(e.target.value)}
							className="c-input--full"
							disabled={textFitLocked}
						>
							<option value="fixed">{t('Keep box size')}</option>
							<option value="grow">{t('Grow box to fit')}</option>
						</NativeSelect>
						<PropertyLockButton
							isInstance={objectIsInstance}
							isLocked={textFitLocked}
							// The prototype may have no value to copy, so write the one in effect
							onUnlock={() => setTextFit(textFit)}
							onReset={() =>
								edit(() => resetPropertyGroup(yDoc, doc, objectId, 'textFit'))
							}
						/>
					</div>
				</PropertyField>
			)}

			{/* Line Height */}
			<PropertyField label={t('Line')} labelWidth={40}>
				<div className="c-hbox ai-center g-1 f-1">
					<NumberInput
						value={resolvedStyle.lineHeight}
						onChange={handleLineHeightChange}
						onScrub={handleLineHeightScrub}
						min={0.5}
						max={3.0}
						step={0.1}
						suffix="×"
						disabled={lineHeightLocked}
					/>
					<PropertyLockButton
						isInstance={objectIsInstance}
						isLocked={lineHeightLocked}
						onUnlock={() => handleUnlockField('lh')}
						onReset={() => handleResetField('lh')}
					/>
				</div>
			</PropertyField>

			{/* List Bullet */}
			<PropertyField label={t('List')} labelWidth={40}>
				<div className="c-hbox ai-center g-1 f-1">
					<div className="c-bullet-picker">
						<button
							className={mergeClasses(
								'c-button icon xs',
								currentBulletId ? 'active' : ''
							)}
							onClick={() => !bulletLocked && setShowBulletPicker(!showBulletPicker)}
							title={t('List bullet')}
							disabled={bulletLocked}
						>
							{currentBulletId ? (
								<BulletIconPreview bulletId={currentBulletId} size={18} />
							) : (
								<IcList size={18} />
							)}
						</button>
						{showBulletPicker && !bulletLocked && (
							<div className="c-bullet-dropdown">
								<div className="c-bullet-grid">
									{/* None option - visually distinct */}
									<button
										className={mergeClasses(
											'c-bullet-btn',
											!currentBulletId ? 'active' : '',
											'c-bullet-none'
										)}
										onClick={() => handleBulletChange('')}
										title={t('No bullets')}
									>
										<IcNone size={20} />
									</button>
									{/* Bullet icon options */}
									{BULLET_ICONS.map((bullet) => (
										<button
											key={bullet.id}
											className={mergeClasses(
												'c-bullet-btn',
												currentBulletId === bullet.id ? 'active' : ''
											)}
											onClick={() => handleBulletChange(bullet.id)}
											title={t(bullet.name)}
										>
											<BulletIconPreview bulletId={bullet.id} size={20} />
										</button>
									))}
								</div>
							</div>
						)}
					</div>
					<PropertyLockButton
						isInstance={objectIsInstance}
						isLocked={bulletLocked}
						onUnlock={() => handleUnlockField('lb')}
						onReset={() => handleResetField('lb')}
					/>
				</div>
			</PropertyField>
		</PropertySection>
	)
}

// vim: ts=4
