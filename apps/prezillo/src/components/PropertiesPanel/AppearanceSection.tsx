// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { DEFAULT_LINEAR_GRADIENT, type Gradient, GradientPicker } from '@cloudillo/canvas-tools'
import {
	Button,
	NumberInput,
	PropertySection,
	Segmented,
	SegmentedItem,
	Slider
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type * as Y from 'yjs'

import type { ObjectId, Palette, PrezilloObject, ShapeStyle, YPrezilloDocument } from '../../crdt'
import {
	compactBackgroundGradient,
	expandOwnGradient,
	isInstance,
	NO_SHADOW,
	resolveShapeStyle,
	resolveTextStyle,
	unlockIfLocked,
	updateObjectOpacity,
	updateObjectShapeStyle,
	updateObjectTextStyle
} from '../../crdt'
import { usePaletteValue } from '../../hooks'
import { useEdit } from '../../hooks/useEdit'
import { commonValue, MIXED, type SelectionProps, unmixed, useSelectionEdit } from './common-value'
import { InheritMarker } from './InheritMarker'
import {
	type ColorPickerValue,
	PaletteColorPicker,
	type PaletteColorPickerProps
} from './PaletteColorPicker'
import type { CanvasModeProps } from './PrezilloPropertiesPanel'

/** Types whose fill and stroke mean nothing; a QR code has its own colours */
const NO_FILL_STROKE: PrezilloObject['type'][] = ['image', 'embed', 'document', 'qrcode']

/** Types drawn with a gradient fill */
const GRADIENT_FILL: PrezilloObject['type'][] = ['rect', 'ellipse', 'polygon', 'path', 'symbol']

/** Stored `sd` values. `pptx-style-mapper` maps them to `dash` and `sysDot`. */
const DASH_PRESETS = { solid: '', dashed: '8 4', dotted: '2 2' } as const
type DashPreset = keyof typeof DASH_PRESETS

/** [offsetX, offsetY, blur]; the colour is kept when switching */
const SHADOW_PRESETS = { soft: [0, 4, 12], hard: [4, 4, 0] } as const
type ShadowPreset = keyof typeof SHADOW_PRESETS

type ShadowValue = NonNullable<ShapeStyle['sh']>

/** The gradient of the object itself or inherited from its template, not one of the palette */
export function ownGradient(doc: YPrezilloDocument, id: ObjectId): Gradient | undefined {
	const stored = doc.o.get(id)
	const inherited =
		// An own plain fill replaces the template's gradient
		stored?.proto && stored.s?.f === undefined ? doc.o.get(stored.proto)?.s : undefined
	return expandOwnGradient(stored?.s) ?? expandOwnGradient(inherited)
}

/** Gives the object its own gradient; call it inside `edit`, with the merge key of the mode */
export function writeGradient(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	id: ObjectId,
	gradient: Gradient
) {
	const fg = compactBackgroundGradient(gradient)
	if (!fg?.gs) return
	unlockIfLocked(yDoc, doc, id, 'shapeStyle')
	// Older clients show the first stop
	updateObjectShapeStyle(yDoc, doc, id, { fg, f: fg.gs[0][0] })
}

/** The style of an object as stored, which may have palette references, and as shown */
function readStyle(doc: YPrezilloDocument, { id }: PrezilloObject) {
	const stored = doc.o.get(id)
	const proto = stored?.proto ? doc.o.get(stored.proto) : undefined
	const raw: ShapeStyle = { ...proto?.s, ...stored?.s }
	const resolved = stored && resolveShapeStyle(doc, stored)
	const shadow = resolved?.shadow
	return {
		fill: raw.f ?? resolved?.fill,
		gradient: ownGradient(doc, id),
		stroke: raw.s ?? resolved?.stroke,
		strokeWidth: resolved?.strokeWidth,
		dash: resolved?.strokeDasharray,
		shadow: shadow
			? ([
					shadow.offsetX,
					shadow.offsetY,
					shadow.blur,
					raw.sh?.[3] ?? shadow.color
				] satisfies ShadowValue)
			: null,
		textColor: stored?.ts?.fc ?? proto?.ts?.fc ?? (stored && resolveTextStyle(doc, stored).fill)
	}
}

/** Common colours and stroke of the objects, as props of the controls that edit them */
export function useAppearance(props: SelectionProps & Pick<CanvasModeProps, 'canvasMode'>) {
	const { doc, yDoc, objects, canvasMode } = props
	const edit = useEdit()
	const palette = usePaletteValue(doc)
	const { writeEach, overrideEach } = useSelectionEdit(props)
	const styles = objects.map((object) => readStyle(doc, object))
	const single = objects.length === 1 ? objects[0] : undefined
	const gradientMode =
		single && canvasMode?.kind === 'gradient' && canvasMode.id === single.id ? canvasMode : null

	function setShape(partial: (object: PrezilloObject) => Partial<ShapeStyle>, mergeKey?: string) {
		if (single && gradientMode) {
			// Cancel restores the whole shape style, so all of it belongs to the undo step of the mode
			edit(() => {
				unlockIfLocked(yDoc, doc, single.id, 'shapeStyle')
				updateObjectShapeStyle(yDoc, doc, single.id, partial(single))
			}, gradientMode.mergeKey)
			return
		}
		overrideEach(
			'shapeStyle',
			(object) => updateObjectShapeStyle(yDoc, doc, object.id, partial(object)),
			mergeKey
		)
	}

	const gradient = commonValue(styles, (style) => style.gradient)
	const gradientObject = single && GRADIENT_FILL.includes(single.type) ? single : undefined

	/** The first gradient: the one of the palette the object has, or one from its colour */
	function initGradient(id: ObjectId) {
		const stored = doc.o.get(id)
		if (!stored) return
		const { fill, fillGradient } = resolveShapeStyle(doc, stored)
		const [first, last] = DEFAULT_LINEAR_GRADIENT.stops ?? []
		writeGradient(
			yDoc,
			doc,
			id,
			fillGradient ?? {
				...DEFAULT_LINEAR_GRADIENT,
				stops: [fill === 'none' ? first : { ...first, color: fill }, last]
			}
		)
	}

	function changeGradient(next: Gradient) {
		if (!gradientMode || !gradient || gradient === MIXED) return
		const { id, mergeKey } = gradientMode
		const current = ownGradient(doc, id)
		if (!current) return
		// The picker can report a changed stop colour a second late, with the direction and centre from before:
		// the handle on the canvas may have changed them since
		const onlyStops = (['type', 'angle', 'centerX', 'centerY'] as const).every(
			(key) => next[key] === gradient[key]
		)
		const changed = onlyStops ? { ...current, stops: next.stops } : next
		edit(() => writeGradient(yDoc, doc, id, changed), mergeKey)
	}

	const fill: FillControlProps = {
		palette,
		value: gradient === MIXED ? undefined : unmixed(commonValue(styles, (style) => style.fill)),
		onChange: (f) => setShape(() => ({ f, fg: undefined })),
		gradientObjectId: gradientObject?.id,
		gradient: unmixed(gradient),
		initGradient,
		onGradientChange: changeGradient
	}
	const stroke: StrokeControlProps = {
		palette,
		color: unmixed(commonValue(styles, (style) => style.stroke)),
		width: unmixed(commonValue(styles, (style) => style.strokeWidth)),
		dash: unmixed(commonValue(styles, (style) => style.dash)),
		onColorChange: (s) => setShape(() => ({ s })),
		onWidthChange: (sw) => setShape(() => ({ sw }), 'strokeWidth'),
		// Without the key an instance would get the template's dash back
		onDashChange: (sd) =>
			setShape(({ id }) => ({ sd: sd || (isInstance(doc, id) ? '' : undefined) }))
	}
	const textColor: Pick<PaletteColorPickerProps, 'palette' | 'value' | 'onChange'> = {
		palette,
		value: unmixed(commonValue(styles, (style) => style.textColor)),
		// Per field: unlocking the whole text style would override every field
		onChange: (fc) => writeEach(({ id }) => updateObjectTextStyle(yDoc, doc, id, { fc }))
	}

	return { palette, styles, setShape, fill, stroke, textColor }
}

export interface AppearanceSectionProps extends SelectionProps, CanvasModeProps {}

/** Shows only what every object has */
export function AppearanceSection(props: AppearanceSectionProps) {
	const { doc, yDoc, objects, onEnterMode, canvasMode } = props
	const { t } = useTranslation()
	const { overrideEach, groupMarker, textMarker } = useSelectionEdit(props)
	const { palette, styles, setShape, fill, stroke, textColor } = useAppearance(props)

	const allText = objects.every(({ type }) => type === 'text' || type === 'statevar')
	const hasFillStroke = objects.every(
		({ type }) => type !== 'text' && type !== 'statevar' && !NO_FILL_STROKE.includes(type)
	)

	const opacity = commonValue(objects, (object) => Math.round(object.opacity * 100))
	const shapeMarker = <InheritMarker kind="appearance" {...groupMarker('shapeStyle')} />

	return (
		<PropertySection title={t('Appearance')} persistKey="appearance">
			<div className="c-property-row">
				<span className="c-property-group-label">{t('Opacity')}</span>
				<Slider
					className="flex-fill"
					aria-label={t('Opacity')}
					aria-valuetext={opacity === MIXED ? t('Mixed') : undefined}
					// The thumb has to be somewhere
					value={opacity === MIXED ? Math.round(objects[0].opacity * 100) : opacity}
					onChange={(evt) => {
						const value = Number(evt.target.value) / 100
						overrideEach(
							'opacity',
							({ id }) => updateObjectOpacity(yDoc, doc, id, value),
							'opacity'
						)
					}}
					min={0}
					max={100}
					format={(value) => (opacity === MIXED ? t('Mixed') : `${value}%`)}
				/>
				<InheritMarker kind="appearance" {...groupMarker('opacity')} />
			</div>

			{allText && (
				<>
					<RowLabel label={t('Color')} mixed={textColor.value === undefined}>
						<InheritMarker kind="appearance" {...textMarker('fc')} />
					</RowLabel>
					<PaletteColorPicker
						className={mixedColorClass(textColor.value)}
						{...textColor}
					/>
				</>
			)}

			{hasFillStroke && (
				<>
					<RowLabel label={t('Fill')} mixed={fill.value === undefined}>
						{shapeMarker}
					</RowLabel>
					<FillControl {...fill} onEnterMode={onEnterMode} canvasMode={canvasMode} />
					<RowLabel label={t('Stroke')} mixed={stroke.color === undefined} />
					<StrokeControl {...stroke} />
				</>
			)}

			<PropertySection title={t('Shadow')} defaultExpanded={false} persistKey="shadow">
				<ShadowControl
					palette={palette}
					shadows={styles.map((style) => style.shadow)}
					// The fill row already carries the marker of the shape style
					marker={hasFillStroke ? undefined : shapeMarker}
					onChange={(update, mergeKey) =>
						// Without the key an instance would get the template's shadow back
						setShape(
							(object) => ({
								sh:
									update(readStyle(doc, object).shadow) ??
									(isInstance(doc, object.id) ? NO_SHADOW : undefined)
							}),
							mergeKey
						)
					}
				/>
			</PropertySection>
		</PropertySection>
	)
}

/** A crossed swatch for objects of different colours */
const mixedColorClass = (value: ColorPickerValue | undefined) =>
	value === undefined ? 'c-color-mixed' : undefined

interface RowLabelProps {
	label: string
	/** The objects have different values */
	mixed?: boolean
	children?: React.ReactNode
}

function RowLabel({ label, mixed, children }: RowLabelProps) {
	const { t } = useTranslation()
	return (
		<div className="c-property-row mt-1">
			<span className="c-property-group-label flex-fill">
				{mixed ? `${label} · ${t('Mixed')}` : label}
			</span>
			{children}
		</div>
	)
}

/** Shows the gradient picker while `canvasMode` is the gradient mode of its object */
export interface FillControlProps extends CanvasModeProps {
	palette: Palette
	/** Stored colour: hex, palette reference or 'none'; `undefined` = mixed */
	value?: ColorPickerValue
	onChange: (value: ColorPickerValue) => void
	/** The only selected object, if it can have its own gradient */
	gradientObjectId?: ObjectId
	/** Its own or inherited gradient */
	gradient?: Gradient
	/** The first write of gradient mode; has no `edit` of its own */
	initGradient: (id: ObjectId) => void
	/** Fires continuously; only in gradient mode */
	onGradientChange: (gradient: Gradient) => void
}

export function FillControl({
	palette,
	value,
	onChange,
	gradientObjectId: id,
	gradient,
	initGradient,
	onGradientChange,
	onEnterMode,
	canvasMode
}: FillControlProps) {
	const { t } = useTranslation()
	const inMode = !!id && canvasMode?.kind === 'gradient' && canvasMode.id === id

	return (
		<>
			<PaletteColorPicker
				className={mixedColorClass(value)}
				value={value}
				onChange={onChange}
				palette={palette}
				showGradients
				showTransparent
			/>
			{inMode && gradient && (
				<GradientPicker
					value={gradient}
					onChange={onGradientChange}
					// Written too: a colour still pending in the picker is lost when the mode ends
					onPreview={onGradientChange}
				/>
			)}
			{!inMode && id && onEnterMode && (
				<Button
					size="sm"
					onClick={() =>
						onEnterMode('gradient', id, gradient ? undefined : () => initGradient(id))
					}
				>
					{gradient ? t('Edit gradient') : t('Custom gradient')}
				</Button>
			)}
		</>
	)
}

export interface StrokeControlProps {
	palette: Palette
	/** Stored colour: hex, palette reference or 'none', which hides width and dash. Here and in the
	 * next two `undefined` = mixed */
	color?: ColorPickerValue
	width?: number
	/** Stored `sd`; '' = solid */
	dash?: string
	onColorChange: (value: ColorPickerValue) => void
	/** Fires continuously: use a merge key */
	onWidthChange: (value: number) => void
	/** '' = solid: store it on a template instance, delete the key on any other object */
	onDashChange: (value: string) => void
}

export function StrokeControl({
	palette,
	color,
	width,
	dash,
	onColorChange,
	onWidthChange,
	onDashChange
}: StrokeControlProps) {
	const { t } = useTranslation()
	const presets = Object.keys(DASH_PRESETS) as DashPreset[]

	return (
		<>
			<PaletteColorPicker
				className={mixedColorClass(color)}
				value={color}
				onChange={onColorChange}
				palette={palette}
				showTransparent
			/>
			{color !== 'none' && (
				<div className="c-property-row">
					<NumberInput
						prefix={t('Width')}
						aria-label={t('Stroke width')}
						value={width}
						placeholder={width === undefined ? t('Mixed') : undefined}
						onChange={onWidthChange}
						min={0}
						max={50}
					/>
					<Segmented
						size="sm"
						aria-label={t('Dash style')}
						value={presets.find((preset) => DASH_PRESETS[preset] === dash)}
						onChange={(preset) => onDashChange(DASH_PRESETS[preset as DashPreset])}
					>
						<SegmentedItem value="solid" icon={SolidIcon} label={t('Solid line')} />
						<SegmentedItem value="dashed" icon={DashedIcon} label={t('Dashed line')} />
						<SegmentedItem value="dotted" icon={DottedIcon} label={t('Dotted line')} />
					</Segmented>
				</div>
			)}
		</>
	)
}

function dashIcon(dasharray?: string) {
	// biome-ignore lint/correctness/noComponentHookFactories: called only at module level, below
	return function DashIcon(props: React.SVGAttributes<SVGElement>) {
		return (
			<svg viewBox="0 0 20 20" width="1em" height="1em" aria-hidden {...props}>
				<path
					d="M1 10H19"
					stroke="currentColor"
					strokeWidth={2}
					strokeDasharray={dasharray}
				/>
			</svg>
		)
	}
}

const SolidIcon = dashIcon()
const DashedIcon = dashIcon('5 1.5')
const DottedIcon = dashIcon('2 2')

interface ShadowControlProps {
	palette: Palette
	/** The shadow of each object, its colour as stored; `null` = none */
	shadows: (ShadowValue | null)[]
	marker?: React.ReactNode
	/** `update` gives the new shadow of an object from its current one */
	onChange: (
		update: (shadow: ShadowValue | null) => ShadowValue | null,
		mergeKey?: string
	) => void
}

function ShadowControl({ palette, shadows, marker, onChange }: ShadowControlProps) {
	const { t } = useTranslation()
	const presets = Object.keys(SHADOW_PRESETS) as ShadowPreset[]
	const preset = commonValue(shadows, (shadow) =>
		shadow
			? presets.find((name) => SHADOW_PRESETS[name].every((value, i) => shadow[i] === value))
			: 'none'
	)

	const x = unmixed(commonValue(shadows, (shadow) => shadow?.[0]))
	const y = unmixed(commonValue(shadows, (shadow) => shadow?.[1]))
	const blur = unmixed(commonValue(shadows, (shadow) => shadow?.[2]))
	const color = unmixed(commonValue(shadows, (shadow) => shadow?.[3]))
	const placeholder = (value: number | undefined) =>
		value === undefined ? t('Mixed') : undefined

	/** Changes one part; each object keeps its other ones */
	function set(part: { x?: number; y?: number; blur?: number; color?: ColorPickerValue }) {
		onChange(
			(shadow) =>
				shadow && [
					part.x ?? shadow[0],
					part.y ?? shadow[1],
					part.blur ?? shadow[2],
					part.color ?? shadow[3]
				],
			part.color === undefined ? `shadow:${Object.keys(part)}` : undefined
		)
	}

	return (
		<>
			<div className="c-property-row">
				<Segmented
					size="sm"
					fill
					className="flex-fill"
					aria-label={t('Shadow')}
					value={unmixed(preset)}
					onChange={(name) =>
						onChange((shadow) =>
							name === 'none'
								? null
								: [
										...SHADOW_PRESETS[name as ShadowPreset],
										shadow?.[3] ?? '#000000'
									]
						)
					}
				>
					<SegmentedItem value="none">{t('None')}</SegmentedItem>
					<SegmentedItem value="soft">{t('Soft')}</SegmentedItem>
					<SegmentedItem value="hard">{t('Hard')}</SegmentedItem>
				</Segmented>
				{marker}
			</div>
			{shadows.every((shadow) => shadow !== null) && (
				<>
					<div className="c-property-row">
						<NumberInput
							prefix="X"
							aria-label={t('Shadow X offset')}
							value={x}
							placeholder={placeholder(x)}
							onChange={(value) => set({ x: value })}
						/>
						<NumberInput
							prefix="Y"
							aria-label={t('Shadow Y offset')}
							value={y}
							placeholder={placeholder(y)}
							onChange={(value) => set({ y: value })}
						/>
						<NumberInput
							prefix={t('Blur')}
							value={blur}
							placeholder={placeholder(blur)}
							aria-label={t('Shadow blur')}
							onChange={(value) => set({ blur: value })}
							min={0}
						/>
					</div>
					<PaletteColorPicker
						className={mixedColorClass(color)}
						value={color}
						onChange={(value) => set({ color: value })}
						palette={palette}
					/>
				</>
			)}
		</>
	)
}

// vim: ts=4
