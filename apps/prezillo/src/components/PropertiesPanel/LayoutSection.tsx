// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	Button,
	IcGridView,
	IcLink,
	IcUnlink,
	NumberInput,
	Popover,
	PropertySection,
	Toggle
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type * as Y from 'yjs'

import type { Bounds, ObjectId, PrezilloObject, YPrezilloDocument } from '../../crdt'
import {
	getAbsoluteBounds,
	moveGroup,
	resetChangesSlide,
	resizeObject,
	rotateEach,
	scaleGroup,
	selectionBox,
	updateObject,
	updateObjectPivot,
	updateObjectPosition,
	updateObjectRotation
} from '../../crdt'
import { useLockableProperty } from '../../hooks'
import { useEdit } from '../../hooks/useEdit'
import { AlignDistributeRow } from './AlignDistributeRow'
import {
	commonValue,
	MIXED,
	parseNumber,
	type SelectionProps,
	unmixed,
	useSelectionEdit
} from './common-value'
import { InheritMarker } from './InheritMarker'
import type { CanvasModeProps } from './PrezilloPropertiesPanel'

export interface LayoutSectionProps extends SelectionProps, CanvasModeProps {}

/** Position, size and rotation: of one object, or of the box around several */
export function LayoutSection(props: LayoutSectionProps) {
	const { doc, yDoc, objects, onEnterMode, canvasMode, stepActive } = props
	const { t } = useTranslation()
	// Keyed: the aspect lock and half-typed values belong to the selection
	const key = objects.map(({ id }) => id).join()

	return (
		<PropertySection title={t('Layout')} persistKey="layout">
			{objects.length === 1 ? (
				<ObjectLayout
					key={key}
					doc={doc}
					yDoc={yDoc}
					object={objects[0]}
					onEnterMode={onEnterMode}
					canvasMode={canvasMode}
					stepActive={stepActive}
				/>
			) : (
				<GroupLayout key={key} {...props} />
			)}
			<PinRow {...props} />
		</PropertySection>
	)
}

/** A pinned object ignores the camera of the steps */
function PinRow(props: SelectionProps) {
	const { doc, yDoc, objects } = props
	const { t } = useTranslation()
	const { overrideEach, groupMarker } = useSelectionEdit(props)
	const pinned = commonValue(objects, (object) => !!object.pinned)

	return (
		<div className="c-property-row">
			<Toggle
				className="flex-fill"
				label={
					pinned === MIXED ? `${t('Pin to screen')} · ${t('Mixed')}` : t('Pin to screen')
				}
				checked={pinned === true}
				onChange={(evt) => {
					const next = evt.target.checked
					overrideEach('pin', ({ id }) => updateObject(yDoc, doc, id, { pinned: next }))
				}}
			/>
			<InheritMarker kind="appearance" {...groupMarker('pin')} />
		</div>
	)
}

/** Skips the objects whose geometry is locked, so the box may not reach the typed value */
function GroupLayout(props: LayoutSectionProps) {
	const { doc, yDoc, objects } = props
	const { t } = useTranslation()
	const { arrange } = useSelectionEdit(props)
	const [aspectLocked, setAspectLocked] = React.useState(false)

	const ids = objects.map(({ id }) => id)
	const box = selectionBox(doc, ids)
	const rotation = commonValue(objects, (object) => Math.round(object.rotation))

	// Relative to the page, as for a single object; absolute if the objects are on different pages
	const origin = unmixed(
		commonValue(objects, ({ id, x, y }) => {
			const bounds = getAbsoluteBounds(doc, id)
			return { x: Math.round((bounds?.x ?? x) - x), y: Math.round((bounds?.y ?? y) - y) }
		})
	) ?? { x: 0, y: 0 }

	function resize(side: 'width' | 'height', value: number) {
		arrange(() => {
			// The ops need the current box
			const current = selectionBox(doc, ids)
			if (!current) return { skipped: { template: 0, locked: 0 } }
			let { width, height } = current
			const scale = value / current[side]
			if (side === 'width' || aspectLocked) width *= scale
			if (side === 'height' || aspectLocked) height *= scale
			return scaleGroup(yDoc, doc, ids, current, width, height)
		}, side)
	}

	return (
		<>
			{/* `parse` commits once: with skipped objects in the box, committing 3, 30 and 300 while
			typing "300" would not end where 300 alone does */}
			{box && (
				<>
					<div className="c-property-row">
						<NumberInput
							prefix="X"
							aria-label={t('X position')}
							value={Math.round(box.x - origin.x)}
							parse={parseNumber}
							onChange={(x) =>
								arrange(
									() => moveGroup(yDoc, doc, ids, x + origin.x - box.x, 0),
									'x'
								)
							}
						/>
						<NumberInput
							prefix="Y"
							aria-label={t('Y position')}
							value={Math.round(box.y - origin.y)}
							parse={parseNumber}
							onChange={(y) =>
								arrange(
									() => moveGroup(yDoc, doc, ids, 0, y + origin.y - box.y),
									'y'
								)
							}
						/>
					</div>
					<div className="c-property-row">
						<NumberInput
							prefix="W"
							aria-label={t('Width')}
							value={Math.round(box.width)}
							parse={parseNumber}
							onChange={(width) => resize('width', width)}
							min={1}
							// Vertical lines have no width to scale
							disabled={box.width === 0}
						/>
						<NumberInput
							prefix="H"
							aria-label={t('Height')}
							value={Math.round(box.height)}
							parse={parseNumber}
							onChange={(height) => resize('height', height)}
							min={1}
							disabled={box.height === 0}
						/>
						<Button
							variant="ghost"
							size="xs"
							icon={aspectLocked ? <IcLink /> : <IcUnlink />}
							aria-label={t('Keep aspect ratio')}
							pressed={aspectLocked}
							onClick={() => setAspectLocked(!aspectLocked)}
						/>
					</div>
				</>
			)}
			<div className="c-property-row">
				<NumberInput
					prefix="↻"
					suffix="°"
					aria-label={t('Rotation')}
					value={unmixed(rotation)}
					placeholder={rotation === MIXED ? t('Mixed') : undefined}
					parse={parseNumber}
					onChange={(angle) =>
						arrange(() => rotateEach(yDoc, doc, ids, angle), 'rotation')
					}
					min={0}
					max={360}
				/>
			</div>
			<AlignDistributeRow {...props} />
		</>
	)
}

interface ObjectLayoutProps extends CanvasModeProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	object: PrezilloObject
}

function ObjectLayout({
	doc,
	yDoc,
	object,
	onEnterMode,
	canvasMode,
	stepActive
}: ObjectLayoutProps) {
	const { t } = useTranslation()
	const edit = useEdit()
	const objectId = object.id as ObjectId

	const position = useLockableProperty(yDoc, doc, objectId, 'position')
	const size = useLockableProperty(yDoc, doc, objectId, 'size')
	const rotation = useLockableProperty(yDoc, doc, objectId, 'rotation')
	const pivot = useLockableProperty(yDoc, doc, objectId, 'pivot')
	const pivotMode = canvasMode?.kind === 'pivot' ? canvasMode : null

	const [aspectLocked, setAspectLocked] = React.useState(false)
	// The size when a W/H input got focus. Every keystroke commits, so taking the ratio from the
	// current size would lose it while typing: 3 of "300" already rounds the other side down.
	const aspectBase = React.useRef({ width: object.width, height: object.height })
	function captureAspect() {
		aspectBase.current = { width: object.width, height: object.height }
	}

	function resize(side: 'width' | 'height', value: number) {
		if (size.isDisabled) return
		const bounds: Partial<Bounds> = { [side]: Math.max(1, value) }
		const { width, height } = aspectBase.current
		// A horizontal or vertical line has no ratio
		if (aspectLocked && width > 0 && height > 0) {
			if (side === 'width') bounds.height = Math.max(1, (value * height) / width)
			else bounds.width = Math.max(1, (value * width) / height)
		}
		edit(() => resizeObject(yDoc, doc, objectId, bounds), `${objectId}:${side}`)
	}

	function move(x: number, y: number, mergeKey: string) {
		if (position.isDisabled) return
		edit(() => updateObjectPosition(yDoc, doc, objectId, x, y), mergeKey)
	}

	function rotate(value: number) {
		if (rotation.isDisabled) return
		edit(() => updateObjectRotation(yDoc, doc, objectId, value), `${objectId}:rotation`)
	}

	// Vertical lines have no width to scale, horizontal ones no height
	const isLine = object.type === 'line'

	return (
		<>
			<div className="c-property-row">
				<NumberInput
					prefix="X"
					aria-label={t('X position')}
					value={Math.round(object.x)}
					onChange={(x) => move(x, object.y, `${objectId}:x`)}
					disabled={position.isDisabled}
				/>
				<NumberInput
					prefix="Y"
					aria-label={t('Y position')}
					value={Math.round(object.y)}
					onChange={(y) => move(object.x, y, `${objectId}:y`)}
					disabled={position.isDisabled}
				/>
				<InheritMarker
					kind="geometry"
					isInstance={position.isInstance}
					isLocked={position.isLocked}
					onUnlock={position.handleUnlock}
					onReset={position.handleReset}
				/>
			</div>

			<div className="c-property-row">
				<NumberInput
					prefix="W"
					aria-label={t('Width')}
					value={Math.round(object.width)}
					onChange={(width) => resize('width', width)}
					onFocus={captureAspect}
					min={1}
					disabled={size.isDisabled || (isLine && object.width === 0)}
				/>
				<NumberInput
					prefix="H"
					aria-label={t('Height')}
					value={Math.round(object.height)}
					onChange={(height) => resize('height', height)}
					onFocus={captureAspect}
					min={1}
					disabled={size.isDisabled || (isLine && object.height === 0)}
				/>
				<Button
					variant="ghost"
					size="xs"
					icon={aspectLocked ? <IcLink /> : <IcUnlink />}
					aria-label={t('Keep aspect ratio')}
					pressed={aspectLocked}
					disabled={size.isDisabled}
					onClick={() => setAspectLocked(!aspectLocked)}
				/>
				<InheritMarker
					kind="geometry"
					// The reset would change the crop
					isInstance={
						size.isInstance &&
						(size.isLocked || !(stepActive && resetChangesSlide(doc, objectId, 'size')))
					}
					isLocked={size.isLocked}
					onUnlock={size.handleUnlock}
					onReset={size.handleReset}
				/>
			</div>

			<div className="c-property-row">
				<NumberInput
					prefix="↻"
					suffix="°"
					aria-label={t('Rotation')}
					value={Math.round(object.rotation)}
					onChange={rotate}
					min={0}
					max={360}
					disabled={rotation.isDisabled}
				/>
				<InheritMarker
					kind="geometry"
					isInstance={rotation.isInstance}
					isLocked={rotation.isLocked}
					onUnlock={rotation.handleUnlock}
					onReset={rotation.handleReset}
				/>
				<PivotPopover
					x={object.pivotX}
					y={object.pivotY}
					// Changing the pivot of a rotated object also moves it
					disabledReason={
						stepActive
							? t('Edit on Slide')
							: object.rotation !== 0 && position.isDisabled
								? t('Unlock the position to change the pivot of a rotated object.')
								: undefined
					}
					onChange={(x, y, mergeKey) => {
						// The popover can be open when the step is selected
						if (stepActive) return
						const write = () => updateObjectPivot(yDoc, doc, objectId, x, y)
						// Part of the undo step of the mode
						if (pivotMode) edit(write, pivotMode.mergeKey)
						else pivot.editUnlocking(write, mergeKey && `${objectId}:${mergeKey}`)
					}}
					onEditOnCanvas={
						onEnterMode && !pivotMode && !stepActive
							? () => onEnterMode('pivot', objectId)
							: undefined
					}
				/>
				<InheritMarker
					kind="appearance"
					// The reset would change the pivot
					isInstance={pivot.isInstance && (pivot.isLocked || !stepActive)}
					isLocked={pivot.isLocked}
					onReset={pivot.handleReset}
				/>
			</div>
		</>
	)
}

const PIVOT_STOPS = [0, 0.5, 1]

interface PivotPopoverProps {
	x: number
	y: number
	disabledReason?: string
	onChange: (x: number, y: number, mergeKey?: string) => void
	/** Enters pivot mode; without it there is no button for it */
	onEditOnCanvas?: () => void
}

function PivotPopover({ x, y, disabledReason, onChange, onEditOnCanvas }: PivotPopoverProps) {
	const { t } = useTranslation()
	const [open, setOpen] = React.useState(false)
	const [showCustom, setShowCustom] = React.useState(false)
	const isPreset = PIVOT_STOPS.includes(x) && PIVOT_STOPS.includes(y)
	const labels = [
		[t('Top left'), t('Top'), t('Top right')],
		[t('Left'), t('Center'), t('Right')],
		[t('Bottom left'), t('Bottom'), t('Bottom right')]
	]

	return (
		<Popover
			aria-label={t('Pivot')}
			placement="bottom-end"
			open={open}
			onOpenChange={setOpen}
			trigger={
				<Button
					variant="ghost"
					size="xs"
					icon={<IcGridView />}
					disabledReason={disabledReason}
				>
					{t('Pivot')}
				</Button>
			}
		>
			<div className="c-pivot-popover">
				<div className="c-pivot-grid">
					{PIVOT_STOPS.map((py, row) =>
						PIVOT_STOPS.map((px, col) => (
							<button
								key={`${px}:${py}`}
								type="button"
								className="c-pivot-grid-cell"
								aria-label={labels[row][col]}
								title={labels[row][col]}
								aria-pressed={px === x && py === y}
								onClick={() => onChange(px, py)}
							/>
						))
					)}
				</div>
				{showCustom || !isPreset ? (
					<div className="c-property-row">
						<NumberInput
							prefix="X"
							suffix="%"
							aria-label={t('Pivot X')}
							value={Math.round(x * 100)}
							onChange={(value) => onChange(value / 100, y, 'pivotX')}
							min={0}
							max={100}
						/>
						<NumberInput
							prefix="Y"
							suffix="%"
							aria-label={t('Pivot Y')}
							value={Math.round(y * 100)}
							onChange={(value) => onChange(x, value / 100, 'pivotY')}
							min={0}
							max={100}
						/>
					</div>
				) : (
					<Button variant="link" size="xs" onClick={() => setShowCustom(true)}>
						{t('Custom')}
					</Button>
				)}
				{onEditOnCanvas && (
					<Button
						variant="link"
						size="xs"
						onClick={() => {
							setOpen(false)
							onEditOnCanvas()
						}}
					>
						{t('Edit on canvas')}
					</Button>
				)}
			</div>
		</Popover>
	)
}

// vim: ts=4
