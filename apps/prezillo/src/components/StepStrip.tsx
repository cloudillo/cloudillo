// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Steps of the active slide under the canvas: *Slide*, a card per step that says what it does, with a
 * mark before it for how it starts, and "+"; or only an *Animate* button while there are none. The
 * controls of the selected step are at the right and do not scroll.
 *
 * Slide and cards are one Tab stop: ←/→/Home/End move focus and select. Editors also get drag
 * reorder, a menu (right click, Shift+F10 / Menu key, "⋯"), Alt+←/→ to move, Delete and Ctrl+D.
 * Nothing here may change its size or place when another step is selected.
 */

import {
	Button,
	IcAdd,
	IcCamera,
	IcDelete,
	IcDuplicate,
	IcMore,
	IcNext,
	IcPrev,
	IcTime,
	isContextMenuKey,
	isKeyboardContextMenu,
	Menu,
	MenuDivider,
	MenuItem,
	SortableList,
	useDialog
} from '@cloudillo/react'
import type { TFunction } from 'i18next'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { unionAllBounds } from 'react-svg-canvas'

import { type CameraPlace, clampZoom, fitCamera } from '../animation/camera'
import { stepDuration } from '../animation/duration'
import { effectBounds } from '../animation/keyframes'
import {
	cameraKey,
	createStep,
	deleteStep,
	duplicateStep,
	getCameraAt,
	getEntries,
	getObject,
	type getSteps,
	MAX_MS,
	moveStep,
	type ObjectId,
	type PrezilloObject,
	type StoredCamera,
	type StoredStep,
	setCamera,
	updateEntry,
	updateStep,
	type ViewId,
	type ViewNode,
	type YPrezilloDocument
} from '../crdt'
import type { UsePrezilloDocumentResult } from '../hooks/usePrezilloDocument'
import { IcPlay } from '../icons'
import { objectLabel } from './ObjectShape'
import { effectName } from './PropertiesPanel/AnimationSection'

export interface StepStripProps {
	prezillo: Pick<UsePrezilloDocumentResult, 'yDoc' | 'baseDoc' | 'edit' | 'activeStepId'>
	viewId: ViewId
	/** `getSteps` of the slide */
	steps: ReturnType<typeof getSteps>
	/** null = *Slide* */
	onSelectStep: (id: string | null) => void
	/** Plays from this step to the last one */
	onPlayFrom: (id: string) => void
	/** Selecting and playing only; nothing at all without steps */
	readOnly?: boolean
	/** Controls at the right, before "⋯", shown while the slide has steps */
	children?: React.ReactNode
}

interface MenuState {
	stepId: string
	/** Right click */
	position?: { x: number; y: number }
	/** Keyboard, "⋯" or a start mark: refocused on close */
	anchor?: HTMLElement
	/** Of a start mark: only how the step starts */
	startOnly?: boolean
}

/** What a step does. `text` begins with the actions, as a long one is cut off at the end. */
function stepSummary(t: TFunction, doc: YPrezilloDocument, stepId: string) {
	const { changes, effects, camera } = getEntries(doc, stepId)
	const actions = new Set<string>()
	const labels: string[] = []
	const details: string[] = []
	for (const id of new Set([...effects.keys(), ...changes.keys()])) {
		const object = getObject(doc, id as ObjectId)
		if (!object) continue
		const own = new Set((effects.get(id) ?? []).map(({ effect }) => effectName(t, effect)))
		if (changes.has(id)) own.add(t('Change'))
		for (const action of own) actions.add(action)
		// A text can have several lines
		const label = objectLabel(t, doc, object).replace(/\s+/g, ' ')
		labels.push(label)
		details.push(`${label}: ${[...own].join(', ')}`)
	}
	if (camera) details.push(t('Camera'))

	const what = labels.length > 1 ? t('{{count}} objects', { count: labels.length }) : labels[0]
	const nothing = camera ? t('Camera') : t('Empty')
	return {
		text: what ? `${[...actions].join(', ')} · ${what}` : nothing,
		camera: !!camera,
		details: details.join('\n')
	}
}

/** `label` is short; `name` is for screen readers */
function stepStart(t: TFunction, { auto, w }: StoredStep) {
	if (!auto) return { label: t('Click'), name: t('Click') }
	if (!w) return { label: t('Auto'), name: t('Auto') }
	const wait = `+${t('{{n, number}} s', { n: w / 1000 })}`
	return { icon: <IcTime />, label: wait, name: `${t('Auto')} ${wait}` }
}

export function StepStrip({
	prezillo,
	viewId,
	steps,
	onSelectStep,
	onPlayFrom,
	readOnly,
	children
}: StepStripProps) {
	const { t } = useTranslation()
	const dialog = useDialog()
	const { yDoc, baseDoc, edit, activeStepId } = prezillo
	const rootRef = React.useRef<HTMLDivElement>(null)
	const [menu, setMenu] = React.useState<MenuState>()
	// Step to focus once it is rendered; '' is *Slide*, or *Animate* once the last step is gone
	const pendingFocusRef = React.useRef<string | null>(null)

	const buttonOf = (stepId: string) =>
		rootRef.current?.querySelector<HTMLElement>(`[data-step="${CSS.escape(stepId)}"]`)

	React.useLayoutEffect(() => {
		if (pendingFocusRef.current === null) return
		const el = buttonOf(pendingFocusRef.current)
		if (!el) return
		pendingFocusRef.current = null
		el.focus()
	})

	// It can be selected elsewhere too, like in the Animation section
	React.useEffect(() => {
		buttonOf(activeStepId ?? '')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
	}, [activeStepId])

	if (readOnly && !steps.length) return null

	function selectNew(stepId: string | undefined) {
		if (!stepId) return
		pendingFocusRef.current = stepId
		onSelectStep(stepId)
	}

	const add = () => selectNew(edit(() => createStep(yDoc, baseDoc, viewId)))
	const duplicate = (stepId: string) =>
		selectNew(edit(() => duplicateStep(yDoc, baseDoc, stepId)))

	function remove(stepId: string) {
		pendingFocusRef.current = (stepId !== activeStepId && activeStepId) || ''
		edit(() => deleteStep(yDoc, baseDoc, stepId))
	}

	/** `to` is the final index */
	function move(stepId: string, to: number) {
		if (to < 0 || to >= steps.length) return
		pendingFocusRef.current = stepId
		edit(() => moveStep(yDoc, baseDoc, stepId, to))
	}

	const update = (stepId: string, patch: Parameters<typeof updateStep>[3]) =>
		edit(() => updateStep(yDoc, baseDoc, stepId, patch))

	async function askWait(stepId: string, wait: number) {
		let description = t('Seconds to wait after the previous step')
		let text: string | undefined = String(wait / 1000)
		for (;;) {
			text = await dialog.askText(t('Wait before start'), description, { defaultValue: text })
			if (text === undefined) return
			const seconds = Number(text.trim().replace(',', '.'))
			if (Number.isFinite(seconds) && seconds >= 0) {
				const w = Math.min(Math.round(seconds * 1000), MAX_MS)
				update(stepId, { auto: true, w: w || undefined })
				return
			}
			description = t('Enter a number of seconds, 0 or more')
		}
	}

	/** Position 0 is *Slide*, `n` is step `n` */
	function go(position: number) {
		if (position < 0 || position > steps.length) return
		const stepId = steps[position - 1]?.id ?? null
		onSelectStep(stepId)
		buttonOf(stepId ?? '')?.focus()
	}

	function handleKeyDown(e: React.KeyboardEvent<HTMLElement>, position: number) {
		const stepId = steps[position - 1]?.id
		const mod = e.ctrlKey || e.metaKey
		const plain = !mod && !e.altKey && !e.shiftKey
		const editable = !readOnly && stepId
		const arrow = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0

		if (editable && isContextMenuKey(e)) setMenu({ stepId, anchor: e.currentTarget })
		else if (editable && arrow && e.altKey && !mod && !e.shiftKey)
			move(stepId, position - 1 + arrow)
		else if (editable && mod && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'd')
			duplicate(stepId)
		else if (editable && plain && e.key === 'Delete') remove(stepId)
		else if (plain && arrow) go(position + arrow)
		else if (plain && e.key === 'Home') go(0)
		else if (plain && e.key === 'End') go(steps.length)
		else if (plain && e.key === 'Escape' && activeStepId) go(0)
		else return
		// Also for Ctrl+D: the browser would bookmark the page
		e.preventDefault()
	}

	function handleContextMenu(e: React.MouseEvent<HTMLElement>, stepId: string) {
		e.preventDefault()
		setMenu(
			isKeyboardContextMenu(e)
				? { stepId, anchor: e.currentTarget }
				: { stepId, position: { x: e.clientX, y: e.clientY } }
		)
	}

	function closeMenu() {
		menu?.anchor?.focus()
		setMenu(undefined)
	}

	if (!steps.length) {
		return (
			<div ref={rootRef} className="c-step-strip">
				<Button variant="ghost" size="sm" data-step="" icon={<IcAdd />} onClick={add}>
					{t('Animate')}
				</Button>
			</div>
		)
	}

	// A swipe scrolls the strip. The list would start a drag, whose overlay under the finger takes the
	// scrolling; by touch, steps are moved with their menu
	const keepSwipe = (e: React.PointerEvent) => {
		if (e.pointerType === 'touch') e.stopPropagation()
	}

	const stepCard = ({ id, step }: StepStripProps['steps'][number], index: number) => {
		const n = index + 1
		const active = id === activeStepId
		const { text, camera, details } = stepSummary(t, baseDoc, id)
		const ms = stepDuration(baseDoc, id)
		const time = ms > 0 && t('{{n, number}} s', { n: ms / 1000 })
		const name = [
			step.auto ? t('Step {{n}}, starts automatically', { n }) : t('Step {{n}}', { n }),
			text,
			camera && text !== t('Camera') && t('Camera'),
			time
		]
		const start = stepStart(t, step)
		const mark = (
			<span className="c-step-start__label">
				{start.icon}
				{start.label}
			</span>
		)
		return (
			<div key={id} className="c-step-item">
				{readOnly ? (
					<span className="c-step-start">{mark}</span>
				) : (
					<Button
						variant="ghost"
						size="xs"
						className="c-step-start"
						tabIndex={-1}
						aria-haspopup="menu"
						aria-label={t('Start of step {{n}}: {{how}}', { n, how: start.name })}
						onPointerDown={keepSwipe}
						onClick={(e: React.MouseEvent<HTMLElement>) =>
							setMenu({ stepId: id, anchor: e.currentTarget, startOnly: true })
						}
					>
						{mark}
					</Button>
				)}
				<Button
					variant="ghost"
					size="sm"
					className="c-step-card"
					data-step={id}
					pressed={active}
					tabIndex={active ? 0 : -1}
					aria-label={name.filter(Boolean).join(', ')}
					title={details || undefined}
					immediate
					onPointerDown={keepSwipe}
					onClick={() => onSelectStep(id)}
					onKeyDown={(e: React.KeyboardEvent<HTMLElement>) => handleKeyDown(e, n)}
					onContextMenu={
						readOnly
							? undefined
							: (e: React.MouseEvent<HTMLElement>) => handleContextMenu(e, id)
					}
				>
					<b>{n}</b>
					{camera && <IcCamera />}
					<span className="c-step-card__text text-truncate">{text}</span>
					{time && <span className="c-step-card__time">{time}</span>}
				</Button>
			</div>
		)
	}

	const menuIndex = steps.findIndex(({ id }) => id === menu?.stepId)
	const menuStep = steps[menuIndex]
	const startItems = menuStep && (
		<>
			<MenuItem
				label={t('Start on click')}
				selected={!menuStep.step.auto}
				onClick={() => update(menuStep.id, { auto: undefined, w: undefined })}
			/>
			<MenuItem
				label={t('Start automatically')}
				selected={!!menuStep.step.auto}
				onClick={() => update(menuStep.id, { auto: true })}
			/>
			<MenuItem
				icon={<IcTime />}
				label={t('Wait before start…')}
				trailing={t('{{n, number}} s', { n: (menuStep.step.w ?? 0) / 1000 })}
				onClick={() => void askWait(menuStep.id, menuStep.step.w ?? 0)}
			/>
		</>
	)

	// Keeps its place on *Slide*, so that the steps beside it keep their width
	const ofStep: React.CSSProperties = { visibility: activeStepId ? undefined : 'hidden' }

	return (
		<div ref={rootRef} className="c-step-strip" role="toolbar" aria-label={t('Steps')}>
			<div className="c-step-strip__steps">
				<Button
					variant="ghost"
					size="sm"
					data-step=""
					pressed={!activeStepId}
					tabIndex={activeStepId ? -1 : 0}
					immediate
					onClick={() => onSelectStep(null)}
					onKeyDown={(e: React.KeyboardEvent<HTMLElement>) => handleKeyDown(e, 0)}
				>
					{t('Slide')}
				</Button>
				{readOnly ? (
					steps.map(stepCard)
				) : (
					<>
						<SortableList
							className="c-step-strip__list"
							orientation="horizontal"
							items={steps}
							getKey={({ id }) => id}
							getLabel={(item) => t('Step {{n}}', { n: steps.indexOf(item) + 1 })}
							handle={false}
							onReorder={(from, to) => {
								const item = steps[from]
								if (item) edit(() => moveStep(yDoc, baseDoc, item.id, to))
							}}
							renderItem={(item, { index }) => stepCard(item, index)}
						/>
						<Button
							variant="ghost"
							size="sm"
							className="c-step-strip__add"
							icon={<IcAdd />}
							aria-label={t('Add step')}
							onClick={add}
						/>
					</>
				)}
			</div>
			<div className="c-step-strip__actions">
				{children}
				{readOnly ? (
					<Button
						variant="ghost"
						size="sm"
						style={ofStep}
						onClick={() => activeStepId && onPlayFrom(activeStepId)}
					>
						{t('Play from here')}
					</Button>
				) : (
					<Button
						variant="ghost"
						size="sm"
						style={ofStep}
						icon={<IcMore />}
						aria-label={t('Actions for step {{n}}', {
							n: steps.findIndex(({ id }) => id === activeStepId) + 1
						})}
						aria-haspopup="menu"
						onClick={(e: React.MouseEvent<HTMLElement>) => {
							if (activeStepId)
								setMenu({ stepId: activeStepId, anchor: e.currentTarget })
						}}
					/>
				)}
			</div>
			{menu && menuStep && (
				<Menu
					key={`${menu.stepId}${menu.startOnly ?? ''}`}
					position={menu.position}
					anchor={menu.anchor}
					onClose={closeMenu}
				>
					{menu.startOnly ? (
						startItems
					) : (
						<>
							<MenuItem
								icon={<IcPlay />}
								label={t('Play from here')}
								onClick={() => onPlayFrom(menuStep.id)}
							/>
							<MenuDivider />
							{startItems}
							<MenuDivider />
							<MenuItem
								icon={<IcPrev />}
								label={t('Move left')}
								disabled={menuIndex === 0}
								onClick={() => move(menuStep.id, menuIndex - 1)}
							/>
							<MenuItem
								icon={<IcNext />}
								label={t('Move right')}
								disabled={menuIndex === steps.length - 1}
								onClick={() => move(menuStep.id, menuIndex + 1)}
							/>
							<MenuItem
								icon={<IcDuplicate />}
								label={t('Duplicate')}
								onClick={() => duplicate(menuStep.id)}
							/>
							<MenuItem
								icon={<IcDelete />}
								label={t('Delete')}
								color="error"
								onClick={() => remove(menuStep.id)}
							/>
						</>
					)}
				</Menu>
			)}
		</div>
	)
}

export interface PlayButtonProps {
	/** 1-based; 0 = *Slide*, which plays all steps */
	stepNumber: number
	/** Without the text, for phones */
	iconOnly: boolean
	onPlay: () => void
}

/** For the end of the strip, also for readers */
export function PlayButton({ stepNumber, iconOnly, onPlay }: PlayButtonProps) {
	const { t } = useTranslation()
	const label = stepNumber ? t('Play step {{n}}', { n: stepNumber }) : t('Play all steps')
	const common = { variant: 'ghost', size: 'sm', icon: <IcPlay />, onClick: onPlay } as const
	if (iconOnly) return <Button {...common} aria-label={label} />
	return (
		<Button {...common} aria-label={label} title={label}>
			{t('Play')}
		</Button>
	)
}

export interface CameraMenuProps {
	prezillo: Pick<UsePrezilloDocumentResult, 'yDoc' | 'baseDoc' | 'edit'>
	view: ViewNode
	stepId: string
	/** 1-based */
	stepNumber: number
	/** Of this step */
	camera: StoredCamera | undefined
	/** The selected objects, in canvas coordinates */
	selection: PrezilloObject[]
	/** Without the text, for phones */
	iconOnly?: boolean
	/** Shows the fields of the camera: zoom, rotation, timing */
	onOpenOptions: () => void
}

/** The camera of the selected step, for the end of the strip */
export function CameraMenu({
	prezillo: { yDoc, baseDoc, edit },
	view,
	stepId,
	stepNumber,
	camera,
	selection,
	iconOnly,
	onOpenOptions
}: CameraMenuProps) {
	const { t } = useTranslation()
	const previous = getCameraAt(baseDoc, view.id, stepNumber - 1)
	// The camera does not move pinned objects
	const framed = selection.filter(({ pinned }) => !pinned)

	/** Upright; the timing of an existing camera stays */
	function place({ c, z }: CameraPlace) {
		edit(() => {
			if (camera) updateEntry(yDoc, baseDoc, cameraKey(stepId), { c, z, r: undefined })
			else setCamera(yDoc, baseDoc, stepId, { c, z })
		})
	}

	function add() {
		const { c, z, r }: StoredCamera = previous ?? {
			c: [view.width / 2, view.height / 2],
			z: 1
		}
		edit(() => setCamera(yDoc, baseDoc, stepId, { c, z: clampZoom(z / 0.8), ...(r && { r }) }))
	}

	function frameSelection() {
		const box = unionAllBounds(framed.map(effectBounds))
		// Wide enough to keep the corners of the frame off the resize handles of the selection
		if (box) place(fitCamera(view, box, 0.1))
	}

	return (
		<Menu
			aria-label={t('Camera')}
			trigger={
				iconOnly ? (
					<Button
						variant="ghost"
						size="sm"
						icon={<IcCamera />}
						aria-label={t('Camera')}
					/>
				) : (
					<Button variant="ghost" size="sm" icon={<IcCamera />}>
						{t('Camera')}
					</Button>
				)
			}
		>
			{!camera && <MenuItem label={t('Add camera')} onClick={add} />}
			<MenuItem
				label={t('Frame selection')}
				disabled={!framed.length}
				description={framed.length ? undefined : t('Select an object that is not pinned')}
				onClick={frameSelection}
			/>
			{/* After a camera of an earlier step it zooms back out */}
			{(camera || previous) && (
				<MenuItem
					label={t('Full view')}
					onClick={() => place({ c: [view.width / 2, view.height / 2], z: 1 })}
				/>
			)}
			{camera && (
				<>
					<MenuItem label={t('Camera options')} onClick={onOpenOptions} />
					<MenuDivider />
					<MenuItem
						icon={<IcDelete />}
						label={t('Remove camera')}
						color="error"
						onClick={() => edit(() => setCamera(yDoc, baseDoc, stepId, null))}
					/>
				</>
			)}
		</Menu>
	)
}

// vim: ts=4
