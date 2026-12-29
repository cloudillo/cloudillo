// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The animation engine of steps: camera, keyframes, durations, and playing a step on a slide */

import * as Y from 'yjs'

import {
	type Camera,
	cameraKeyframes,
	cameraOf,
	cameraTransform,
	fitCamera,
	flight,
	MAX_ZOOM,
	MIN_ZOOM,
	resizeCamera
} from '../animation/camera'
import { positionDuration } from '../animation/duration'
import {
	colourKeyframes,
	ease,
	effectBounds,
	effectKeyframes,
	motionKeyframes,
	type Pose,
	reduceMotion,
	sizeKeyframes,
	visibilityKeyframes
} from '../animation/keyframes'
import { type ObjectState, type PlayStepOptions, playStep } from '../animation/play'
import {
	buildPositions,
	DEFAULT_SHAPE_STYLE,
	DEFAULT_TEXT_STYLE,
	getOrCreateDocument,
	type PrezilloObject,
	type StoredChange,
	type StoredEffect,
	type StoredObject,
	type StoredStepEntry
} from '../crdt'

// A slide that is not at the origin
const VIEW = { x: 2000, y: 100, width: 1920, height: 1080 }
const POSE: Pose = {
	x: 2100,
	y: 200,
	width: 100,
	height: 50,
	rotation: 0,
	pivotX: 0.5,
	pivotY: 0.5,
	opacity: 1
}

type Point = [number, number]

/** Where a CSS transform list of translate, rotate and scale takes a point */
function transformPoint(transform: unknown, point: Point): Point {
	return [...String(transform).matchAll(/(\w+)\(([^)]*)\)/g)].reduceRight<Point>(
		([x, y], [, name, args]) => {
			const [a, b = a] = args.split(',').map(Number.parseFloat)
			if (name === 'translate') return [x + a, y + b]
			if (name === 'scale') return [x * a, y * b]
			const angle = (a * Math.PI) / 180
			return [
				x * Math.cos(angle) - y * Math.sin(angle),
				x * Math.sin(angle) + y * Math.cos(angle)
			]
		},
		point
	)
}

function expectPoint(actual: Point, expected: Point) {
	expect(actual[0]).toBeCloseTo(expected[0], 6)
	expect(actual[1]).toBeCloseTo(expected[1], 6)
}

/** The value of a two-keyframe animation in px at progress `s` */
function between(keyframes: Keyframe[], name: string, s: number): number {
	const [a, b] = keyframes.map((keyframe) => Number.parseFloat(String(keyframe[name])))
	return a + (b - a) * s
}

const pivot = (o: Pose): Point => [o.x + o.width * o.pivotX, o.y + o.height * o.pivotY]

describe('ease', () => {
	it('is smooth, bouncy or linear', () => {
		expect(ease(undefined, 0.25)).toBeCloseTo(0.25 ** 2 * (3 - 0.5))
		expect(ease('l', 0.3)).toBeCloseTo(0.3)
		expect(ease('b', 0.8)).toBeGreaterThan(1.05)
	})
})

describe('camera', () => {
	const whole = cameraOf(VIEW, undefined)

	it('places a stored camera relative to the slide', () => {
		expect(whole).toEqual({ x: 2960, y: 640, w: 1920, r: 0 })
		expect(cameraOf(VIEW, { c: [100, 200], z: 4 })).toEqual({ x: 2100, y: 300, w: 480, r: 0 })
	})

	it('brings the centre of the camera to the centre of the slide', () => {
		const cam = cameraOf(VIEW, { c: [100, 200], z: 4, r: 30 })
		expectPoint(transformPoint(cameraTransform(VIEW, cam), [2100, 300]), [2960, 640])
		expectPoint(transformPoint(cameraTransform(VIEW, whole), [2100, 300]), [2100, 300])
	})

	it('fits bounds with a margin, in the proportions of the slide', () => {
		const wide = fitCamera(VIEW, { x: 2100, y: 200, width: 400, height: 100 }, 0.05)
		expect(wide.c).toEqual([300, 150])
		expect(1920 / wide.z).toBeCloseTo(440)
		const tall = fitCamera(VIEW, { x: 2100, y: 200, width: 100, height: 400 }, 0.05)
		expect(1080 / tall.z).toBeCloseTo(440)
		// A single point
		expect(fitCamera(VIEW, { x: 2000, y: 100, width: 0, height: 0 }, 0.05).z).toBe(MAX_ZOOM)
	})

	it.each([0, 30, -120])('resizes from a corner, the opposite one stays (%s°)', (r) => {
		const stored = { c: [900, 500] as Point, z: 2, r }
		/** A corner of the frame, relative to the slide */
		const cornerOf = ({ c, z }: { c: Point; z: number }, sx: number, sy: number) =>
			transformPoint(`translate(${c[0]}px, ${c[1]}px) rotate(${r}deg)`, [
				(sx * 960) / z,
				(sy * 540) / z
			])
		for (const [sx, sy] of [
			[-1, -1],
			[1, -1],
			[1, 1],
			[-1, 1]
		] as const) {
			// A quarter of the diagonal outwards
			const from = cornerOf(stored, sx, sy)
			const to: Point = [
				from[0] + (from[0] - stored.c[0]) / 2,
				from[1] + (from[1] - stored.c[1]) / 2
			]
			const next = resizeCamera(VIEW, stored, [sx, sy], to[0] - from[0], to[1] - from[1])
			expect(next.z).toBeCloseTo(1.6)
			expectPoint(cornerOf(next, -sx, -sy), cornerOf(stored, -sx, -sy))
			expectPoint(cornerOf(next, sx, sy), to)
		}
	})

	it('keeps the zoom in its limits', () => {
		const stored = { c: [960, 540] as Point, z: 1 }
		expect(resizeCamera(VIEW, stored, [1, 1], -9999, -9999).z).toBe(MAX_ZOOM)
		expect(resizeCamera(VIEW, stored, [1, 1], 99999, 99999).z).toBe(MIN_ZOOM)
	})

	it('pulls back between distant places only', () => {
		const a: Camera = { x: 100, y: 100, w: 200, r: 0 }
		const widest = (b: Camera) => {
			const fly = flight(a, b)
			return Math.max(...Array.from({ length: 21 }, (_, i) => fly(i / 20).w))
		}
		expect(widest({ ...a, x: 1800 })).toBeGreaterThan(400)
		expect(widest({ ...a, x: 110 })).toBeLessThan(202)
	})

	it.each([
		['far', { x: 1800, y: 900, w: 300, r: 40 }],
		['zoom out', { x: 960, y: 540, w: 1920, r: 0 }],
		['zoom in place', { x: 100, y: 100, w: 800, r: 0 }],
		['a hair away', { x: 100.00001, y: 100, w: 1920, r: 0 }]
	])('arrives (%s)', (_, b) => {
		const a: Camera = { x: 100, y: 100, w: 200, r: 10 }
		const fly = flight(a, b)
		for (const key of ['x', 'y', 'w', 'r'] as const) {
			expect(fly(0)[key]).toBeCloseTo(a[key], 3)
			expect(fly(1)[key]).toBeCloseTo(b[key], 3)
			expect(Number.isFinite(fly(0.5)[key])).toBe(true)
		}
		const keyframes = cameraKeyframes(VIEW, a, b)
		expect(keyframes[0].transform).toBe(cameraTransform(VIEW, a))
		expect(keyframes.at(-1)?.transform).toBe(cameraTransform(VIEW, b))
	})
})

describe('changes', () => {
	it('gives no keyframes when nothing changes', () => {
		expect(motionKeyframes(POSE, POSE)).toBeNull()
		expect(sizeKeyframes('rect', POSE, { ...POSE, x: 0 })).toBeNull()
		expect(colourKeyframes({ fill: 'red' }, { fill: 'red' })).toBeNull()
	})

	it('moves, resizes and turns around a pivot off the centre at once', () => {
		const from: Pose = { ...POSE, rotation: 20, pivotX: 0.2, pivotY: 1 }
		const to: Pose = { ...from, x: 2500, y: 300, width: 400, height: 90, rotation: 80 }
		// Linear and an odd frame at each end: frame i is at i / 29
		const motion = motionKeyframes(from, to, { cv: 'l' }) as Keyframe[]
		expect(motion.length).toBeLessThanOrEqual(30)
		const size = sizeKeyframes('rect', from, to) as Keyframe[]
		const final = `translate(${pivot(to).join('px, ')}px) rotate(${to.rotation}deg) translate(${pivot(
			to
		)
			.map((v) => -v)
			.join('px, ')}px)`

		for (const frame of [0, 14, 15, 29]) {
			const s = frame / 29
			const mix = (key: keyof Pose) => from[key] + (to[key] - from[key]) * s
			// What the slide draws: the corners of the resized box, in the final rotation, displaced
			const [x, y, width, height] = ['x', 'y', 'width', 'height'].map((name) =>
				between(size, name, s)
			)
			const pivotNow: Point = [0, 1].map(
				(i) => pivot(from)[i] + (pivot(to)[i] - pivot(from)[i]) * s
			) as Point
			const wanted = `translate(${pivotNow.join('px, ')}px) rotate(${mix('rotation')}deg)`
			expect(width).toBeCloseTo(mix('width'))
			for (const [fx, fy] of [
				[0, 0],
				[1, 0],
				[1, 1]
			]) {
				const drawn = transformPoint(
					motion[frame].transform,
					transformPoint(final, [x + fx * width, y + fy * height])
				)
				const local: Point = [
					(fx - from.pivotX) * mix('width'),
					(fy - from.pivotY) * mix('height')
				]
				expectPoint(drawn, transformPoint(wanted, local))
			}
		}
	})

	it('turns the short way', () => {
		const [first] = motionKeyframes(POSE, { ...POSE, rotation: 350 }) as Keyframe[]
		expect(first.transform).toContain('rotate(10deg)')
	})

	it('follows a curve bent away from the middle of the straight line', () => {
		const to = { ...POSE, x: POSE.x + 200 }
		const bent = motionKeyframes(POSE, to, { p: [0, 100], cv: 'l' }) as Keyframe[]
		const at = (i: number) => transformPoint(bent[i].transform, pivot(to))
		expectPoint(at(0), pivot(POSE))
		expectPoint(at(29), pivot(to))
		expect(at(14)[1] - pivot(to)[1]).toBeGreaterThan(49)
		expect(at(14)[1] - pivot(to)[1]).toBeLessThanOrEqual(50)
	})

	it('resizes by the kind of object', () => {
		const to = { ...POSE, width: 200 }
		expect(sizeKeyframes('ellipse', POSE, to)?.[1]).toEqual({
			cx: '2200px',
			cy: '225px',
			rx: '100px',
			ry: '25px'
		})
		expect(sizeKeyframes('symbol', POSE, to)?.[0].transform).toContain('scale(0.5, 1)')
		expect(sizeKeyframes('line', POSE, to)).toBeNull()
		// The right half of a picture: the whole one is twice as wide and starts a width earlier
		expect(sizeKeyframes('image', POSE, to, [0.5, 0, 0.5, 1])?.[1]).toEqual({
			x: '1900px',
			y: '200px',
			width: '400px',
			height: '50px'
		})
	})

	it('animates solid colours only', () => {
		expect(
			colourKeyframes({ fill: 'red', stroke: 'blue' }, { fill: undefined, stroke: 'green' })
		).toEqual([{ stroke: 'blue' }, { stroke: 'green' }])
	})
})

const object = (patch: object = {}) =>
	({
		id: 'A',
		type: 'rect',
		visible: true,
		locked: false,
		hidden: false,
		...POSE,
		...patch
	}) as PrezilloObject

const LINE = {
	points: [
		[0, 0],
		[100, 50]
	],
	type: 'line'
}

describe('effects', () => {
	const bounds = effectBounds(object())
	const frames = (effect: StoredEffect) => effectKeyframes(effect, bounds, VIEW)

	it('covers what is drawn, turned around the pivot', () => {
		expect(bounds).toEqual({ x: 2100, y: 200, width: 100, height: 50, origin: [2150, 225] })
		const turned = effectBounds(object({ rotation: 90 }))
		expect(turned.width).toBeCloseTo(50)
		expect(turned.height).toBeCloseTo(100)
	})

	it.each(['fade', 'fly', 'grow', 'wipe', 'draw'])('plays %s backwards on the way out', (e) => {
		const shown = frames({ e, m: 'in' })
		expect(shown).toHaveLength(2)
		expect(frames({ e, m: 'out' })).toEqual([...(shown as Keyframe[])].reverse())
		expect(frames({ e })).toBeNull()
	})

	it('flies in from outside the slide', () => {
		const from = (dir: StoredEffect['dir']) =>
			transformPoint(frames({ e: 'fly', m: 'in', dir })?.[0].transform, [0, 0])
		expect(from('l')[0] + bounds.x + bounds.width).toBeLessThan(VIEW.x)
		expect(from('r')[0] + bounds.x).toBeGreaterThan(VIEW.x + VIEW.width)
		expect(from('u')[1] + bounds.y + bounds.height).toBeLessThan(VIEW.y)
		expect(from('d')[1] + bounds.y).toBeGreaterThan(VIEW.y + VIEW.height)
	})

	it('ends attention effects where they began', () => {
		for (const e of ['pulse', 'shake']) {
			const keyframes = frames({ e }) as Keyframe[]
			expect(keyframes.at(-1)).toEqual(keyframes[0])
		}
		expect(frames({ e: 'spin' })?.[1].transform).toContain('rotate(360deg)')
	})

	it('has nothing to play for effects that are rendered', () => {
		for (const e of ['highlight', 'para']) expect(frames({ e, m: 'in' })).toBeNull()
	})

	it('fades for an effect it does not know', () => {
		expect(frames({ e: 'explode', m: 'in' })).toEqual([{ opacity: 0 }, { opacity: 1 }])
		expect(frames({ e: 'explode', m: 'out' })).toEqual([{ opacity: 1 }, { opacity: 0 }])
	})

	it('reduces motion to switches and fades', () => {
		const camera = { c: [1, 2] as [number, number], z: 2, d: 900 }
		const effect = (value: StoredEffect, i: number) => ({ key: `s/A/${i}`, effect: value })
		const reduced = reduceMotion({
			changes: new Map([['A', { set: { r: 90 }, at: 300, d: 2000 }]]),
			effects: new Map([
				[
					'A',
					[
						{ e: 'fly', m: 'in' as const, at: 100, n: 3 },
						{ e: 'spin', n: 0 },
						{ e: 'highlight' },
						{ e: 'para', m: 'in' as const }
					].map(effect)
				],
				['B', [effect({ e: 'pulse' }, 0)]]
			]),
			camera
		})
		expect(reduced.changes.get('A')).toEqual({ set: { r: 90 }, at: 300, d: 1 })
		expect(reduced.effects.get('A')?.map((item) => item.effect)).toEqual([
			{ e: 'fade', m: 'in', at: 100 },
			{ e: 'highlight' },
			{ e: 'para', m: 'in' }
		])
		expect(reduced.effects.has('B')).toBe(false)
		expect(reduced.camera).toBe(camera)
	})

	it('shows an object from its entrance to the end of its exit', () => {
		const states = (keyframes?: Keyframe[]) =>
			keyframes?.map(({ offset, visibility }) => [offset, visibility])
		const enter: StoredEffect = { e: 'fade', m: 'in', at: 100, d: 200 }
		const exit: StoredEffect = { e: 'fade', m: 'out', at: 500, d: 500 }

		const both = visibilityKeyframes(true, true, undefined, [enter, exit])
		expect(both?.duration).toBe(1000)
		expect(states(both?.keyframes)).toEqual([
			[0, 'hidden'],
			[0.1, 'visible'],
			[1, 'hidden']
		])
		const leaving = visibilityKeyframes(false, true, undefined, [exit])
		expect(states(leaving?.keyframes)).toEqual([
			[0, 'visible'],
			[1, 'hidden']
		])
		expect(visibilityKeyframes(true, false, undefined, [{ e: 'fade', m: 'in' }])).toBeNull()
		expect(visibilityKeyframes(false, false, undefined, [{ e: 'pulse' }])).toBeNull()
		// Hidden by hand
		expect(visibilityKeyframes(false, true, { set: { hid: true } }, [])?.duration).toBe(600)
	})
})

describe('positionDuration', () => {
	it('is the end of the last timed entry, and 0 for a paragraph or a highlight', () => {
		const yDoc = new Y.Doc()
		const doc = getOrCreateDocument(yDoc, false)
		doc.v.set('V1', { name: 'V1', width: 1920, height: 1080 })
		doc.vo.push(['V1'])
		for (const [id, t] of [
			['A', 'R'],
			['T', 'T']
		]) {
			doc.o.set(id, { t, vi: 'V1', xy: [0, 0], wh: [10, 10] } as StoredObject)
			doc.r.push([[0, id]])
		}
		doc.rt.set('T', new Y.Text('one\ntwo'))
		;['s1', 's2', 's3', 's4', 's5'].forEach((id, k) => {
			doc.sp.set(id, { v: 'V1', k })
		})
		const entry = (key: string, value: StoredStepEntry) => doc.se.set(key, value)
		entry('s1/A', { at: 100, set: { o: 0.5 } })
		entry('s1/A/a', { e: 'pulse', at: 200, d: 300, n: 3 })
		entry('s1/@camera', { c: [0, 0], z: 2, d: 900 })
		entry('s2/T/a', { e: 'para', d: 400 })
		entry('s3/A/a', { e: 'spin', d: 700, n: 0 })

		entry('s5/A/a', { e: 'highlight' })

		const positions = buildPositions(doc, 'V1')
		const durations = [0, 1, 2, 3, 4, 5, 6, 7].map((position) =>
			positionDuration(doc, 'V1', positions, position)
		)
		expect(durations).toEqual([0, 1100, 0, 0, 700, 0, 0, 0])
	})
})

interface FakeAnimation {
	element: Element
	keyframes: Keyframe[]
	options: KeyframeAnimationOptions
	currentTime: number
	finished: boolean
	cancelled: boolean
}

describe('playStep', () => {
	let animations: FakeAnimation[]
	let frame: FrameRequestCallback | undefined
	const requestFrame = window.requestAnimationFrame
	const cancelFrame = window.cancelAnimationFrame

	beforeEach(() => {
		animations = []
		frame = undefined
		// jsdom has no animations
		Element.prototype.animate = function (keyframes, options) {
			const animation = {
				element: this,
				keyframes: keyframes as Keyframe[],
				options: options as KeyframeAnimationOptions,
				currentTime: 0,
				finished: false,
				cancelled: false,
				finish() {
					if (this.options.iterations === Number.POSITIVE_INFINITY) {
						throw new Error('InvalidStateError')
					}
					this.finished = true
				},
				cancel() {
					this.cancelled = true
				}
			}
			animations.push(animation)
			return animation as unknown as Animation
		}
		window.requestAnimationFrame = (callback) => {
			frame = callback
			return 1
		}
		window.cancelAnimationFrame = () => {
			frame = undefined
		}
	})

	afterEach(() => {
		// biome-ignore lint/suspicious/noExplicitAny: removes the stub
		delete (Element.prototype as any).animate
		window.requestAnimationFrame = requestFrame
		window.cancelAnimationFrame = cancelFrame
	})

	const state = (patch: object = {}, style: object = {}): ObjectState => ({
		object: object(patch),
		style: { ...DEFAULT_SHAPE_STYLE, ...style },
		textStyle: DEFAULT_TEXT_STYLE
	})

	function play(
		before: ObjectState,
		after: ObjectState,
		{ change, effects = [] }: { change?: StoredChange; effects?: StoredEffect[] },
		rest: Partial<PlayStepOptions> = {},
		shape = '<rect data-anim-shape="A" fill="red" stroke="blue"/>'
	) {
		const root = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
		root.innerHTML = `<g data-anim-camera=""><g data-anim-move="A"><g data-anim-fx="A">${shape}</g></g></g>`
		const playback = playStep({
			root,
			view: VIEW,
			before: { objects: new Map([['A', before]]) },
			after: { objects: new Map([['A', after]]) },
			entries: {
				changes: new Map(change ? [['A', change]] : []),
				effects: new Map([['A', effects.map((effect, i) => ({ key: `s/A/${i}`, effect }))]])
			},
			...rest
		})
		const on = (name: string) =>
			animations.filter(({ element }) => element.hasAttribute(`data-anim-${name}`))
		return { root, playback, on }
	}

	it('lets a later pulse not override an entrance', () => {
		const { on } = play(state({ hidden: true }), state(), {
			effects: [
				{ e: 'fly', m: 'in', dir: 'l' },
				{ e: 'pulse', at: 600 }
			]
		})
		expect(on('fx').map(({ options }) => [options.fill, options.composite])).toEqual([
			['backwards', 'replace'],
			['none', 'add']
		])
		// Visible from the start, as rendered
		expect(on('move')).toEqual([])
	})

	it('plays an entrance and an exit in one step', () => {
		const hidden = state({ hidden: true })
		const { on } = play(hidden, hidden, {
			effects: [
				{ e: 'fade', m: 'in', d: 500 },
				{ e: 'fade', m: 'out', at: 1500, d: 500 }
			]
		})
		expect(on('fx').map(({ options }) => options.fill)).toEqual(['backwards', 'none'])
		const [visibility] = on('move')
		expect(visibility.options).toMatchObject({ delay: 0, duration: 2000 })
		expect(visibility.keyframes.map((keyframe) => keyframe.visibility)).toEqual([
			'hidden',
			'visible',
			'hidden'
		])
	})

	it('fades an object hidden by hand', () => {
		const { on } = play(state(), state({ hidden: true }), { change: { set: { hid: true } } })
		const [visibility, motion] = on('move')
		expect(visibility.options.duration).toBe(600)
		expect(motion.keyframes[0]).toEqual({ opacity: 1 })
		expect(motion.keyframes.at(-1)).toEqual({ opacity: 0 })
	})

	it('finishes all but endless effects, and cancels those too', () => {
		const { playback } = play(state(), state({ x: 0 }), {
			change: { set: { xy: [0, 0] } },
			effects: [{ e: 'spin', at: 300, n: 0 }]
		})
		expect(animations).toHaveLength(2)
		const [motion, spin] = animations
		playback.finish()
		expect([motion.finished, spin.finished, spin.cancelled]).toEqual([true, false, false])
		// No more waiting for its start
		expect(spin.currentTime).toBe(300)
		playback.cancel()
		expect([motion.cancelled, spin.cancelled]).toEqual([true, true])
	})

	it('does not colour the frame of an image inside', () => {
		const { on } = play(
			state({ type: 'image' }, { fill: '#000000', stroke: '#000000' }),
			state({ type: 'image' }, { fill: '#ffffff', stroke: '#ffffff' }),
			{ change: { set: {} } },
			{},
			'<rect data-anim-shape="A" fill="none" stroke="#ffffff"/>'
		)
		expect(on('shape').map(({ keyframes }) => Object.keys(keyframes[0]))).toEqual([['stroke']])
	})

	it('fades a stroke that is removed', () => {
		const { on } = play(
			state({}, { stroke: '#ff0000' }),
			state({}, { stroke: 'none' }),
			{ change: { set: {} } },
			{},
			'<rect data-anim-shape="A" fill="red" stroke="none"/>'
		)
		expect(on('shape').map(({ keyframes }) => keyframes)).toEqual([
			[{ stroke: '#ff0000' }, { stroke: 'transparent' }]
		])
	})

	it('draws a solid outline, and fades a dashed one', () => {
		const effects: StoredEffect[] = [{ e: 'draw', m: 'in' }]
		const solid = play(state({ hidden: true }), state(), { effects })
		expect(solid.on('shape')[0].keyframes[0].strokeDashoffset).toBe(1)
		expect(solid.root.querySelector('[pathLength]')).not.toBeNull()
		solid.playback.cancel()
		expect(solid.root.querySelector('[pathLength]')).toBeNull()

		animations = []
		const dashed = play(state(), state({}, { strokeDasharray: '5 5' }), { effects })
		expect(dashed.on('shape')).toEqual([])
		expect(dashed.on('fx')[0].keyframes[0]).toEqual({ opacity: 0 })
	})

	it('fades and switches with reduced motion', () => {
		const { on } = play(
			state({ hidden: true }),
			state({ x: 0 }),
			{
				change: { set: { xy: [0, 0] }, at: 200, d: 900 },
				effects: [{ e: 'fly', m: 'in' }, { e: 'shake' }]
			},
			{ reducedMotion: true }
		)
		expect(on('fx').map(({ keyframes }) => keyframes)).toEqual([
			[{ opacity: 0 }, { opacity: 1 }]
		])
		expect(on('move').at(-1)?.options).toMatchObject({ delay: 200, duration: 1 })
	})

	it('replaces the camera flight by a fade with reduced motion', () => {
		const camera = { c: [100, 100] as [number, number], z: 3, at: 200, d: 2000 }
		const run = (reducedMotion: boolean) => {
			animations = []
			play(
				state(),
				state(),
				{},
				{
					before: { objects: new Map() },
					after: { objects: new Map(), camera },
					entries: { changes: new Map(), effects: new Map(), camera },
					reducedMotion
				}
			)
			return animations.map(({ options, keyframes }) => [
				Object.keys(keyframes[0]).join(),
				options.delay,
				options.duration,
				options.fill
			])
		}
		expect(run(false)).toEqual([['transform', 200, 2000, 'backwards']])
		expect(run(true)).toEqual([
			['transform', 0, 200, 'backwards'],
			['opacity', 200, 300, 'none']
		])
	})

	describe('lines', () => {
		const before = state(LINE)
		// Longer to both sides of its pivot, and moved to the right
		const after = state({
			...LINE,
			x: 2300,
			width: 300,
			points: [
				[0, 0],
				[300, 50]
			]
		})
		const shape =
			'<line data-anim-shape="A" x1="2300" y1="200" x2="2600" y2="250" stroke="blue"/>'
		const change: StoredChange = { set: {}, cv: 'l', d: 100, at: 50 }
		const x = (root: Element) =>
			['x1', 'x2'].map((name) => Number(root.querySelector('line')?.getAttribute(name)))

		it('redraws until the end', () => {
			const { root } = play(before, after, { change }, {}, shape)
			expect(x(root)).toEqual([2400, 2500])
			frame?.(1000)
			expect(x(root)).toEqual([2400, 2500])
			frame?.(1100)
			expect(x(root)[0]).toBeCloseTo(2350)
			frame = undefined
			const { root: other, playback } = play(before, after, { change }, {}, shape)
			playback.finish()
			expect(x(other)).toEqual([2300, 2600])
			expect(frame).toBeUndefined()
		})

		it('stops by itself', () => {
			const { root } = play(before, after, { change }, {}, shape)
			frame?.(1000)
			const last = frame
			frame = undefined
			last?.(1150)
			expect(x(root)).toEqual([2300, 2600])
			expect(frame).toBeUndefined()
		})

		it('leaves what React wrote in the meantime', () => {
			const { root, playback } = play(before, after, { change }, {}, shape)
			// Back during the delay: React writes just what the script had drawn last
			root.querySelector('line')?.setAttribute('x1', '2400')
			playback.cancel()
			expect(x(root)).toEqual([2400, 2600])
		})
	})
})

// vim: ts=4
