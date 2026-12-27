// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	Button,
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
	PropertySection,
	Segmented,
	SegmentedItem
} from '@cloudillo/react'
import type Quill from 'quill'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type { ObjectId, ResolvedTextStyle, TextStyleField } from '../../crdt'
import {
	isInstance,
	isTextInherited,
	isTextStyleFieldOverridden,
	resetText,
	resolveTextStyle,
	setTextBlank,
	unlockTextStyleField,
	updateObject,
	updateObjectTextStyle
} from '../../crdt'
import { BULLET_ICONS, getBulletIcon, migrateBullet } from '../../data/bullet-icons'
import { type InlineTextFormat, useTextFormat } from '../../hooks'
import { useEdit } from '../../hooks/useEdit'
import { useResolvedRichText } from '../../hooks/useResolvedRichText'
import { IcNone } from '../../icons.js'
import { mergeClasses } from '../../utils'
import { FONT_SIZES } from '../../utils/text-styles'
import { commonValue, MIXED, type SelectionProps, unmixed, useSelectionEdit } from './common-value'
import { InheritMarker } from './InheritMarker'
import type { PropertyPreview } from './PrezilloPropertiesPanel'

type TextStyleUpdates = Parameters<typeof updateObjectTextStyle>[3]

const TEXT_ALIGN = { left: 'l', center: 'c', right: 'r', justify: 'j' } as const
const VERTICAL_ALIGN = { top: 't', middle: 'm', bottom: 'b' } as const
/** The fields of the bold, italic and underline buttons, which share one marker */
const FORMAT_FIELDS: TextStyleField[] = ['fw', 'fi', 'td']

/** Without floating point errors like 1.1999999 */
const round2 = (value: number) => Math.round(value * 100) / 100

export interface TextStyleSectionProps extends SelectionProps {
	onPreview?: (preview: PropertyPreview | null) => void
	/** Quill instance ref for inline formatting (available when editing text) */
	quillRef?: React.MutableRefObject<Quill | null>
	/** The text object open in the editor, if any */
	editingTextId?: ObjectId | null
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

/** The resolved text styles of the objects, and the write of the text controls */
export function useTextStyleEdit(props: SelectionProps): TextControlProps {
	const { doc, yDoc, objects } = props
	const { writeEach } = useSelectionEdit(props)

	const styles = objects.flatMap(({ id }) => {
		const stored = doc.o.get(id)
		return stored ? [resolveTextStyle(doc, stored)] : []
	})

	/** Editing an inherited field overrides it; an overridden one must not be unlocked again */
	function setStyle(updates: TextStyleUpdates, mergeKey?: string) {
		writeEach(({ id }) => {
			for (const field of Object.keys(updates) as TextStyleField[]) {
				if (!isTextStyleFieldOverridden(doc, id, field)) {
					unlockTextStyleField(yDoc, doc, id, field)
				}
			}
			updateObjectTextStyle(yDoc, doc, id, updates)
		}, mergeKey)
	}

	return { styles, setStyle }
}

/** What the text controls read and write: the result of `useTextStyleEdit` */
export interface TextControlProps {
	styles: ResolvedTextStyle[]
	setStyle: (updates: TextStyleUpdates, mergeKey?: string) => void
}

/** `undefined` = no bullet */
const commonBullet = (styles: ResolvedTextStyle[]) =>
	commonValue(styles, ({ listBullet }) => (listBullet ? migrateBullet(listBullet) : undefined))

/** The value a select shows for different values */
function MixedOption() {
	const { t } = useTranslation()
	return (
		<option value="" disabled hidden>
			{t('Mixed')}
		</option>
	)
}

export function FontControl({ styles, setStyle }: TextControlProps) {
	const { t } = useTranslation()
	const fontFamily = unmixed(commonValue(styles, (style) => style.fontFamily))
	return (
		<FontPicker
			className="flex-fill"
			aria-label={t('Font')}
			value={fontFamily ?? t('Mixed')}
			onChange={(ff) => setStyle({ ff })}
		/>
	)
}

export function FontSizeControl({ styles, setStyle }: TextControlProps) {
	const { t } = useTranslation()
	const fontSize = unmixed(commonValue(styles, (style) => style.fontSize))
	return (
		<NativeSelect
			className="flex-fill"
			aria-label={t('Font size')}
			value={fontSize ?? ''}
			onChange={(evt) => setStyle({ fs: parseInt(evt.target.value, 10) })}
		>
			{fontSize === undefined && <MixedOption />}
			{FONT_SIZES.map((size) => (
				<option key={size} value={size}>
					{size}px
				</option>
			))}
		</NativeSelect>
	)
}

/** Formats the selected text while editing, else the whole objects */
export function FormatButtons({
	quillRef,
	editingTextId,
	...props
}: Omit<TextStyleSectionProps, 'onPreview'>) {
	const { t } = useTranslation()
	const { doc, yDoc, objects } = props
	const edit = useEdit()
	const { reportLocked } = useSelectionEdit(props)
	const format = useTextFormat({
		edit,
		yDoc,
		doc,
		objectIds: objects.map(({ id }) => id),
		quillRef,
		editingTextId
	})

	function toggleFormat(name: InlineTextFormat) {
		format.toggle(name)
		if (!format.isEditing) reportLocked()
	}

	return (
		<div className="c-hbox flex-fill">
			<FormatButton
				icon={<IcBold />}
				label={t('Bold (Ctrl+B)')}
				pressed={format.active.bold}
				onClick={() => toggleFormat('bold')}
			/>
			<FormatButton
				icon={<IcItalic />}
				label={t('Italic (Ctrl+I)')}
				pressed={format.active.italic}
				onClick={() => toggleFormat('italic')}
			/>
			<FormatButton
				icon={<IcUnderline />}
				label={t('Underline (Ctrl+U)')}
				pressed={format.active.underline}
				onClick={() => toggleFormat('underline')}
			/>
			{format.isEditing && (
				<>
					<FormatButton
						icon={<IcStrikethrough />}
						label={t('Strikethrough')}
						pressed={format.active.strike}
						onClick={format.toggleStrike}
					/>
					<div className="c-toolbar-divider" />
					<FormatButton
						icon={<IcList />}
						label={t('Bullet list')}
						pressed={format.active.list === 'bullet'}
						onClick={() => format.toggleList('bullet')}
					/>
					<FormatButton
						icon={<IcListNumbers />}
						label={t('Numbered list')}
						pressed={format.active.list === 'ordered'}
						onClick={() => format.toggleList('ordered')}
					/>
				</>
			)}
		</div>
	)
}

export function TextAlignControl({ styles, setStyle }: TextControlProps) {
	const { t } = useTranslation()
	return (
		<Segmented
			size="sm"
			aria-label={t('Align')}
			value={unmixed(commonValue(styles, (style) => style.textAlign))}
			onChange={(align) => setStyle({ ta: TEXT_ALIGN[align as keyof typeof TEXT_ALIGN] })}
		>
			<SegmentedItem value="left" icon={IcAlignLeft} label={t('Align left')} />
			<SegmentedItem value="center" icon={IcAlignCenter} label={t('Align center')} />
			<SegmentedItem value="right" icon={IcAlignRight} label={t('Align right')} />
			<SegmentedItem value="justify" icon={IcAlignJustify} label={t('Justify')} />
		</Segmented>
	)
}

export function VerticalAlignControl({ styles, setStyle }: TextControlProps) {
	const { t } = useTranslation()
	return (
		<Segmented
			size="sm"
			aria-label={t('V.Align')}
			value={unmixed(commonValue(styles, (style) => style.verticalAlign))}
			onChange={(align) =>
				setStyle({ va: VERTICAL_ALIGN[align as keyof typeof VERTICAL_ALIGN] })
			}
		>
			<SegmentedItem value="top" icon={IcAlignTop} label={t('Align top')} />
			<SegmentedItem value="middle" icon={IcAlignMiddle} label={t('Align middle')} />
			<SegmentedItem value="bottom" icon={IcAlignBottom} label={t('Align bottom')} />
		</Segmented>
	)
}

/** The bullet of the whole objects */
export function BulletGrid({
	styles,
	setStyle,
	onSelect
}: TextControlProps & { onSelect?: () => void }) {
	const { t } = useTranslation()
	const bullet = commonBullet(styles)
	const currentBulletId = unmixed(bullet)

	function selectBullet(bulletId: string | null) {
		// `null` = no bullet; on an instance the op stores it explicitly
		setStyle({ lb: bulletId })
		onSelect?.()
	}

	return (
		<div className="c-bullet-grid">
			<button
				type="button"
				className={mergeClasses(
					'c-bullet-btn',
					bullet === undefined ? 'active' : '',
					'c-bullet-none'
				)}
				aria-pressed={bullet === undefined}
				onClick={() => selectBullet(null)}
				title={t('No bullets')}
			>
				<IcNone size={20} />
			</button>
			{BULLET_ICONS.map((bullet) => (
				<button
					key={bullet.id}
					type="button"
					className={mergeClasses(
						'c-bullet-btn',
						currentBulletId === bullet.id ? 'active' : ''
					)}
					aria-pressed={currentBulletId === bullet.id}
					onClick={() => selectBullet(bullet.id)}
					title={t(bullet.name)}
				>
					<BulletIconPreview bulletId={bullet.id} size={20} />
				</button>
			))}
		</div>
	)
}

/** For objects with text: either all `text` or all `statevar` */
export function TextStyleSection({
	doc,
	yDoc,
	objects,
	onNotice,
	onPreview,
	quillRef,
	editingTextId
}: TextStyleSectionProps) {
	const { t } = useTranslation()
	const edit = useEdit()
	const { overrideEach, groupMarker, textMarker } = useSelectionEdit({
		doc,
		yDoc,
		objects,
		onNotice
	})
	const objectId = objects[0].id
	const isSingle = objects.length === 1
	const [showBulletPicker, setShowBulletPicker] = React.useState(false)

	const objectIsInstance = isInstance(doc, objectId)
	// Re-renders when the object switches between its own text and the template's
	useResolvedRichText(doc, objectId)
	const textInherited = isTextInherited(doc, objectId)
	const text = useTextStyleEdit({ doc, yDoc, objects, onNotice })
	const { styles, setStyle } = text
	if (styles.length === 0) return null

	const lineHeight = unmixed(commonValue(styles, (style) => style.lineHeight))
	const letterSpacing = unmixed(commonValue(styles, (style) => style.letterSpacing))
	const bullet = commonBullet(styles)
	const currentBulletId = unmixed(bullet)
	const allTextType = objects.every(({ type }) => type === 'text')
	const textFit = unmixed(
		commonValue(objects, (object) => (object.type === 'text' && object.textFit) || 'fixed')
	)
	/** One marker for the given fields: overridden if any of them is */
	function marker(...fields: TextStyleField[]) {
		return <InheritMarker kind="appearance" {...textMarker(...fields)} />
	}

	return (
		<PropertySection title={t('Text')} persistKey="text">
			{/* Whose text the box shows. Unlocking makes it blank, so it needs a click of its own */}
			{isSingle && allTextType && objectIsInstance && (
				<div className="c-property-row">
					<span className="c-property-group-label">{t('Content')}</span>
					<span className="flex-fill">
						{textInherited ? t('From template') : t('Own text')}
					</span>
					<InheritMarker
						kind="geometry"
						isInstance={objectIsInstance}
						isLocked={textInherited}
						onUnlock={() => edit(() => setTextBlank(yDoc, doc, objectId))}
						onReset={() => edit(() => resetText(yDoc, doc, objectId))}
					/>
				</div>
			)}

			<div className="c-property-row">
				<FontControl {...text} />
				{marker('ff')}
			</div>

			<div className="c-property-row">
				<span className="c-property-group-label">{t('Size')}</span>
				<FontSizeControl {...text} />
				{marker('fs')}
			</div>

			{/* The selected text while editing, else the whole object */}
			<div className="c-property-row">
				<FormatButtons {...{ doc, yDoc, objects, onNotice, quillRef, editingTextId }} />
				{marker(...FORMAT_FIELDS)}
			</div>

			<div className="c-property-row">
				<span className="c-property-group-label flex-fill">{t('Align')}</span>
				<TextAlignControl {...text} />
				{marker('ta')}
			</div>

			<div className="c-property-row">
				<span className="c-property-group-label flex-fill">{t('V.Align')}</span>
				<VerticalAlignControl {...text} />
				{marker('va')}
			</div>

			{/* What happens to text that does not fit the box */}
			{allTextType && (
				<div className="c-property-row">
					<span className="c-property-group-label">{t('Overflow')}</span>
					<NativeSelect
						className="flex-fill"
						aria-label={t('Overflow')}
						value={textFit ?? ''}
						onChange={(evt) => {
							const value = evt.target.value === 'grow' ? 'grow' : 'fixed'
							overrideEach('textFit', ({ id }) =>
								updateObject(yDoc, doc, id, { textFit: value })
							)
						}}
					>
						{textFit === undefined && <MixedOption />}
						<option value="fixed">{t('Keep box size')}</option>
						<option value="grow">{t('Grow box to fit')}</option>
					</NativeSelect>
					<InheritMarker kind="appearance" {...groupMarker('textFit')} />
				</div>
			)}

			<span className="c-property-group-label">{t('Spacing')}</span>
			<div className="c-property-row">
				<NumberInput
					prefix="↕"
					suffix="×"
					aria-label={t('Line height')}
					title={t('Line height')}
					value={lineHeight}
					placeholder={lineHeight === undefined ? t('Mixed') : undefined}
					onChange={(value) => {
						setStyle({ lh: round2(value) }, 'lineHeight')
						onPreview?.(null)
					}}
					// The canvas can preview one object only
					onScrub={(value) => {
						if (isSingle) onPreview?.({ objectId, lineHeight: round2(value) })
					}}
					min={0.5}
					max={3}
					step={0.1}
				/>
				{marker('lh')}
				<NumberInput
					prefix="↔"
					suffix="px"
					aria-label={t('Letter spacing')}
					title={t('Letter spacing')}
					value={letterSpacing}
					placeholder={letterSpacing === undefined ? t('Mixed') : undefined}
					onChange={(value) => setStyle({ ls: round2(value) }, 'letterSpacing')}
					min={-20}
					max={100}
					step={0.5}
				/>
				{marker('ls')}
			</div>

			<div className="c-property-row">
				<span className="c-property-group-label">{t('List')}</span>
				<div className="c-bullet-picker">
					<button
						type="button"
						className={mergeClasses(
							'c-button icon xs',
							currentBulletId ? 'active' : ''
						)}
						onClick={() => setShowBulletPicker(!showBulletPicker)}
						title={t('List bullet')}
					>
						{currentBulletId ? (
							<BulletIconPreview bulletId={currentBulletId} size={18} />
						) : (
							<IcList size={18} />
						)}
					</button>
					{showBulletPicker && (
						<div className="c-bullet-dropdown">
							<BulletGrid {...text} onSelect={() => setShowBulletPicker(false)} />
						</div>
					)}
				</div>
				<span className="flex-fill">{bullet === MIXED && t('Mixed')}</span>
				{marker('lb')}
			</div>
		</PropertySection>
	)
}

interface FormatButtonProps {
	icon: React.ReactNode
	label: string
	pressed: boolean
	onClick: () => void
}

function FormatButton({ icon, label, pressed, onClick }: FormatButtonProps) {
	return (
		<Button
			variant="ghost"
			size="xs"
			icon={icon}
			aria-label={label}
			pressed={pressed}
			// Quill's selection must not change before the command runs
			immediate
			onClick={onClick}
		/>
	)
}

// vim: ts=4
