// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The slide as it looks after some of its steps, editing it at a step through the ordinary
 * operations, and the positions the show stops at.
 */

import * as Y from 'yjs'

import { collectClipboard, pasteClipboard } from '../clipboard'
import {
	addEffect,
	addObject,
	anchorAt,
	buildPositions,
	cameraKey,
	changeKey,
	createObject,
	createPositionDoc,
	createStepDoc,
	detachInstance,
	duplicateObject,
	expandObject,
	getCameraAt,
	getObjectsInViewInZOrder,
	getOrCreateDocument,
	resetPropertyGroup,
	resizeObject,
	resolveObject,
	resolvePosition,
	resolveShapeStyle,
	resolveTextStyle,
	type StepPosition,
	toggleObjectHidden,
	toggleObjectVisibility,
	toObjectId,
	toTemplateId,
	toViewId,
	updateObject,
	updateObjectPageAssociation,
	updateObjectPosition,
	updateObjectShapeStyle,
	updateObjectTextStyle
} from '../crdt'
import type { StoredChange, StoredObject, StoredStepEntry } from '../crdt/stored-types'

const V1 = toViewId('V1')
const V2 = toViewId('V2')
const TPL = toTemplateId('TPL')
const A = toObjectId('A')
const T = toObjectId('T')
const LINE = toObjectId('LINE')
const PROTO = toObjectId('P')
const INST = toObjectId('I')
const OTHER = toObjectId('C')

/**
 * On V1 with steps s1, s2, s3: rect A, text T, line LINE and I, an instance of the template object P.
 * On V2: rect C.
 */
function load() {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, false)
	for (const id of [V1, V2]) {
		doc.v.set(id, { name: id, width: 1920, height: 1080, tpl: TPL })
		doc.vo.push([id])
	}
	doc.tpl.set(TPL, { n: 'Template', w: 1920, h: 1080 })
	const protos = new Y.Array<string>()
	protos.push([PROTO])
	doc.tpo.set(TPL, protos)

	const add = (id: string, record: object) => {
		doc.o.set(id, record as StoredObject)
		doc.r.push([[0, id]])
	}
	const box = { xy: [0, 0], wh: [10, 10] }
	add(PROTO, { t: 'R', xy: [1, 2], wh: [30, 40], r: 10, s: { f: '#111111', sw: 3 } })
	add(A, { t: 'R', vi: V1, ...box, s: { f: '#ffffff', sw: 2 } })
	add(T, { t: 'T', vi: V1, ...box })
	doc.rt.set(T, new Y.Text('one\ntwo\nthree'))
	add(LINE, {
		t: 'L',
		vi: V1,
		...box,
		pts: [
			[0, 0],
			[10, 10]
		]
	})
	add(INST, { t: 'R', vi: V1, proto: PROTO })
	add(OTHER, { t: 'R', vi: V2, ...box })
	;['s1', 's2', 's3'].forEach((id, k) => {
		doc.sp.set(id, { v: V1, k })
	})

	const raw = (key: string, value: unknown) => doc.se.set(key, value as StoredStepEntry)
	const at = (stepId: string) => createStepDoc(doc, V1, stepId)
	const set = (stepId: string, id: string) =>
		(doc.se.get(changeKey(stepId, id)) as StoredChange | undefined)?.set
	const effectsOf = (id: string) =>
		[...doc.se.entries()]
			.filter(([key]) => key.split('/')[1] === id && key.split('/').length === 3)
			.map(([key, effect]) => [key.split('/')[0], effect])
	/** Shown, hidden, or not listed at each position 0..3 */
	const visibility = (id: string) =>
		[0, 1, 2, 3].map((count) => {
			const objects = getObjectsInViewInZOrder(createPositionDoc(doc, V1, count), V1)
			const object = objects.find((o) => o.id === id)
			return object ? !object.hidden && object.visible : undefined
		})
	return { yDoc, doc, raw, at, set, effectsOf, visibility }
}

describe('state after steps', () => {
	it('inherits changes from step to step', () => {
		const { doc, raw, at } = load()
		raw('s1/A', { set: { xy: [5, 5], s: { f: '#aa0000' } } })
		raw('s2/A', { set: { o: 0.5 } })
		raw('s3/A', { set: { xy: [9, 9], o: null, s: { f: null } } })
		const base = doc.o.get(A)
		expect(createPositionDoc(doc, V1, 0).o.get(A)).toEqual(base)
		expect(['s1', 's2', 's3'].map((id) => at(id).o.get(A))).toEqual([
			{ ...base, xy: [5, 5], s: { f: '#aa0000', sw: 2 } },
			{ ...base, xy: [5, 5], o: 0.5, s: { f: '#aa0000', sw: 2 } },
			{ ...base, xy: [9, 9], s: { sw: 2 } }
		])
		expect(at('s1').o.get('missing')).toBeUndefined()
	})

	it('shows base edits below a change', () => {
		const { yDoc, doc, raw, at } = load()
		raw('s1/A', { set: { xy: [5, 5] } })
		updateObject(yDoc, doc, A, { x: 100, width: 77 })
		expect(at('s1').o.get(A)).toMatchObject({ xy: [5, 5], wh: [77, 10] })
	})

	it('skips broken entries and fields a step cannot change', () => {
		const { doc, raw, at } = load()
		const line = doc.o.get(LINE)
		raw('s1/A', { set: { xy: [Number.NaN, 0] } })
		raw('s2/A', { set: { xy: null, wh: null, t: 'E', vi: V2, n: 'x' } })
		raw('s1/LINE', { set: { pts: [] } })
		raw('s2/LINE', { set: { pts: null } })
		raw('s1/A/x', { e: 'explode', m: 'in' })
		raw('s1/gone', { set: {} })
		raw('gone/A', { set: { o: 0 } })
		expect(at('s3').o.get(A)).toEqual(doc.o.get(A))
		expect(at('s3').o.get(LINE)).toEqual(line)
		expect(getObjectsInViewInZOrder(createPositionDoc(doc, V1, 3), V1)).toHaveLength(4)
	})

	it('shows a palette slot it does not know in grey', () => {
		const { doc, raw, at } = load()
		const set = { s: { f: { pi: 'zz' }, s: { pi: 'constructor' } }, ts: { fc: { pi: 'zz' } } }
		raw('s1/A', { set })
		const step = at('s1')
		const object = step.o.get(A)!
		expect(resolveShapeStyle(step, object)).toMatchObject({
			fill: '#cccccc',
			stroke: '#cccccc'
		})
		expect(resolveTextStyle(step, object).fill).toBe('#cccccc')
		expect(doc.se.get('s1/A')).toEqual({ set })
	})

	it('lets an instance inherit again', () => {
		const { doc, raw } = load()
		doc.o.set(INST, { ...doc.o.get(INST)!, xy: [50, 50] })
		raw('s1/I', { set: { xy: null } })
		expect(resolveObject(createPositionDoc(doc, V1, 0), INST)!.x).toBe(50)
		expect(resolveObject(createPositionDoc(doc, V1, 1), INST)!.x).toBe(1)
	})

	it('takes the last valid camera', () => {
		const { doc, raw } = load()
		raw(cameraKey('s1'), { c: [1, 2], z: 2 })
		raw(cameraKey('s2'), { c: [1, 2], z: 0 })
		expect([0, 1, 2, 3].map((n) => getCameraAt(doc, V1, n)?.z)).toEqual([undefined, 2, 2, 2])
	})
})

describe('visibility', () => {
	it.each([A, INST])('hides %s before its `in` effect and after its `out` effect', (id) => {
		const { doc, raw, visibility } = load()
		raw(`s2/${id}/x`, { e: 'fade', m: 'in' })
		raw(`s3/${id}/x`, { e: 'fade', m: 'out' })
		expect(visibility(id)).toEqual([false, false, true, false])
		expect(doc.o.get(id)).not.toHaveProperty('hid')
	})

	it('uses the last effect of a step, by time', () => {
		const { raw, visibility } = load()
		raw('s1/A/a', { e: 'fade', m: 'out', at: 900 })
		raw('s1/A/b', { e: 'fade', m: 'in' })
		expect(visibility(A)).toEqual([false, false, false, false])
	})

	it.each([{ hid: true }, { v: false }])(
		'fades in an object hidden by hand before: %j',
		(set) => {
			const { raw, visibility } = load()
			raw('s1/A', { set })
			raw('s3/A/x', { e: 'fade', m: 'in' })
			expect(visibility(A)).toEqual([true, false, false, true])
		}
	)

	it('hides an object before its `in` effect if a step only shows it by hand', () => {
		const { raw, visibility } = load()
		raw('s1/A', { set: { hid: null } })
		raw('s3/A/x', { e: 'fade', m: 'in' })
		expect(visibility(A)).toEqual([false, true, true, true])
	})

	it('shows an instance of a hidden template object', () => {
		const { doc, raw, visibility, at } = load()
		doc.o.set(PROTO, { ...doc.o.get(PROTO)!, hid: true })
		raw('s1/I/x', { e: 'fade', m: 'in' })
		expect(at('s1').o.get(INST)).toHaveProperty('hid', false)
		expect(visibility(INST)).toEqual([false, true, true, true])
	})

	it.each([A, INST])('keeps %s hidden that is hidden on the slide itself', (id) => {
		const { yDoc, doc, raw, visibility } = load()
		doc.o.set(id, { ...doc.o.get(id)!, hid: true })
		raw(`s1/${id}/x`, { e: 'fade', m: 'in' })
		expect(visibility(id)).not.toContain(true)
		addEffect(yDoc, doc, 's2', id, { e: 'pulse' })
		expect(doc.o.get(id)).toHaveProperty('hid', true)
		doc.se.delete(`s1/${id}/x`)
		addEffect(yDoc, doc, 's2', id, { e: 'fade', m: 'in' })
		expect(doc.o.get(id)).not.toHaveProperty('hid')
		expect(visibility(id)).toEqual([false, false, true, true])
	})

	it('fades in again an object hidden on the slide, shown by hand and faded out', () => {
		const { yDoc, doc, raw, visibility } = load()
		doc.o.set(A, { ...doc.o.get(A)!, hid: true })
		raw('s1/A', { set: { hid: null } })
		raw('s2/A/x', { e: 'fade', m: 'out' })
		addEffect(yDoc, doc, 's3', A, { e: 'fade', m: 'in' })
		expect(visibility(A)).toEqual([false, true, false, true])
	})

	it.each<[string, (loaded: ReturnType<typeof load>) => string]>([
		[
			'detached',
			({ yDoc, doc }) => {
				detachInstance(yDoc, doc, INST)
				return INST
			}
		],
		[
			'detached at a step',
			({ yDoc, at }) => {
				detachInstance(yDoc, at('s1'), INST)
				return INST
			}
		],
		['duplicated', ({ yDoc, doc }) => duplicateObject(yDoc, doc, INST)!]
	])('fades in an instance of a hidden template object that was %s', (_name, act) => {
		const loaded = load()
		const { doc, raw, visibility } = loaded
		doc.o.set(PROTO, { ...doc.o.get(PROTO)!, hid: true })
		raw('s2/I/x', { e: 'fade', m: 'in' })
		const id = act(loaded)
		expect(doc.o.get(id)).not.toHaveProperty('proto')
		expect(visibility(id)).toEqual([false, false, true, true])
	})

	it('does not bring back an instance that an old version deleted by hiding it', () => {
		const { doc, raw, visibility } = load()
		doc.o.set(INST, { ...doc.o.get(INST)!, hid: true })
		raw('s3/I', { set: { hid: null } })
		// Hidden on the slide on purpose, and shown by a step
		expect(visibility(INST)).toEqual([false, false, false, true])
		raw('s1/I/x', { e: 'fade', m: 'out' })
		expect(visibility(INST)).toEqual([false, false, false, false])
		doc.se.delete('s1/I/x')
		raw('s1/I', { set: { hid: true } })
		expect(visibility(INST)).toEqual([false, false, false, false])
	})

	it.each([A, INST])('keeps %s listed when an eye button hides it at a step', (id) => {
		for (const toggle of [toggleObjectHidden, toggleObjectVisibility]) {
			const { yDoc, doc, at, visibility } = load()
			const base = doc.o.get(id)
			toggle(yDoc, at('s2'), id)
			expect(doc.o.get(id)).toBe(base)
			expect(visibility(id)).toEqual([true, true, false, false])
			toggle(yDoc, at('s3'), id)
			expect(visibility(id)).toEqual([true, true, false, true])
		}
	})

	it('lists an object with base `v: false` only if a step shows it', () => {
		const { doc, raw, visibility, at } = load()
		doc.o.set(A, { ...doc.o.get(A)!, v: false })
		raw('s1/A', { set: { xy: [1, 1] } })
		raw('s2/A/x', { e: 'fade', m: 'out' })
		expect(visibility(A)).toEqual([undefined, undefined, undefined, undefined])
		raw('s1/A/x', { e: 'fade', m: 'in' })
		expect(visibility(A)).toEqual([false, true, false, false])
		// The editor sees it as written
		expect(at('s1').o.get(A)).toHaveProperty('v', false)
	})

	it('hides and shows by hand at the step of an effect', () => {
		const { yDoc, doc, raw, at, visibility } = load()
		raw('s1/A/x', { e: 'fade', m: 'in' })
		toggleObjectHidden(yDoc, at('s1'), A)
		expect(visibility(A)).toEqual([false, false, false, false])
		toggleObjectHidden(yDoc, at('s1'), A)
		expect(visibility(A)).toEqual([false, true, true, true])
		expect(doc.se.has('s1/A')).toBe(false)
	})
})

describe('step document', () => {
	it('records a move at the step, keeping the timing of the change', () => {
		const { yDoc, doc, raw, at, set } = load()
		raw('s2/A', { set: { o: 0.5 }, d: 300, p: [1, 2] })
		const base = doc.o.get(A)
		const step = at('s2')
		updateObjectPosition(yDoc, step, A, 7, 8)
		expect(doc.o.get(A)).toBe(base)
		expect(doc.se.get('s2/A')).toEqual({ set: { o: 0.5, xy: [7, 8] }, d: 300, p: [1, 2] })
		expect(resolveObject(step, A)).toMatchObject({ x: 7, y: 8, opacity: 0.5 })
		expect(at('s1').o.get(A)!.xy).toEqual([0, 0])
		expect(at('s3').o.get(A)!.xy).toEqual([7, 8])
		expect(set('s1', A)).toBeUndefined()
	})

	it('routes every kind of field', () => {
		const { yDoc, doc, at, set } = load()
		const step = at('s1')
		updateObject(yDoc, step, A, {
			rotation: 45,
			opacity: 0.5,
			name: 'n',
			locked: true,
			pivotX: 0
		})
		updateObjectShapeStyle(yDoc, step, A, {
			f: '#00ff00',
			fo: 0.5,
			s: '#0000ff',
			so: 0.4,
			sw: 9
		})
		expect(set('s1', A)).toEqual({
			r: 45,
			o: 0.5,
			s: { f: '#00ff00', fo: 0.5, s: '#0000ff', so: 0.4 }
		})
		expect(doc.o.get(A)).toEqual({
			t: 'R',
			vi: V1,
			xy: [0, 0],
			wh: [10, 10],
			pv: [0, 0.5],
			n: 'n',
			k: true,
			s: { f: '#ffffff', sw: 9 }
		})

		updateObjectTextStyle(yDoc, step, T, { fc: '#ff0000', fs: 40 })
		expect(set('s1', T)).toEqual({ ts: { fc: '#ff0000' } })
		expect(doc.o.get(T)!.ts).toEqual({ fs: 40 })
		// Writes an explicit `ts: undefined`
		updateObjectTextStyle(yDoc, step, T, { fc: null, fs: null })
		expect(set('s1', T)).toBeUndefined()
		expect(doc.o.get(T)).not.toHaveProperty('ts')

		doc.o.set(T, { ...doc.o.get(T)!, tf: 'G' } as StoredObject)
		updateObject(yDoc, step, T, { height: 99, textFit: 'fixed' } as object)
		expect(set('s1', T)).toEqual({ wh: [10, 99], tf: null })
		expect(doc.o.get(T)).toMatchObject({ wh: [10, 10], tf: 'G' })

		resizeObject(yDoc, step, LINE, { width: 20 })
		expect(set('s1', LINE)).toEqual({
			wh: [20, 10],
			pts: [
				[0, 0],
				[20, 10]
			]
		})
	})

	it('drops a value set back to the one before the step, and then the empty change', () => {
		const { yDoc, doc, raw, at, set } = load()
		raw('s1/A', { set: { xy: [5, 5] } })
		const step = at('s2')
		updateObject(yDoc, step, A, { x: 6, opacity: 0.5 })
		updateObject(yDoc, step, A, { x: 5 })
		expect(set('s2', A)).toEqual({ o: 0.5 })
		updateObject(yDoc, step, A, { opacity: 1 })
		expect(doc.se.has('s2/A')).toBe(false)
		// Differs from the step before, though equal to the base
		updateObject(yDoc, step, A, { x: 0, y: 0 })
		expect(set('s2', A)).toEqual({ xy: [0, 0] })
	})

	it('keeps what it does not know or use in a broken change', () => {
		const { yDoc, doc, raw, at } = load()
		raw('s1/A', { set: { xy: [1, 2, 3], future: 1 }, zz: 7, d: 300 })
		updateObjectPosition(yDoc, at('s1'), A, 7, 8)
		expect(doc.se.get('s1/A')).toEqual({ set: { xy: [7, 8], future: 1 }, zz: 7, d: 300 })
	})

	it('keeps the other fields of a style absent that the step has as `null`', () => {
		const { yDoc, raw, at, set } = load()
		raw('s1/A', { set: { s: null } })
		updateObjectShapeStyle(yDoc, at('s1'), A, { f: '#00ff00' })
		expect(set('s1', A)).toEqual({ s: { f: '#00ff00', fg: null, fo: null, s: null, so: null } })
	})

	it('drops the curve when the move is taken back but another change stays', () => {
		const { doc, yDoc, raw, at } = load()
		raw('s1/A', { set: { xy: [50, 50], o: 0.5 }, p: [0, 40], d: 900 })
		updateObjectPosition(yDoc, at('s1'), A, 0, 0)
		expect(doc.se.get('s1/A')).toEqual({ set: { o: 0.5 }, d: 900 })
	})

	it('records changes and resets of an instance', () => {
		const { yDoc, doc, at, set } = load()
		updateObjectPosition(yDoc, at('s1'), INST, 70, 80)
		updateObjectShapeStyle(yDoc, at('s1'), INST, { f: '#abcdef' })
		expect(set('s1', INST)).toEqual({ xy: [70, 80], s: { f: '#abcdef' } })
		expect(doc.o.get(INST)).toEqual({ t: 'R', vi: V1, proto: PROTO })
		resetPropertyGroup(yDoc, at('s2'), INST, 'position')
		expect(set('s2', INST)).toEqual({ xy: null })
		expect(resolveObject(at('s2'), INST)).toMatchObject({ x: 1, y: 2 })
	})

	it.each([PROTO, OTHER])('writes %s, which is not on the slide, to the base', (id) => {
		const { yDoc, doc, at } = load()
		updateObjectPosition(yDoc, at('s1'), id, 70, 80)
		expect(doc.o.get(id)!.xy).toEqual([70, 80])
		expect(doc.se.size).toBe(0)
	})

	it('writes to the base when the step is gone', () => {
		const { yDoc, doc, at } = load()
		updateObjectPosition(yDoc, at('gone'), A, 70, 80)
		expect(doc.o.get(A)!.xy).toEqual([70, 80])
		expect(doc.se.size).toBe(0)
	})

	it('reads its own writes within one transaction', () => {
		const { yDoc, doc, raw, at, set } = load()
		const step = at('s1')
		yDoc.transact(() => {
			updateObject(yDoc, step, A, { x: 5 })
			expect(step.o.get(A)!.xy).toEqual([5, 0])
			updateObject(yDoc, step, A, { y: 6 })
			expect(step.o.get(A)!.xy).toEqual([5, 6])
			// Not through the step document
			raw('s1/A', { set: { xy: [1, 1] } })
			expect(step.o.get(A)!.xy).toEqual([1, 1])
			raw('s1/A/x', { e: 'fade', m: 'out' })
			expect(step.o.get(A)!.hid).toBe(true)
			doc.se.delete('s1/A/x')
			step.o.delete(OTHER)
			expect(step.o.has(OTHER)).toBe(false)
			updateObject(yDoc, step, A, { rotation: 3 })
		}, yDoc.clientID)
		expect(set('s1', A)).toEqual({ xy: [1, 1], r: 3 })
	})

	it('adds an object with one fade', () => {
		const { yDoc, doc, at, effectsOf, visibility } = load()
		const text = expandObject('new', { ...doc.o.get(T)!, tx: 'Hi' } as StoredObject)
		addObject(yDoc, at('s2'), text, undefined, undefined, V1)
		expect(effectsOf('new')).toEqual([['s2', { e: 'fade', m: 'in' }]])
		expect(doc.o.get('new')).not.toHaveProperty('tx')
		expect(visibility('new')).toEqual([false, false, true, true])
		// Later edits at this step are of the slide too: there is nothing it could move from
		updateObject(yDoc, at('s2'), toObjectId('new'), { x: 5 })
		expect(doc.o.get('new')!.xy).toEqual([5, 0])
		expect(doc.se.has('s2/new')).toBe(false)
	})

	it('writes edits of an object that first appears at the step to the slide', () => {
		const { yDoc, doc, raw, at, set } = load()
		raw('s2/A/x', { e: 'fade', m: 'in' })
		updateObject(yDoc, at('s2'), A, { x: 5, width: 20, rotation: 30 })
		updateObjectShapeStyle(yDoc, at('s2'), A, { f: '#00ff00' })
		const base = { xy: [5, 0], wh: [20, 10], r: 30, s: { f: '#00ff00', sw: 2 } }
		expect(doc.o.get(A)).toMatchObject(base)
		expect(doc.o.get(A)).not.toHaveProperty('hid')
		expect(doc.se.size).toBe(1)

		// At a later step it moves
		updateObject(yDoc, at('s3'), A, { x: 9 })
		expect(set('s3', A)).toEqual({ xy: [9, 0] })
		// Hiding it by hand is of the step
		toggleObjectHidden(yDoc, at('s2'), A)
		expect(set('s2', A)).toEqual({ hid: true })
		expect(doc.o.get(A)).toMatchObject(base)
		expect(doc.o.get(A)).not.toHaveProperty('hid')
	})

	it.each<[string, Record<string, unknown>]>([
		['was changed by an earlier step', { 's1/A': { set: { o: 0.5 } } }],
		['has a change at the step', { 's2/A': { set: { o: 0.5 } } }],
		['has a broken change at the step', { 's2/A': { set: { xy: 'nowhere' } } }],
		[
			'appeared and left before',
			{ 's1/A/x': { e: 'fade', m: 'in' }, 's1/A/y': { e: 'fade', m: 'out', at: 900 } }
		],
		['leaves first at the step', { 's2/A/a': { e: 'fade', m: 'out' } }]
	])('records a move of an object with an entrance that %s', (_name, entries) => {
		const { yDoc, doc, raw, at, set } = load()
		raw('s2/A/x', { e: 'fade', m: 'in', at: 100 })
		for (const [key, entry] of Object.entries(entries)) raw(key, entry)
		updateObject(yDoc, at('s2'), A, { x: 5 })
		expect(set('s2', A)).toMatchObject({ xy: [5, 0] })
		expect(doc.o.get(A)!.xy).toEqual([0, 0])
	})

	it('adds no fade to a new instance or an object of another slide', () => {
		const { yDoc, doc, at } = load()
		const step = at('s1')
		step.o.set('i2', { t: 'R', vi: V1, proto: PROTO } as unknown as StoredObject)
		createObject(yDoc, step, 'rect', 0, 0, 10, 10, undefined, undefined, V2)
		expect(doc.o.has('i2')).toBe(true)
		expect(doc.se.size).toBe(0)
	})

	it.each([A, T, INST])('pastes and duplicates %s, hidden at the step, as visible', (id) => {
		const { yDoc, doc, raw, at, effectsOf } = load()
		if (id === T) doc.o.set(T, { ...doc.o.get(T)!, tx: 'legacy' } as StoredObject)
		raw(`s1/${id}`, { set: { v: false, xy: [5, 5] } })
		raw(`s1/${id}/x`, { e: 'fade', m: 'out' })
		const step = at('s1')
		expect(step.o.get(id)).toMatchObject({ hid: true, v: false })
		const [pasted] = pasteClipboard(yDoc, step, collectClipboard(step, [id])!, 0, 0, V1)
		const copy = duplicateObject(yDoc, step, id, 0, 0, undefined, { copyEntries: false })!
		for (const newId of [pasted, copy]) {
			expect(doc.o.get(newId)).toMatchObject({ xy: [5, 5] })
			expect(doc.o.get(newId)).not.toHaveProperty('hid')
			expect(doc.o.get(newId)).not.toHaveProperty('v')
			expect(doc.se.has(`s1/${newId}`)).toBe(false)
			expect(effectsOf(newId)).toEqual([['s1', { e: 'fade', m: 'in' }]])
		}
	})

	it('keeps the box in the base when detaching at a step', () => {
		const { yDoc, doc, raw, at } = load()
		raw('s1/I', { set: { xy: [70, 80], r: null } })
		raw('s2/I/x', { e: 'fade', m: 'in' })
		detachInstance(yDoc, at('s1'), INST)
		expect(doc.o.get(INST)).toEqual({
			t: 'R',
			vi: V1,
			xy: [1, 2],
			wh: [30, 40],
			r: 10,
			s: { f: '#111111', sw: 3 }
		})
		// "Absent" was the rotation of the template
		expect(resolveObject(at('s1'), INST)).toMatchObject({
			x: 70,
			y: 80,
			rotation: 10,
			hidden: true
		})
	})

	it('keeps the box when the template object is gone', () => {
		const { yDoc, doc, raw, at } = load()
		raw('s1/I', { set: { xy: [70, 80], wh: [5, 5] } })
		doc.o.delete(PROTO)
		detachInstance(yDoc, at('s1'), INST)
		expect(doc.o.get(INST)).toEqual({ t: 'R', vi: V1, xy: [70, 80], wh: [5, 5] })
	})

	it('drops the entries of an object moved to another slide, not storing the hidden state', () => {
		const { yDoc, doc, raw, at } = load()
		raw('s1/A/x', { e: 'fade', m: 'in' })
		raw('s2/A', { set: { o: 0.5 } })
		const step = at('s1')
		raw('s1/A/y', { e: 'fade', m: 'out', at: 900 })
		updateObjectPageAssociation(yDoc, step, A, V2, { preserveGlobalPosition: false })
		expect(doc.o.get(A)!.vi).toBe(V2)
		expect(doc.o.get(A)).not.toHaveProperty('hid')
		expect(doc.se.size).toBe(0)
	})

	it('offers the methods of the map that readers use', () => {
		const { yDoc, doc, raw, at } = load()
		raw('s1/A', { set: { o: 0.5 } })
		const { o } = at('s1')
		const expected = { ...doc.o.toJSON(), A: { ...doc.o.get(A), o: 0.5 } }
		const each: Record<string, unknown> = {}
		o.forEach((record, id) => {
			each[id] = record
		})
		expect(each).toEqual(expected)
		expect(o.toJSON()).toEqual(expected)
		expect(Object.fromEntries(o.entries())).toEqual(expected)
		expect([...o.values()]).toEqual(Object.values(expected))
		expect([...o.keys()]).toEqual([...doc.o.keys()])
		expect([o.size, o.has(A), o.has('x'), o.get('x')]).toEqual([
			doc.o.size,
			true,
			false,
			undefined
		])
		// `useY` compares snapshots, an unchanged record costs nothing there
		expect(o.get(A)).toBe(o.get(A))

		let calls = 0
		const observer = () => {
			calls++
		}
		o.observeDeep(observer)
		raw('s1/A', { set: { o: 0.7 } })
		expect(o.get(A)!.o).toBe(0.7)
		doc.sp.delete('s3')
		updateObject(yDoc, doc, A, { name: 'x' })
		expect(calls).toBe(3)
		o.unobserveDeep(observer)
		raw('s1/A', { set: {} })
		expect(calls).toBe(3)
	})

	it('has a read-only variant for playback', () => {
		const { yDoc, doc } = load()
		const position = createPositionDoc(doc, V1, 1)
		expect(() => updateObjectPosition(yDoc, position, A, 1, 1)).toThrow('read-only')
	})
})

describe('positions', () => {
	it('has one position before the first step and one per step', () => {
		const { doc } = load()
		expect(buildPositions(doc, V1)).toEqual([
			{ steps: 0 },
			{ steps: 1, stepId: 's1' },
			{ steps: 2, stepId: 's2' },
			{ steps: 3, stepId: 's3' }
		])
		expect(buildPositions(doc, V2)).toEqual([{ steps: 0 }])
	})

	it('shows texts by paragraph, one after the other in z-order', () => {
		const { doc, raw } = load()
		doc.o.set('T2', { ...doc.o.get(T)! })
		doc.rt.set('T2', new Y.Text('a\nb'))
		doc.r.insert(0, [[0, 'T2']])
		raw('s2/T/x', { e: 'para', m: 'in' })
		raw('s2/T2/x', { e: 'para', m: 'in' })
		const at = (first: number, second: number) => ({
			steps: 2,
			stepId: 's2',
			paragraphs: [
				{ id: 'T2', shown: first },
				{ id: T, shown: second }
			]
		})
		expect(buildPositions(doc, V1)).toEqual([
			{ steps: 0 },
			{ steps: 1, stepId: 's1' },
			at(1, 0),
			at(2, 0),
			at(2, 1),
			at(2, 2),
			at(2, 3),
			{ steps: 3, stepId: 's3' }
		])
	})

	it('gives an empty text one position', () => {
		const { doc, raw } = load()
		doc.rt.set(T, new Y.Text())
		raw('s1/T/x', { e: 'para', m: 'in' })
		const paragraphs = [{ id: T, shown: 1 }]
		expect(buildPositions(doc, V1).slice(0, 3)).toEqual([
			{ steps: 0 },
			{ steps: 1, stepId: 's1', paragraphs },
			{ steps: 2, stepId: 's2' }
		])
	})

	it('does not stop at blank lines, but counts them as shown', () => {
		const { doc, raw } = load()
		doc.rt.set(T, new Y.Text('A\n \nB\n'))
		raw('s1/T/x', { e: 'para', m: 'in' })
		const shown = buildPositions(doc, V1).flatMap(({ paragraphs }) => paragraphs ?? [])
		expect(shown).toEqual([
			{ id: T, shown: 1 },
			{ id: T, shown: 3 }
		])
	})

	it('shows a text whole when the paragraphs of the slide are too many', () => {
		const { doc, raw } = load()
		doc.rt.set(T, new Y.Text(Array(6000).fill('x').join('\n')))
		raw('s1/T/x', { e: 'para', m: 'in' })
		raw('s2/T/x', { e: 'para', m: 'in' })
		const positions = buildPositions(doc, V1)
		expect(positions).toHaveLength(1 + 6000 + 2)
		expect(positions.slice(-2)).toEqual([
			{ steps: 2, stepId: 's2' },
			{ steps: 3, stepId: 's3' }
		])
	})

	it('finds a position again by its step', () => {
		const list = (...ids: string[]): StepPosition[] => [
			{ steps: 0 },
			...ids.map((stepId) => ({ steps: 1, stepId }))
		]
		const before = list('a', 'b', 'b', 'b', 'c')
		expect(anchorAt(before, 0)).toEqual({ position: 0 })
		expect(anchorAt(before, 2)).toEqual({ position: 2, stepId: 'b' })
		const anchor = anchorAt(before, 4)
		expect(anchor).toEqual({ position: 4, stepId: 'b', paragraph: 2 })
		expect(anchorAt(before, 99)).toEqual({ position: 5, stepId: 'c' })

		expect(resolvePosition(before, anchor)).toBe(4)
		expect(resolvePosition(list('b', 'b', 'b'), anchor)).toBe(3)
		// Fewer paragraphs
		expect(resolvePosition(list('a', 'b', 'c'), anchor)).toBe(2)
		// Step gone: the end of the one before it
		expect(resolvePosition(list('a', 'c'), anchor)).toBe(1)
		expect(resolvePosition(list(), anchor)).toBe(0)
		// No step
		expect(resolvePosition(before, { position: 3 })).toBe(3)
		expect(resolvePosition(before, { position: 99 })).toBe(5)
	})
})

// vim: ts=4
