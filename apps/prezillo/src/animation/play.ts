// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Plays a step on a slide that already shows the state after it.
 *
 * Elements are found by data attributes; all but the camera's carry the object id:
 * - `data-anim-camera`: the group of everything the camera moves
 * - `data-anim-move`: the object's outer group, with its opacity and visibility
 * - `data-anim-fx`: the group inside it, around the object's rotation
 * - `data-anim-shape`: every element that has the object's size
 * - `data-anim-marker`: the `<marker>`s of a line, whose ids end in `-start` and `-end`
 */

import { layoutArrows } from '../components/arrow-markers'
import type {
	ConnectorObject,
	LineObject,
	PrezilloObject,
	ResolvedShapeStyle,
	ResolvedTextStyle,
	StepEntries,
	StoredCamera,
	StoredTiming,
	ViewNode
} from '../crdt'
import { cameraKeyframes, cameraOf, cameraTransform } from './camera'
import {
	type Colours,
	colourKeyframes,
	cssEasing,
	durationOf,
	ease,
	effectBounds,
	effectKeyframes,
	isDrawable,
	isLine,
	lineAt,
	motionKeyframes,
	reduceMotion,
	shapeColours,
	sizeKeyframes,
	startOf,
	visibilityKeyframes
} from './keyframes'

/** An object as it is drawn; `x` and `y` are canvas coordinates, as `useViewObjects` returns them */
export interface ObjectState {
	object: PrezilloObject
	style: ResolvedShapeStyle
	textStyle: ResolvedTextStyle
}

export interface SlideState {
	/** By object id; needed for the objects the step has entries for */
	objects: ReadonlyMap<string, ObjectState>
	/** `undefined` = the whole slide */
	camera?: StoredCamera
}

export interface PlayStepOptions {
	root: Element
	view: Pick<ViewNode, 'x' | 'y' | 'width' | 'height'>
	before: SlideState
	/** What `root` shows now */
	after: SlideState
	/** The entries of the step between them */
	entries: StepEntries
	reducedMotion?: boolean
}

export interface Playback {
	/** Jump to the end; endless effects keep running */
	finish(): void
	/** Stop everything, endless effects too */
	cancel(): void
}

interface StartOptions {
	/** Default: the curve of the timing; `linear` for keyframes that are eased already */
	easing?: string
	/** Repeats, 0 = endless */
	n?: number
	composite?: CompositeOperation
	/** Default: `backwards` for the first animation of a property, else `none` */
	fill?: FillMode
}

const REDUCED_FADE = 300

/** Elements by the object id in their data attribute; ids come from peers, so no selector is built */
function collect(root: Element, attribute: string): (id: string) => Element[] {
	const found = new Map<string, Element[]>()
	for (const element of root.querySelectorAll(`[${attribute}]`)) {
		const id = element.getAttribute(attribute) ?? ''
		const elements = found.get(id)
		if (elements) elements.push(element)
		else found.set(id, [element])
	}
	return (id) => found.get(id) ?? []
}

/**
 * Lines have no CSS properties for their ends, so a script redraws them. It writes attributes that
 * React owns: `stop` puts back what React wrote last, also what it wrote in the meantime.
 */
function redrawLine(
	lines: Element[],
	markers: Element[],
	from: LineObject | ConnectorObject,
	to: LineObject | ConnectorObject,
	strokeWidth: number,
	timing: StoredTiming,
	win: Window
): () => void {
	const rendered = new Map<Element, Map<string, string | null>>()

	const absorb = (records: MutationRecord[]) => {
		for (const { target, attributeName } of records) {
			const element = target as Element
			const values = rendered.get(element)
			if (attributeName && values?.has(attributeName)) {
				values.set(attributeName, element.getAttribute(attributeName))
			}
		}
	}
	const observer = new MutationObserver(absorb)

	const write = (element: Element, attributes: Record<string, string | number>) => {
		let values = rendered.get(element)
		if (!values) {
			values = new Map()
			rendered.set(element, values)
			observer.observe(element, { attributes: true })
		}
		for (const [name, value] of Object.entries(attributes)) {
			if (!values.has(name)) values.set(name, element.getAttribute(name))
			element.setAttribute(name, String(value))
		}
	}

	const draw = (s: number) => {
		absorb(observer.takeRecords())
		const [a, b] = lineAt(from, to, s)
		const layout = layoutArrows(a, b, to.startArrow, to.endArrow, strokeWidth)
		for (const line of lines) {
			write(line, {
				x1: layout.from[0],
				y1: layout.from[1],
				x2: layout.to[0],
				y2: layout.to[1]
			})
		}
		for (const element of markers) {
			const marker = element.id.endsWith('-start') ? layout.start : layout.end
			if (!marker) continue
			const { d, size, refX } = marker
			write(element, {
				viewBox: `${-size} ${-size / 2} ${size} ${size}`,
				refX,
				markerWidth: size,
				markerHeight: size
			})
			if (element.firstElementChild) write(element.firstElementChild, { d })
		}
		// Our own changes; what is left in the queue later is React's
		observer.takeRecords()
	}

	let frame = 0
	const stop = () => {
		win.cancelAnimationFrame(frame)
		absorb(observer.takeRecords())
		observer.disconnect()
		rendered.forEach((values, element) => {
			values.forEach((value, name) => {
				if (value === null) element.removeAttribute(name)
				else element.setAttribute(name, value)
			})
		})
		rendered.clear()
	}

	const at = startOf(timing)
	const duration = durationOf(timing)
	let begin: number | undefined
	const tick = (now: number) => {
		begin ??= now
		const elapsed = now - begin - at
		if (elapsed >= duration) {
			stop()
			return
		}
		if (elapsed > 0) draw(ease(timing.cv, elapsed / duration))
		frame = win.requestAnimationFrame(tick)
	}
	draw(0)
	frame = win.requestAnimationFrame(tick)
	return stop
}

export function playStep({
	root,
	view,
	before,
	after,
	entries: authored,
	reducedMotion
}: PlayStepOptions): Playback {
	const entries = reducedMotion ? reduceMotion(authored) : authored
	// The slide may be in another window than this script
	const win = root.ownerDocument.defaultView ?? window
	const running: Array<{ animation: Animation; endlessFrom?: number }> = []
	const stopLines: Array<() => void> = []
	const traced = new Set<Element>()
	const animated = new Map<Element, Set<string>>()

	/** Call it in time order for each element: only the first animation of a property fills its delay */
	const start = (
		element: Element,
		keyframes: Keyframe[] | null | undefined,
		timing: StoredTiming,
		{ easing = cssEasing(timing.cv), n = 1, composite, fill }: StartOptions = {}
	) => {
		if (!keyframes) return
		const seen = animated.get(element) ?? new Set<string>()
		animated.set(element, seen)
		const properties = keyframes
			.flatMap((keyframe) => Object.keys(keyframe))
			.filter((name) => name !== 'offset' && name !== 'easing')
		const isFirst = !properties.some((name) => seen.has(name))
		for (const name of properties) seen.add(name)

		const delay = startOf(timing)
		const animation = element.animate(keyframes, {
			delay,
			duration: durationOf(timing),
			easing,
			iterations: n === 0 ? Number.POSITIVE_INFINITY : n,
			fill: fill ?? (isFirst ? 'backwards' : 'none'),
			composite: composite ?? 'replace'
		})
		running.push({ animation, endlessFrom: n === 0 ? delay : undefined })
	}

	const movesOf = collect(root, 'data-anim-move')
	const fxOf = collect(root, 'data-anim-fx')
	const shapesOf = collect(root, 'data-anim-shape')
	const markersOf = collect(root, 'data-anim-marker')

	for (const id of new Set([...entries.changes.keys(), ...entries.effects.keys()])) {
		const from = before.objects.get(id)
		const to = after.objects.get(id)
		if (!from || !to) continue
		const change = entries.changes.get(id)
		const effects = (entries.effects.get(id) ?? []).map(({ effect }) => effect)
		const visibility = visibilityKeyframes(
			from.object.hidden,
			to.object.hidden,
			change,
			effects
		)
		if (!visibility && from.object.hidden && to.object.hidden) continue

		const moves = movesOf(id)
		const shapes = shapesOf(id)
		const markers = markersOf(id)
		const { type } = to.object

		if (visibility) {
			for (const element of moves) {
				const timing = { d: visibility.duration }
				start(element, visibility.keyframes, timing, { easing: 'linear' })
			}
		}

		if (change) {
			// Hidden or shown by hand: fades like an effect would
			const byHand = !effects.some(({ m }) => m)
			const pose = ({ object }: ObjectState) =>
				byHand && object.hidden ? { ...object, opacity: 0 } : object
			const motion = motionKeyframes(pose(from), pose(to), change)
			for (const element of moves) start(element, motion, change, { easing: 'linear' })

			for (const element of shapes) {
				// Only the picture itself is larger than a cropped object
				const crop =
					to.object.type === 'image' && element.localName === 'image'
						? to.object.crop
						: undefined
				start(element, sizeKeyframes(type, from.object, to.object, crop), change)

				if (type === 'text' || type === 'statevar') {
					// The colour is set on the second <div> in the foreignObject
					const text = element.firstElementChild?.firstElementChild
					const a = { color: from.textStyle.fill }
					const b = { color: to.textStyle.fill }
					if (text) start(text, colourKeyframes(a, b), change)
				} else if (element.localName !== 'g') {
					// A group's content has its own colours, they switch at once
					const colours = shapeColours(to.style)
					// The frame and the backing of an image have only one of the two. Elsewhere `none`
					// is a colour that was removed, and fades.
					if (type === 'image') {
						if (element.getAttribute('fill') === 'none') colours.fill = undefined
						if (element.getAttribute('stroke') === 'none') colours.stroke = undefined
					}
					start(element, colourKeyframes(shapeColours(from.style), colours), change)
				}
			}

			for (const marker of markers) {
				const path = marker.firstElementChild
				if (!path) continue
				const colours = ({ style }: ObjectState): Colours => {
					const { stroke, strokeOpacity } = shapeColours(style)
					const filled = path.getAttribute('fill') !== 'none'
					return { stroke, fill: filled ? stroke : undefined, opacity: strokeOpacity }
				}
				start(path, colourKeyframes(colours(from), colours(to)), change)
			}

			const a = from.object
			const b = to.object
			if (isLine(a) && isLine(b)) {
				// A line that only moves or turns is not redrawn
				const [first, last] = [0, 1].map((s) => lineAt(a, b, s).flat())
				if (first.some((value, i) => Math.abs(value - last[i]) > 1e-6)) {
					const width = to.style.strokeWidth
					stopLines.push(redrawLine(shapes, markers, a, b, width, change, win))
				}
			}
		}

		const bounds = effectBounds(to.object)
		for (const effect of effects) {
			const { n } = effect
			if (effect.e === 'draw' && isDrawable(type, to.style)) {
				for (const element of shapes) {
					element.setAttribute('pathLength', '1')
					traced.add(element)
					start(element, effectKeyframes(effect, bounds, view), effect, { n })
				}
				// The dashes do not cover the arrows
				const fade = effectKeyframes({ ...effect, e: 'fade' }, bounds, view)?.map(
					({ opacity }) => ({ opacity: Number(opacity) * to.style.strokeOpacity })
				)
				for (const { firstElementChild: path } of markers) {
					if (path) start(path, fade, effect, { n })
				}
				continue
			}
			const shown = effect.e === 'draw' ? { ...effect, e: 'fade' } : effect
			// On top of an entrance that is still running
			const composite = ['pulse', 'shake', 'spin'].includes(effect.e) ? 'add' : 'replace'
			for (const element of fxOf(id)) {
				start(element, effectKeyframes(shown, bounds, view), effect, { n, composite })
			}
		}
	}

	const cameraGroup = root.querySelector('[data-anim-camera]')
	if (cameraGroup && entries.camera) {
		const { camera } = entries
		const a = cameraOf(view, before.camera)
		const b = cameraOf(view, after.camera)
		if (a.x !== b.x || a.y !== b.y || a.w !== b.w || a.r !== b.r) {
			if (reducedMotion) {
				const at = startOf(camera)
				const old = { transform: cameraTransform(view, a) }
				if (at > 0) start(cameraGroup, [old, old], { d: at })
				// Until then the old picture is seen, so the fade must not fill its delay
				const fade = [{ opacity: 0 }, { opacity: 1 }]
				start(cameraGroup, fade, { at, d: REDUCED_FADE }, { fill: 'none' })
			} else {
				const keyframes = cameraKeyframes(view, a, b, camera.cv)
				start(cameraGroup, keyframes, camera, { easing: 'linear' })
			}
		}
	}

	return {
		finish() {
			for (const { animation, endlessFrom } of running) {
				if (endlessFrom === undefined) animation.finish()
				// Still waiting for its start: that is over as well
				else if (Number(animation.currentTime ?? 0) < endlessFrom) {
					animation.currentTime = endlessFrom
				}
			}
			for (const stop of stopLines.splice(0)) stop()
		},
		cancel() {
			for (const { animation } of running.splice(0)) animation.cancel()
			for (const stop of stopLines.splice(0)) stop()
			for (const element of traced) element.removeAttribute('pathLength')
			traced.clear()
		}
	}
}

// vim: ts=4
