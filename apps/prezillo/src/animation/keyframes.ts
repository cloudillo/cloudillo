// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Keyframes of a step's changes and effects. Pure functions; `play.ts` puts them on elements.
 *
 * The new state is already rendered, so every animation ends in "no difference". Where a change
 * moves, turns and resizes an object at once, the outer group carries only the displacement of the
 * pivot point and the change of angle, and the shape is resized around its final pivot.
 */

import { rotatePoint } from 'react-svg-canvas'

import { lineEnds } from '../components/arrow-markers'
import { type Crop, fullImageBounds } from '../components/ImageRenderer'
import {
	type Bounds,
	type ConnectorObject,
	type CurveCode,
	DEFAULT_DURATION,
	type LineObject,
	type ObjectType,
	type PrezilloObject,
	type PrezilloObjectBase,
	type ResolvedShapeStyle,
	type StepEntries,
	type StoredChange,
	type StoredEffect,
	type StoredTiming,
	type ViewNode
} from '../crdt'

type Point = [number, number]
export type View = Pick<ViewNode, 'x' | 'y' | 'width' | 'height'>

/** Where an object is drawn; x and y are canvas coordinates, not relative to the slide */
export type Pose = Pick<
	PrezilloObjectBase,
	'x' | 'y' | 'width' | 'height' | 'rotation' | 'pivotX' | 'pivotY' | 'opacity'
>

export const lerp = (a: number, b: number, s: number) => a + (b - a) * s

// ============================================================================
// Timing
// ============================================================================

export const startOf = ({ at = 0 }: StoredTiming): number => at
export const durationOf = ({ d = DEFAULT_DURATION }: StoredTiming): number => d

/** When an entry ends, in ms from the start of its step; endless repeats count once */
export const endOf = (entry: StoredTiming & { n?: number }): number =>
	startOf(entry) + durationOf(entry) * (entry.n || 1)

/** Whether an effect plays over time; the others hold for the step, or advance by click */
export const isTimed = ({ e }: StoredEffect): boolean => e !== 'highlight' && e !== 'para'

/**
 * The entries as played with reduced motion: changes switch at once, objects fade in and out, and
 * nothing calls for attention by moving. The camera has a fade of its own in `play.ts`.
 */
export function reduceMotion({ changes, effects, ...rest }: StepEntries): StepEntries {
	const reduced: StepEntries = { ...rest, changes: new Map(), effects: new Map() }
	changes.forEach((change, id) => {
		reduced.changes.set(id, { ...change, d: 1 })
	})
	effects.forEach((list, id) => {
		const kept = list.flatMap(({ key, effect }) => {
			if (!isTimed(effect)) return [{ key, effect }]
			if (!effect.m) return []
			const { n: _n, ...fade } = effect
			return [{ key, effect: { ...fade, e: 'fade' } }]
		})
		if (kept.length) reduced.effects.set(id, kept)
	})
	return reduced
}

/** Only the endless effects, for a slide that shows the state after the step without playing it */
export function endlessOf({ effects }: StepEntries): StepEntries {
	const endless: StepEntries = { changes: new Map(), effects: new Map() }
	effects.forEach((list, id) => {
		const kept = list.filter(({ effect }) => effect.n === 0 && !effect.m)
		if (kept.length) endless.effects.set(id, kept)
	})
	return endless
}

/**
 * Heights of the two control points of the speed curves. They sit at 1/3 and 2/3 of the time, which
 * makes the CSS curve a plain polynomial of time, so that scripts and CSS move alike.
 */
const CURVES = {
	smooth: [0, 1],
	b: [0.3, 1.5], // goes about 12 % too far, then settles
	l: [1 / 3, 2 / 3]
} as const

const curveOf = (curve?: CurveCode) =>
	curve === 'b' || curve === 'l' ? CURVES[curve] : CURVES.smooth

/** Progress at the time `t`, both 0..1; bouncy goes beyond 1 on the way */
export function ease(curve: CurveCode | undefined, t: number): number {
	const [a, b] = curveOf(curve)
	const u = 1 - t
	return 3 * u * u * t * a + 3 * u * t * t * b + t * t * t
}

/** The same curve for CSS */
export function cssEasing(curve?: CurveCode): string {
	const [a, b] = curveOf(curve)
	return `cubic-bezier(${1 / 3}, ${a}, ${2 / 3}, ${b})`
}

// ============================================================================
// Changes
// ============================================================================

const pivotOf = (o: Pose): Point => [o.x + o.width * o.pivotX, o.y + o.height * o.pivotY]

/** Stored angles are normalised to 0..360: turning by -10° is stored as 350, so take the short way */
function angleBetween(from: number, to: number): number {
	const turn = (((to - from) % 360) + 360) % 360
	return turn > 180 ? turn - 360 : turn
}

const MOTION_SAMPLES = 30

/**
 * For the outer group: displacement of the pivot, change of angle, and opacity. Already eased: play
 * them at constant speed. `null` = nothing changes.
 */
export function motionKeyframes(
	from: Pose,
	to: Pose,
	{ p, cv }: Pick<StoredChange, 'p' | 'cv'> = {}
): Keyframe[] | null {
	const [x0, y0] = pivotOf(from)
	const [x1, y1] = pivotOf(to)
	const turn = angleBetween(from.rotation, to.rotation)
	const moves = x0 !== x1 || y0 !== y1 || turn !== 0 || !!p
	const fades = from.opacity !== to.opacity
	if (!moves && !fades) return null

	return Array.from({ length: MOTION_SAMPLES }, (_, i) => {
		const s = ease(cv, i / (MOTION_SAMPLES - 1))
		const frame: Keyframe = {}
		if (moves) {
			// Quadratic curve whose control point is `p` away from the middle
			const bend = 2 * s * (1 - s)
			const x = lerp(x0, x1, s) + bend * (p?.[0] ?? 0)
			const y = lerp(y0, y1, s) + bend * (p?.[1] ?? 0)
			// Separate functions, because interpolating matrices would lose large turns
			frame.transform = `translate(${x}px, ${y}px) rotate(${turn * (s - 1)}deg) translate(${-x1}px, ${-y1}px)`
		}
		if (fades) frame.opacity = Math.min(1, Math.max(0, lerp(from.opacity, to.opacity, s)))
		return frame
	})
}

/** The object's box with another size, around its final pivot */
function boxAroundPivot(to: Pose, width: number, height: number): Bounds {
	const [px, py] = pivotOf(to)
	return { x: px - width * to.pivotX, y: py - height * to.pivotY, width, height }
}

export const isLine = (object: PrezilloObject): object is LineObject | ConnectorObject =>
	object.type === 'line' || object.type === 'connector'

/** Drawn as an element with a CSS size */
const BOX_TYPES: ReadonlySet<ObjectType> = new Set<ObjectType>([
	'rect',
	'image',
	'text',
	'statevar',
	'document'
])

/**
 * For the shape elements. `null` = same size, or a line, which has to be redrawn (`lineAt`).
 * `crop` is for the `<image>` of a cropped image, which is larger than the object.
 */
export function sizeKeyframes(
	type: ObjectType,
	from: Pose,
	to: Pose,
	crop?: Crop
): Keyframe[] | null {
	if (type === 'line' || type === 'connector') return null
	if (from.width === to.width && from.height === to.height) return null

	if (type === 'ellipse' || BOX_TYPES.has(type)) {
		return [from, to].map(({ width, height }) => {
			const box = fullImageBounds(boxAroundPivot(to, width, height), crop)
			if (type !== 'ellipse') {
				return {
					x: `${box.x}px`,
					y: `${box.y}px`,
					width: `${box.width}px`,
					height: `${box.height}px`
				}
			}
			return {
				cx: `${box.x + width / 2}px`,
				cy: `${box.y + height / 2}px`,
				rx: `${width / 2}px`,
				ry: `${height / 2}px`
			}
		})
	}

	const [px, py] = pivotOf(to)
	const scale = (x: number, y: number) => ({
		transform: `translate(${px}px, ${py}px) scale(${x}, ${y}) translate(${-px}px, ${-py}px)`
	})
	const ratio = (a: number, b: number) => (b > 0 ? a / b : 1)
	return [scale(ratio(from.width, to.width), ratio(from.height, to.height)), scale(1, 1)]
}

/** The ends of a line at progress `s`, around its final pivot like `sizeKeyframes` */
export function lineAt(
	from: LineObject | ConnectorObject,
	to: LineObject | ConnectorObject,
	s: number
): [Point, Point] {
	const { x, y } = boxAroundPivot(
		to,
		lerp(from.width, to.width, s),
		lerp(from.height, to.height, s)
	)
	const ends = (line: LineObject | ConnectorObject) =>
		lineEnds(line, { x: 0, y: 0, width: line.width, height: line.height })
	const a = ends(from)
	const b = ends(to)
	const end = (i: 0 | 1): Point => [x + lerp(a[i][0], b[i][0], s), y + lerp(a[i][1], b[i][1], s)]
	return [end(0), end(1)]
}

/** Colours as CSS values; a missing one (a gradient) cannot be animated and switches at once */
export type Colours = Partial<
	Record<
		'fill' | 'stroke' | 'color' | 'fillOpacity' | 'strokeOpacity' | 'opacity',
		string | number
	>
>

const paint = (color: string) => (color === 'none' ? 'transparent' : color)

export function shapeColours(style: ResolvedShapeStyle): Colours {
	return {
		fill: style.fillGradient ? undefined : paint(style.fill),
		stroke: paint(style.stroke),
		fillOpacity: style.fillOpacity,
		strokeOpacity: style.strokeOpacity
	}
}

export function colourKeyframes(from: Colours, to: Colours): Keyframe[] | null {
	const a: Keyframe = {}
	const b: Keyframe = {}
	for (const key of Object.keys(to) as Array<keyof Colours>) {
		if (from[key] === undefined || to[key] === undefined || from[key] === to[key]) continue
		a[key] = from[key]
		b[key] = to[key]
	}
	return Object.keys(a).length ? [a, b] : null
}

// ============================================================================
// Effects
// ============================================================================

/** What an object covers on the slide, and the point it turns and grows around */
interface EffectBounds extends Bounds {
	origin: Point
}

export function effectBounds(object: PrezilloObject): EffectBounds {
	const { x, y, width, height, rotation } = object
	const origin = pivotOf(object)
	const corners: Point[] = isLine(object)
		? lineEnds(object)
		: [
				[x, y],
				[x + width, y],
				[x, y + height],
				[x + width, y + height]
			]
	const center = { x: origin[0], y: origin[1] }
	const turned = corners.map(([cx, cy]) => rotatePoint({ x: cx, y: cy }, center, rotation))
	const xs = turned.map((corner) => corner.x)
	const ys = turned.map((corner) => corner.y)
	const left = Math.min(...xs)
	const top = Math.min(...ys)
	return {
		x: left,
		y: top,
		width: Math.max(...xs) - left,
		height: Math.max(...ys) - top,
		origin
	}
}

/** Room for what is drawn outside the bounds: stroke, arrows, shadow */
const MARGIN = 50

/** How far the object is moved to be just outside the slide, on the side `dir` */
function outside(dir: StoredEffect['dir'], bounds: EffectBounds, view: View): Point {
	switch (dir) {
		case 'l':
			return [Math.min(0, view.x - bounds.x - bounds.width - MARGIN), 0]
		case 'r':
			return [Math.max(0, view.x + view.width - bounds.x + MARGIN), 0]
		case 'u':
			return [0, Math.min(0, view.y - bounds.y - bounds.height - MARGIN)]
		default:
			return [0, Math.max(0, view.y + view.height - bounds.y + MARGIN)]
	}
}

/** `clip-path` that leaves nothing but the edge on the side `dir`, and the one that shows all */
function wipeClips(dir: StoredEffect['dir']): [string, string] {
	const near = `${-MARGIN}px`
	const closed = `calc(100% + ${MARGIN}px)`
	// Text can overflow its box by any amount; on this axis that costs no time
	const across = `calc(-100% - ${MARGIN}px)`
	const inset = (far: string) => {
		switch (dir) {
			case 'r':
				return `inset(${across} ${near} ${across} ${far})`
			case 'u':
				return `inset(${near} ${across} ${far} ${across})`
			case 'd':
				return `inset(${far} ${across} ${near} ${across})`
			default:
				return `inset(${across} ${far} ${across} ${near})`
		}
	}
	return [inset(closed), inset(near)]
}

/** The effects that make an object appear, or disappear when played backwards */
function appearKeyframes(
	effect: StoredEffect,
	bounds: EffectBounds,
	view: View
): Keyframe[] | null {
	const [ox, oy] = bounds.origin
	switch (effect.e) {
		case 'highlight':
		case 'para':
			return null
		case 'fly': {
			const [x, y] = outside(effect.dir, bounds, view)
			return [
				{ transform: `translate(${x}px, ${y}px)` },
				{ transform: 'translate(0px, 0px)' }
			]
		}
		case 'grow':
			return [0, 1].map((scale) => ({
				transform: `translate(${ox}px, ${oy}px) scale(${scale}) translate(${-ox}px, ${-oy}px)`
			}))
		case 'wipe':
			return wipeClips(effect.dir).map((clipPath) => ({ clipPath }))
		case 'draw':
			// With `pathLength="1"`. The inside fades to whatever opacity it has
			return [
				{ strokeDasharray: '1', strokeDashoffset: 1, fillOpacity: 0 },
				{ strokeDasharray: '1', strokeDashoffset: 0 }
			]
		// `fade`, and what a newer client may add
		default:
			return [{ opacity: 0 }, { opacity: 1 }]
	}
}

/**
 * `draw` belongs on the shape elements, the others on the effect group. `null` = nothing to play:
 * an effect that is part of the rendered state (`highlight`, `para`), or one that needs `m` and has
 * none.
 */
export function effectKeyframes(
	effect: StoredEffect,
	bounds: EffectBounds,
	view: View
): Keyframe[] | null {
	const [ox, oy] = bounds.origin
	const around = (transform: string) =>
		`translate(${ox}px, ${oy}px) ${transform} translate(${-ox}px, ${-oy}px)`
	switch (effect.e) {
		case 'pulse':
			return [1, 1.1, 1].map((scale) => ({ transform: around(`scale(${scale})`) }))
		case 'shake': {
			const size = view.width / 100
			const upright = effect.dir === 'u' || effect.dir === 'd'
			return [0, -size, size, -size, size, 0].map((by) => ({
				transform: upright ? `translate(0px, ${by}px)` : `translate(${by}px, 0px)`
			}))
		}
		case 'spin':
			return [0, effect.dir === 'l' ? -360 : 360].map((angle) => ({
				transform: around(`rotate(${angle}deg)`)
			}))
	}
	if (effect.m !== 'in' && effect.m !== 'out') return null
	const keyframes = appearKeyframes(effect, bounds, view)
	return effect.m === 'out' ? (keyframes?.reverse() ?? null) : keyframes
}

/** Whether `draw` can trace the object's outline; it is a fade otherwise */
export function isDrawable(type: ObjectType, style: ResolvedShapeStyle): boolean {
	return (
		['rect', 'ellipse', 'line', 'connector', 'path', 'polygon'].includes(type) &&
		style.stroke !== 'none' &&
		style.stroke !== 'transparent' &&
		style.strokeWidth > 0 &&
		!style.strokeDasharray
	)
}

/**
 * When the object is seen during the step: from the start of an `in` effect, until the end of an
 * `out` effect. Hiding or showing by hand counts as an effect if there is none. `duration` is in ms
 * from the start of the step; after it the rendered state holds. `null` = it holds from the start.
 */
export function visibilityKeyframes(
	wasHidden: boolean,
	isHidden: boolean,
	change: StoredChange | undefined,
	effects: StoredEffect[]
): { keyframes: Keyframe[]; duration: number } | null {
	const events = effects
		.filter(({ m }) => m === 'in' || m === 'out')
		.map((effect) => {
			const hidden = effect.m === 'out'
			return { at: hidden ? endOf(effect) : startOf(effect), hidden }
		})
	if (!events.length && change && wasHidden !== isHidden) {
		events.push({ at: isHidden ? endOf(change) : startOf(change), hidden: isHidden })
	}
	events.sort((a, b) => a.at - b.at)
	const duration = events.at(-1)?.at
	if (!duration) return null
	return {
		keyframes: [{ at: 0, hidden: wasHidden }, ...events].map(({ at, hidden }) => ({
			visibility: hidden ? 'hidden' : 'visible',
			offset: at / duration,
			easing: 'step-end'
		})),
		duration
	}
}

// vim: ts=4
