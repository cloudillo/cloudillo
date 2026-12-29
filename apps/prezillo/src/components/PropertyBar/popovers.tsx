// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The slots of the floating property bar: a trigger that shows the current state, and its popover.
 * They reuse the controls of the properties panel.
 */

import { type Gradient, gradientToCSS } from '@cloudillo/canvas-tools'
import {
	BottomSheet,
	Button,
	IcAlignCenter,
	IcAlignJustify,
	IcAlignLeft,
	IcAlignRight,
	IcBringForward,
	IcBringToFront,
	IcCropRect,
	IcDelete,
	IcDuplicate,
	IcGridView,
	IcLocked,
	IcMore,
	IcSendBackward,
	IcSendToBack,
	IcSidebar,
	IcUnlocked,
	Menu,
	MenuDivider,
	MenuItem,
	Popover,
	useIsMobile
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type { ObjectId, Palette, PrezilloObject } from '../../crdt'
import { expandPaletteRef, isLocked, isPaletteRef, resolvePaletteRef } from '../../crdt'
import { IcNone } from '../../icons.js'
import { mergeClasses } from '../../utils'
import { AlignDistributeRow } from '../PropertiesPanel/AlignDistributeRow'
import { FillControl, StrokeControl, useAppearance } from '../PropertiesPanel/AppearanceSection'
import {
	commonValue,
	type SelectionProps,
	unmixed,
	useSelectionEdit,
	useSelectionLock
} from '../PropertiesPanel/common-value'
import { ARROW_ICONS, LineFields } from '../PropertiesPanel/LineSection'
import { type ColorPickerValue, PaletteColorPicker } from '../PropertiesPanel/PaletteColorPicker'
import type { CanvasModeProps } from '../PropertiesPanel/PrezilloPropertiesPanel'
import {
	BulletGrid,
	FontControl,
	FontSizeControl,
	FormatButtons,
	TextAlignControl,
	type TextStyleSectionProps,
	useTextStyleEdit,
	VerticalAlignControl
} from '../PropertiesPanel/TextStyleSection'

const TEXT_ALIGN_ICONS = {
	left: IcAlignLeft,
	center: IcAlignCenter,
	right: IcAlignRight,
	justify: IcAlignJustify
}

interface BarButtonProps
	extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, 'color' | 'aria-label' | 'title'> {
	label: string
	/** The objects have different values */
	mixed?: boolean
	ref?: React.Ref<HTMLButtonElement>
	children: React.ReactNode
}

/** A trigger. Has to be a direct child of the bar, so no wrapper element around it. */
function BarButton({ label, mixed, ...props }: BarButtonProps) {
	const { t } = useTranslation()
	const name = mixed ? `${label} · ${t('Mixed')}` : label
	return <Button variant="ghost" size="sm" immediate {...props} aria-label={name} title={name} />
}

interface BarPopoverProps extends Pick<BarButtonProps, 'label' | 'mixed'> {
	/** Content of the trigger */
	icon: React.ReactNode
	children: React.ReactNode
}

/**
 * On mobile the content opens in a bottom sheet. `data-property-bar` on every surface here: it is
 * portaled, and `app.tsx` keeps an open text edit while it is used.
 */
function BarPopover({ label, mixed, icon, children }: BarPopoverProps) {
	const isMobile = useIsMobile()
	const [sheetOpen, setSheetOpen] = React.useState(false)
	const content = <div className="c-bar-popover">{children}</div>

	if (isMobile) {
		return (
			<>
				<BarButton
					label={label}
					mixed={mixed}
					aria-haspopup="dialog"
					aria-expanded={sheetOpen}
					onClick={() => setSheetOpen(true)}
				>
					{icon}
				</BarButton>
				<BottomSheet
					data-property-bar
					role="group"
					aria-label={label}
					header={label}
					showBackdrop
					snapPoint={sheetOpen ? 'half' : 'closed'}
					// Too low to be of use at `peek`
					onSnapChange={(point) => setSheetOpen(point === 'half' || point === 'full')}
				>
					{content}
				</BottomSheet>
			</>
		)
	}
	return (
		<Popover
			data-property-bar
			aria-label={label}
			placement="bottom"
			trigger={
				<BarButton label={label} mixed={mixed}>
					{icon}
				</BarButton>
			}
		>
			{content}
		</Popover>
	)
}

interface SwatchProps {
	palette: Palette
	/** `undefined` = mixed */
	value?: ColorPickerValue
	/** Drawn instead of the value */
	gradient?: Gradient
	/** For strokes: a frame instead of a filled box */
	outline?: boolean
	dashed?: boolean
}

function Swatch({ palette, value, gradient, outline, dashed }: SwatchProps) {
	let color = value
	let shownGradient = gradient
	if (isPaletteRef(color)) {
		const resolved = resolvePaletteRef(palette, expandPaletteRef(color))
		shownGradient ??= resolved.gradient
		color = resolved.color
	}
	const isNone = value === 'none' && !gradient
	return (
		<span
			className={mergeClasses(
				'c-bar-swatch',
				outline && 'outline',
				dashed && 'dashed',
				isNone && 'none',
				value === undefined && 'mixed'
			)}
			style={
				{
					'--swatch-color': isNone ? undefined : color,
					backgroundImage:
						shownGradient && !outline ? gradientToCSS(shownGradient) : undefined
				} as React.CSSProperties
			}
		>
			{isNone && <IcNone />}
		</span>
	)
}

/**
 * Only enters gradient mode, whose picker is in the panel: without `canvasMode` it is not shown here.
 * The bar has no such slot in the mode, which closes the popover.
 */
export function FillSlot({ onEnterMode, ...props }: SelectionProps & CanvasModeProps) {
	const { t } = useTranslation()
	const { fill } = useAppearance(props)
	return (
		<BarPopover
			label={t('Fill')}
			mixed={fill.value === undefined}
			icon={<Swatch palette={fill.palette} value={fill.value} gradient={fill.gradient} />}
		>
			<FillControl {...fill} onEnterMode={onEnterMode} />
		</BarPopover>
	)
}

export function StrokeSlot(props: SelectionProps) {
	const { t } = useTranslation()
	const { stroke } = useAppearance(props)
	return (
		<BarPopover
			label={t('Stroke')}
			mixed={stroke.color === undefined}
			icon={
				<Swatch
					palette={stroke.palette}
					value={stroke.color}
					outline
					dashed={!!stroke.dash}
				/>
			}
		>
			<StrokeControl {...stroke} />
		</BarPopover>
	)
}

const arrowType = (object: PrezilloObject, side: 'startArrow' | 'endArrow') =>
	object.type === 'line' || object.type === 'connector' ? (object[side]?.type ?? 'none') : 'none'

export function ArrowsSlot(props: SelectionProps) {
	const { t } = useTranslation()
	const start = unmixed(commonValue(props.objects, (object) => arrowType(object, 'startArrow')))
	const end = unmixed(commonValue(props.objects, (object) => arrowType(object, 'endArrow')))
	const StartIcon = ARROW_ICONS.start[start ?? 'none']
	const EndIcon = ARROW_ICONS.end[end ?? 'none']
	return (
		<BarPopover
			label={t('Arrows')}
			mixed={start === undefined || end === undefined}
			icon={
				<>
					<StartIcon />
					<EndIcon />
				</>
			}
		>
			<LineFields {...props} />
		</BarPopover>
	)
}

export function ArrangeSlot(props: SelectionProps) {
	const { t } = useTranslation()
	return (
		<BarPopover
			label={t('Align and distribute')}
			icon={
				// Two objects at a guide line
				<svg viewBox="0 0 20 20" width="1em" height="1em" aria-hidden>
					<path d="M2 2h1.5v16H2zM5 5h12v4H5zM5 11h7v4H5z" fill="currentColor" />
				</svg>
			}
		>
			<AlignDistributeRow {...props} />
		</BarPopover>
	)
}

export type TextSlotProps = SelectionProps &
	Pick<TextStyleSectionProps, 'quillRef' | 'editingTextId'>

export function FontSlot({ quillRef, editingTextId, ...props }: TextSlotProps) {
	const { t } = useTranslation()
	const text = useTextStyleEdit(props)
	const fontFamily = unmixed(commonValue(text.styles, (style) => style.fontFamily))
	const fontSize = unmixed(commonValue(text.styles, (style) => style.fontSize))
	const isEditing = props.objects.some(({ id }) => id === editingTextId)
	return (
		<BarPopover
			label={t('Font')}
			mixed={fontFamily === undefined || fontSize === undefined}
			icon={
				<>
					<span style={{ fontFamily }}>Aa</span>
					{fontSize ?? '–'}
				</>
			}
		>
			<FontControl {...text} />
			<FontSizeControl {...text} />
			<FormatButtons {...props} quillRef={quillRef} editingTextId={editingTextId} />
			{/* While editing, the format buttons have the lists of the selected text */}
			{!isEditing && <BulletGrid {...text} />}
		</BarPopover>
	)
}

export function AlignSlot(props: SelectionProps) {
	const { t } = useTranslation()
	const text = useTextStyleEdit(props)
	const align = unmixed(commonValue(text.styles, (style) => style.textAlign))
	const Icon = TEXT_ALIGN_ICONS[align ?? 'left']
	return (
		<BarPopover label={t('Align')} mixed={align === undefined} icon={<Icon />}>
			<TextAlignControl {...text} />
			<VerticalAlignControl {...text} />
		</BarPopover>
	)
}

export function TextColorSlot(props: SelectionProps) {
	const { t } = useTranslation()
	const { textColor } = useAppearance(props)
	const mixed = textColor.value === undefined
	return (
		<BarPopover
			label={t('Color')}
			mixed={mixed}
			icon={<Swatch palette={textColor.palette} value={textColor.value} />}
		>
			<PaletteColorPicker className={mixed ? 'c-color-mixed' : undefined} {...textColor} />
		</BarPopover>
	)
}

/** What the ⋯ menu needs from the app */
export interface BarCommands {
	/** The z-order commands get the ids to move: the selected objects that are not locked */
	onBringToFront: (ids: ObjectId[]) => void
	onBringForward: (ids: ObjectId[]) => void
	onSendBackward: (ids: ObjectId[]) => void
	onSendToBack: (ids: ObjectId[]) => void
	/** Duplicates the selection, locked objects too */
	onDuplicate: () => void
	/** Deletes the selection; has to skip locked objects */
	onDelete: () => void
	/** Opens the side panel, or its sheet on mobile */
	onOpenPanel: () => void
}

/** `objects` are all the selected ones here, locked ones too */
export interface MoreSlotProps
	extends SelectionProps,
		Pick<CanvasModeProps, 'onEnterMode' | 'stepActive'> {
	commands: BarCommands
	onCropImage?: (id: ObjectId) => void
}

/** The ⋯ menu. `Menu` turns into an action sheet on touch devices and narrow screens */
export function MoreSlot({
	commands,
	onEnterMode,
	stepActive,
	onCropImage,
	...props
}: MoreSlotProps) {
	const { doc, objects } = props
	const { t } = useTranslation()
	const { reportLocked } = useSelectionEdit(props)
	const { locked, layerLocked, toggleLock } = useSelectionLock(props)

	const slideOnly = stepActive ? t('Edit on Slide') : undefined
	const unlockedIds = objects.map(({ id }) => id).filter((id) => !isLocked(doc, id))

	function reorder(command: (ids: ObjectId[]) => void) {
		command(unlockedIds)
		reportLocked()
	}

	return (
		<Menu
			data-property-bar
			aria-label={t('More')}
			placement="bottom"
			trigger={
				<BarButton label={t('More')}>
					<IcMore />
				</BarButton>
			}
		>
			<MenuItem
				icon={<IcBringToFront />}
				label={t('Bring to front')}
				disabled={locked}
				onClick={() => reorder(commands.onBringToFront)}
			/>
			<MenuItem
				icon={<IcBringForward />}
				label={t('Bring forward')}
				disabled={locked}
				onClick={() => reorder(commands.onBringForward)}
			/>
			<MenuItem
				icon={<IcSendBackward />}
				label={t('Send backward')}
				disabled={locked}
				onClick={() => reorder(commands.onSendBackward)}
			/>
			<MenuItem
				icon={<IcSendToBack />}
				label={t('Send to back')}
				disabled={locked}
				onClick={() => reorder(commands.onSendToBack)}
			/>
			<MenuDivider />
			{onEnterMode && (
				<MenuItem
					icon={<IcGridView />}
					label={t('Edit pivot')}
					description={slideOnly}
					disabled={stepActive}
					onClick={() => onEnterMode('pivot', objects[0].id as ObjectId)}
				/>
			)}
			{onEnterMode && onCropImage && objects[0].type === 'image' && (
				<MenuItem
					icon={<IcCropRect />}
					label={t('Crop')}
					description={slideOnly}
					disabled={stepActive}
					onClick={() => onCropImage(objects[0].id as ObjectId)}
				/>
			)}
			<MenuItem
				icon={<IcDuplicate />}
				label={t('Duplicate')}
				onClick={commands.onDuplicate}
			/>
			<MenuItem
				icon={locked ? <IcUnlocked /> : <IcLocked />}
				label={locked ? t('Unlock') : t('Lock')}
				description={
					layerLocked
						? t('Its layer is locked. Unlock the layer in the Layers tab.')
						: undefined
				}
				disabled={layerLocked}
				onClick={toggleLock}
			/>
			<MenuItem
				icon={<IcDelete />}
				label={t('Delete')}
				color="error"
				disabled={locked}
				onClick={commands.onDelete}
			/>
			<MenuDivider />
			<MenuItem
				icon={<IcSidebar />}
				label={t('Open in panel')}
				onClick={commands.onOpenPanel}
			/>
		</Menu>
	)
}

// vim: ts=4
