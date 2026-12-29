// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Timing of the selected step as bars, above the strip: a row for the camera and one per object,
 * with a line for each entry. Drag a bar to move its start, its right edge for the duration;
 * ←/→ and Shift+←/→ do the same. A click selects the object.
 */

import { Button } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { durationOf, endOf, isTimed, startOf } from '../animation/keyframes'
import {
	arrangeTiming,
	cameraKey,
	changeKey,
	DEFAULT_DURATION,
	getEntries,
	getObject,
	getObjectsInViewInZOrder,
	isLocked,
	MAX_MS,
	type ObjectId,
	type StoredTiming,
	updateEntry,
	type ViewId
} from '../crdt'
import { DRAG_SLOP_PX } from '../hooks/useObjectDrag'
import type { UsePrezilloDocumentResult } from '../hooks/usePrezilloDocument'
import { objectLabel } from './ObjectShape'
import { effectName } from './PropertiesPanel/AnimationSection'

export interface StepTimelineProps {
	prezillo: Pick<
		UsePrezilloDocumentResult,
		'yDoc' | 'baseDoc' | 'edit' | 'nudgeKey' | 'selectedIds' | 'selectObject'
	>
	/** The selected step */
	stepId: string
	/** Plays the step once on the canvas, after each edit */
	onPlayStep: (id: string) => void
}

type Timing = StoredTiming & { n?: number }

interface Bar {
	key: string
	name: string
	timing: Timing
}

interface Row {
	/** Without it: the camera */
	objectId?: ObjectId
	label: string
	locked: boolean
	bars: Bar[]
}

interface Drag {
	key: string
	edge: boolean
	/** Length of the axis, kept during the drag so that the bar stays under the pointer */
	total: number
	timing: Timing
}

const GRID_MS = 50
/** Reach of the edges of other bars, in px */
const SNAP_PX = 6
/** Distances of the lines, in ms: the first one that gives at most 8 */
const TICKS = [500, 1000, 2000, 5000, 10_000, 30_000, 60_000, 300_000, 600_000]

export function StepTimeline({ prezillo, stepId, onPlayStep }: StepTimelineProps) {
	const { t } = useTranslation()
	const { yDoc, baseDoc, edit, nudgeKey, selectedIds, selectObject } = prezillo
	const hintId = React.useId()
	const [drag, setDrag] = React.useState<Drag | null>(null)
	// The click after a drag selects nothing
	const draggedRef = React.useRef(false)
	const stopDragRef = React.useRef<() => void>(undefined)
	React.useEffect(() => () => stopDragRef.current?.(), [])

	const rows = readRows()
	const shownBars = rows.flatMap(({ bars }) => bars)
	const longest = Math.max(0, ...shownBars.map(({ timing }) => endOf(timing)))
	// Room to drag to the right
	const total = drag?.total ?? Math.max(2000, Math.ceil((longest * 1.25) / 500) * 500)
	// Repeats can make a step longer than the last one is for
	const tick = TICKS.find((ms) => total / ms <= 8) ?? Math.ceil(total / 8 / 3_600_000) * 3_600_000

	function readRows(): Row[] {
		const { changes, effects, camera } = getEntries(baseDoc, stepId)
		const viewId = baseDoc.sp.get(stepId)?.v as ViewId
		const rows: Row[] = []
		if (camera) {
			const name = t('Camera')
			const bars = [{ key: cameraKey(stepId), name, timing: camera }]
			rows.push({ label: name, locked: false, bars })
		}
		// Those that a hidden layer leaves out of the slide come last
		const ids = new Set<string>([
			...getObjectsInViewInZOrder(baseDoc, viewId).map(({ id }) => id),
			...changes.keys(),
			...effects.keys()
		])
		for (const id of ids as Set<ObjectId>) {
			const object = getObject(baseDoc, id)
			if (!object) continue
			const change = changes.get(id)
			const bars: Bar[] = change
				? [{ key: changeKey(stepId, id), name: t('Change'), timing: change }]
				: []
			for (const { key, effect } of effects.get(id) ?? []) {
				if (!isTimed(effect)) continue
				bars.push({ key, name: effectName(t, effect), timing: effect })
			}
			if (!bars.length) continue
			rows.push({
				objectId: id,
				label: objectLabel(t, baseDoc, object),
				locked: isLocked(baseDoc, id),
				bars
			})
		}
		return rows
	}

	// The order of the buttons: that of selection, else of the rows
	const hasSelection = selectedIds.size > 0
	const arranged = hasSelection
		? [...selectedIds].flatMap((id) => rows.filter(({ objectId }) => objectId === id))
		: rows
	const arrangedKeys = arranged
		.filter(({ locked }) => !locked)
		.flatMap(({ bars }) => bars.map(({ key }) => key))

	function write(key: string, timing: StoredTiming, mergeKey?: symbol) {
		const at = Math.min(startOf(timing), MAX_MS)
		const d = Math.min(durationOf(timing), MAX_MS)
		const patch = { at: at || undefined, d: d === DEFAULT_DURATION ? undefined : d }
		edit(() => updateEntry(yDoc, baseDoc, key, patch), mergeKey)
		onPlayStep(stepId)
	}

	function handlePointerDown(e: React.PointerEvent<HTMLElement>, bar: Bar) {
		draggedRef.current = false
		const track = e.currentTarget.parentElement
		if (e.button !== 0 || !track || stopDragRef.current) return
		const { pointerId, clientX: startX } = e
		const edge = (e.target as Element).classList.contains('c-step-timeline__edge')
		const msPerPx = total / track.clientWidth
		const start = startOf(bar.timing)
		const end = endOf(bar.timing)
		const repeats = bar.timing.n || 1
		const targets = shownBars
			.filter(({ key }) => key !== bar.key)
			.flatMap(({ timing }) => [startOf(timing), endOf(timing)])
		let next: Timing | undefined

		const handleMove = (e: PointerEvent) => {
			if (e.pointerId !== pointerId) return
			const dx = e.clientX - startX
			if (!next && Math.abs(dx) <= DRAG_SLOP_PX) return
			const ms = snap((edge ? end : start) + dx * msPerPx, targets, SNAP_PX * msPerPx)
			next = edge
				? {
						...bar.timing,
						d: Math.max(GRID_MS, Math.round((ms - start) / repeats))
					}
				: { ...bar.timing, at: Math.max(0, ms) }
			draggedRef.current = true
			setDrag({ key: bar.key, edge, total, timing: next })
		}
		const stop = () => {
			window.removeEventListener('pointermove', handleMove)
			window.removeEventListener('pointerup', handleEnd)
			window.removeEventListener('pointercancel', handleEnd)
			stopDragRef.current = undefined
		}
		const handleEnd = (e: PointerEvent) => {
			if (e.pointerId !== pointerId) return
			stop()
			setDrag(null)
			if (next && e.type === 'pointerup') write(bar.key, next)
		}
		window.addEventListener('pointermove', handleMove)
		window.addEventListener('pointerup', handleEnd)
		window.addEventListener('pointercancel', handleEnd)
		stopDragRef.current = stop
	}

	function handleKeyDown(e: React.KeyboardEvent, { key, timing }: Bar, locked: boolean) {
		if (e.ctrlKey || e.metaKey || e.altKey) return
		const arrow = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
		if (arrow && !locked) {
			const by = arrow * GRID_MS
			const next = e.shiftKey
				? { ...timing, d: Math.max(GRID_MS, durationOf(timing) + by) }
				: { ...timing, at: Math.max(0, startOf(timing) + by) }
			write(key, next, nudgeKey(e.repeat))
		} else if (!arrow && e.key !== 'Delete' && e.key !== 'Backspace') return
		// The editor would move or delete the selected objects
		e.preventDefault()
	}

	function renderBar(bar: Bar, { objectId, label, locked }: Row) {
		const dragged = drag?.key === bar.key ? drag : undefined
		const timing = dragged?.timing ?? bar.timing
		const start = startOf(timing)
		const duration = durationOf(timing)
		const description = t(
			'{{name}}: starts at {{start, number}} s, takes {{duration, number}} s',
			{
				name: objectId ? `${label}, ${bar.name}` : bar.name,
				start: start / 1000,
				duration: duration / 1000
			}
		)
		return (
			<div key={bar.key} className="c-step-timeline__track">
				<button
					type="button"
					className={`c-step-timeline__bar${objectId && selectedIds.has(objectId) ? ' active' : ''}`}
					style={{
						left: `${(start / total) * 100}%`,
						width: `${((endOf(timing) - start) / total) * 100}%`
					}}
					title={description}
					aria-label={description}
					aria-describedby={locked ? undefined : hintId}
					aria-disabled={locked || undefined}
					onPointerDown={locked ? undefined : (e) => handlePointerDown(e, bar)}
					onClick={(e) => {
						if (objectId && !draggedRef.current) {
							selectObject(objectId, e.shiftKey || e.ctrlKey || e.metaKey)
						}
						draggedRef.current = false
					}}
					onKeyDown={(e) => handleKeyDown(e, bar, locked)}
				>
					<span className="text-truncate">
						{dragged
							? t('{{n, number}} s', { n: (dragged.edge ? duration : start) / 1000 })
							: bar.name}
					</span>
					{!locked && <span className="c-step-timeline__edge" />}
				</button>
			</div>
		)
	}

	const arrangeButton = (mode: Parameters<typeof arrangeTiming>[3], label: string) => (
		<Button
			variant="ghost"
			size="sm"
			disabled={!arrangedKeys.length}
			onClick={() => {
				edit(() => arrangeTiming(yDoc, baseDoc, arrangedKeys, mode))
				onPlayStep(stepId)
			}}
		>
			{label}
		</Button>
	)

	return (
		<section
			className="c-step-timeline"
			aria-label={t('Timing')}
			style={{ '--step-timeline-tick': `${(tick / total) * 100}%` } as React.CSSProperties}
		>
			<div className="c-step-timeline__header">
				<span className="c-step-timeline__label">
					{hasSelection ? t('Selected objects') : t('Whole step')}
				</span>
				{arrangeButton('together', t('Together'))}
				{arrangeButton('sequence', t('One after another'))}
				{arrangeButton('cascade', t('Cascade'))}
				<span id={hintId} className="c-step-timeline__hint text-truncate">
					{rows.length
						? t('Arrow keys move the start, with Shift they change the duration')
						: t('Nothing in this step has a timing')}
				</span>
			</div>
			{rows.length > 0 && (
				<div className="c-step-timeline__row" aria-hidden="true">
					<span className="c-step-timeline__label" />
					<div className="c-step-timeline__tracks c-step-timeline__scale">
						{Array.from({ length: Math.ceil(total / tick) }, (_, i) => (
							<span key={i} style={{ left: `${((i * tick) / total) * 100}%` }}>
								{t('{{n, number}} s', { n: (i * tick) / 1000 })}
							</span>
						))}
					</div>
				</div>
			)}
			{rows.map((row) => (
				<div key={row.objectId ?? ''} className="c-step-timeline__row">
					<span className="c-step-timeline__label text-truncate">{row.label}</span>
					<div className="c-step-timeline__tracks">
						{row.bars.map((bar) => renderBar(bar, row))}
					</div>
				</div>
			))}
		</section>
	)
}

/** To the nearest target within `reach`, else to the grid; all in ms */
function snap(ms: number, targets: number[], reach: number): number {
	let nearest = Math.round(ms / GRID_MS) * GRID_MS
	let distance = reach
	for (const target of targets) {
		if (Math.abs(target - ms) > distance) continue
		nearest = target
		distance = Math.abs(target - ms)
	}
	return nearest
}

// vim: ts=4
