// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Steps and their entries: order, operations, records other clients broke, and the object fields
 * `pin` (inherited from a template object) and `cf` (never inherited). Then what deleting, moving and
 * copying objects and slides does to the entries.
 */

import PptxGenJS from 'pptxgenjs'
import * as Y from 'yjs'

import { collectClipboard, type PrezilloClipboard, pasteClipboard } from '../clipboard'
import {
	addEffect,
	addObjectToTemplate,
	applyChangeToSlide,
	arrangeTiming,
	cameraKey,
	changeKey,
	checkDocumentConsistency,
	compactObject,
	copyObjectEntries,
	createCanvasUndo,
	createStep,
	createStepDoc,
	deleteEntry,
	deleteObject,
	deletePrototypeWithInstances,
	deleteStep,
	deleteTemplate,
	deleteView,
	detachInstance,
	duplicateObject,
	duplicateStep,
	duplicateView,
	expandObject,
	fixDocumentIssues,
	getEntries,
	getOrCreateDocument,
	getSteps,
	isPropertyGroupLocked,
	moveStep,
	parseEntryKey,
	removeObjectFromTemplate,
	removeTemplateFromView,
	resetPropertyGroup,
	resolveObject,
	resolveShapeStyle,
	setCamera,
	toObjectId,
	toTemplateId,
	toViewId,
	unlockIfLocked,
	updateEntry,
	updateObjectPageAssociation,
	updateStep
} from '../crdt'
import type { StoredObject, StoredStep, StoredStepEntry } from '../crdt/stored-types'
import { importPptx } from '../import/import-pptx'

const V1 = toViewId('V1')
const V2 = toViewId('V2')
const A = toObjectId('A')
const B = toObjectId('B')

/** Object A and B on slide V1, C on slide V2 */
function load() {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, false)
	const add = (id: string, vi: string) =>
		doc.o.set(id, { t: 'R', vi, xy: [0, 0], wh: [10, 10] } as StoredObject)
	add(A, V1)
	add(B, V1)
	add('C', V2)
	const ids = () => getSteps(doc, V1).map(({ id }) => id)
	const raw = (key: string, value: unknown) => doc.se.set(key, value as StoredStepEntry)
	return { yDoc, doc, ids, raw }
}

describe('steps', () => {
	it('moves a step to its final index', () => {
		const { yDoc, doc, ids } = load()
		const [a, b, c] = [1, 2, 3].map(() => createStep(yDoc, doc, V1))
		moveStep(yDoc, doc, a, 2)
		expect(ids()).toEqual([b, c, a])
		moveStep(yDoc, doc, a, 0)
		expect(ids()).toEqual([a, b, c])
		moveStep(yDoc, doc, c, 1)
		expect(ids()).toEqual([a, c, b])
		moveStep(yDoc, doc, a, 99)
		expect(ids()).toEqual([c, b, a])
	})

	it('sorts equal order keys by id, and still inserts between them', () => {
		const { yDoc, doc, ids } = load()
		doc.sp.set('z', { v: V1, k: 1 })
		doc.sp.set('Y', { v: V1, k: 1 })
		doc.sp.set('a', { v: V1, k: 1 })
		expect(ids()).toEqual(['Y', 'a', 'z'])
		const added = createStep(yDoc, doc, V1)
		moveStep(yDoc, doc, added, 1)
		expect(ids()).toEqual(['Y', added, 'a', 'z'])
	})

	it('keeps the order after many inserts at one spot', () => {
		const { yDoc, doc, ids } = load()
		const first = createStep(yDoc, doc, V1)
		const expected = [createStep(yDoc, doc, V1)]
		for (let i = 0; i < 100; i++) {
			const added = createStep(yDoc, doc, V1)
			moveStep(yDoc, doc, added, 1)
			expected.unshift(added)
		}
		expect(ids()).toEqual([first, ...expected])
	})

	it('deletes a step with its entries, and undo restores both', () => {
		const { yDoc, doc, ids, raw } = load()
		const s1 = createStep(yDoc, doc, V1)
		const s2 = createStep(yDoc, doc, V1)
		addEffect(yDoc, doc, s1, A, { e: 'fade', m: 'in' })
		setCamera(yDoc, doc, s1, { c: [1, 2], z: 2 })
		raw(changeKey(s2, A), { set: { o: 0.5 } })
		const before = doc.se.toJSON()

		const undo = createCanvasUndo(yDoc, doc)
		deleteStep(yDoc, doc, s1)
		expect(ids()).toEqual([s2])
		expect([...doc.se.keys()]).toEqual([changeKey(s2, A)])
		undo.undo()
		expect(ids()).toEqual([s1, s2])
		expect(doc.se.toJSON()).toEqual(before)
	})
})

describe('entries', () => {
	it('parses the three key formats and nothing else', () => {
		expect(parseEntryKey('s/o')).toEqual({ kind: 'change', stepId: 's', objectId: 'o' })
		expect(parseEntryKey('s/o/x1_-')).toEqual({
			kind: 'effect',
			stepId: 's',
			objectId: 'o',
			suffix: 'x1_-'
		})
		expect(parseEntryKey('s/@camera')).toEqual({ kind: 'camera', stepId: 's' })
		for (const key of ['', 's', 's/', '/o', 's/o/', 's/o/x/y', 's/@sound', 's/@camera/x']) {
			expect(parseEntryKey(key)).toBeUndefined()
		}
	})

	it('adds, updates, reads and deletes entries', () => {
		const { yDoc, doc, raw } = load()
		const s = createStep(yDoc, doc, V1)
		raw(changeKey(s, A), { set: { xy: [5, 5] }, p: [1, 2] })
		const late = addEffect(yDoc, doc, s, A, { e: 'pulse', at: 600 })
		const early = addEffect(yDoc, doc, s, A, { e: 'fly', m: 'in', dir: 'l' })
		setCamera(yDoc, doc, s, { c: [100, 50], z: 2 })

		let entries = getEntries(doc, s)
		expect(entries.changes.get(A)).toEqual({ set: { xy: [5, 5] }, p: [1, 2] })
		expect(entries.effects.get(A)!.map(({ key }) => key)).toEqual([early, late])
		expect(entries.camera).toEqual({ c: [100, 50], z: 2 })

		updateEntry(yDoc, doc, early, { d: 900, dir: undefined })
		expect(doc.se.get(early)).toEqual({ e: 'fly', m: 'in', d: 900 })
		updateEntry(yDoc, doc, 'missing/A', { d: 1 })
		expect(doc.se.has('missing/A')).toBe(false)

		deleteEntry(yDoc, doc, late)
		setCamera(yDoc, doc, s, null)
		entries = getEntries(doc, s)
		expect(entries.effects.get(A)).toHaveLength(1)
		expect(entries.camera).toBeUndefined()
	})

	it('copies entries within the same steps, moved by the offset', () => {
		const { yDoc, doc, raw } = load()
		const s = createStep(yDoc, doc, V1)
		const change = { set: { xy: [5, 5], o: 0.5 }, p: [1, 2], d: 300 }
		raw(changeKey(s, A), change)
		addEffect(yDoc, doc, s, A, { e: 'fade', m: 'in' })
		setCamera(yDoc, doc, s, { c: [0, 0], z: 1 })
		copyObjectEntries(doc, new Map([[A, B]]), { offset: [20, 30] })

		const { changes, effects } = getEntries(doc, s)
		expect(changes.get(A)).toEqual(change)
		expect(changes.get(B)).toEqual({ ...change, set: { xy: [25, 35], o: 0.5 } })
		expect(effects.get(B)!.map(({ effect }) => effect)).toEqual([{ e: 'fade', m: 'in' }])
		expect(doc.se.size).toBe(5)
	})
})

it('duplicates a step with its start and entries, right after it', () => {
	const { yDoc, doc, ids, raw } = load()
	const s1 = createStep(yDoc, doc, V1)
	const s2 = createStep(yDoc, doc, V1)
	updateStep(yDoc, doc, s1, { auto: true, w: 500 })
	raw(changeKey(s1, A), { set: { xy: [5, 5] }, p: [1, 2] })
	addEffect(yDoc, doc, s1, B, { e: 'fade', m: 'in' })
	setCamera(yDoc, doc, s1, { c: [3, 4], z: 2 })

	const copy = duplicateStep(yDoc, doc, s1)!
	expect(ids()).toEqual([s1, copy, s2])
	expect(doc.sp.get(copy)).toMatchObject({ v: V1, auto: true, w: 500 })
	const { changes, effects, camera } = getEntries(doc, copy)
	expect([...changes]).toEqual([[A, { set: { xy: [5, 5] }, p: [1, 2] }]])
	expect(effects.get(B)!.map(({ effect }) => effect)).toEqual([{ e: 'fade', m: 'in' }])
	expect(camera).toEqual({ c: [3, 4], z: 2 })
	expect(getEntries(doc, s1).changes.size).toBe(1)
	expect(duplicateStep(yDoc, doc, 'missing')).toBeUndefined()
})

describe('arrangeTiming', () => {
	function loadTimed() {
		const { yDoc, doc, raw } = load()
		const step = createStep(yDoc, doc, V1)
		const change = changeKey(step, A)
		raw(change, { set: { r: 10 }, at: 70, d: 200 })
		const twice = addEffect(yDoc, doc, step, B, { e: 'pulse', at: 30, n: 2 })
		const endless = addEffect(yDoc, doc, step, B, { e: 'spin', d: 300, n: 0 })
		const camera = cameraKey(step)
		setCamera(yDoc, doc, step, { c: [1, 2], z: 2, at: 50 })
		const keys = [change, twice, 'gone/x', endless, camera]
		const starts = () => [change, twice, endless, camera].map((key) => doc.se.get(key)!.at)
		return { yDoc, doc, keys, starts, change }
	}

	it('starts all at 0, stored as no start time', () => {
		const { yDoc, doc, keys, starts, change } = loadTimed()
		arrangeTiming(yDoc, doc, keys, 'together')
		expect(starts()).toEqual([undefined, undefined, undefined, undefined])
		expect(doc.se.get(change)).toEqual({ set: { r: 10 }, d: 200 })
	})

	it('starts each at the end of the one before, repeats included', () => {
		const { yDoc, doc, keys, starts } = loadTimed()
		arrangeTiming(yDoc, doc, keys, 'sequence')
		expect(starts()).toEqual([undefined, 200, 1400, 1700])
	})

	it('starts none later than the limit, or it would not be played', () => {
		const { yDoc, doc, keys, starts, change } = loadTimed()
		updateEntry(yDoc, doc, change, { d: 3_600_000 })
		arrangeTiming(yDoc, doc, keys, 'sequence')
		expect(starts()).toEqual([undefined, 3_600_000, 3_600_000, 3_600_000])
	})

	it('cascades in the order given', () => {
		const { yDoc, doc, keys, starts } = loadTimed()
		arrangeTiming(yDoc, doc, keys.reverse(), 'cascade')
		expect(starts()).toEqual([300, 200, 100, undefined])
	})
})

describe('reset and apply of a change', () => {
	function loadSteps() {
		const loaded = load()
		const { yDoc, doc } = loaded
		const [s1, s2, s3] = [1, 2, 3].map(() => createStep(yDoc, doc, V1))
		return { ...loaded, s1, s2, s3 }
	}

	it('applies a change to the object, and takes it out of earlier steps', () => {
		const { yDoc, doc, raw, s1, s2, s3 } = loadSteps()
		doc.o.set(A, { ...doc.o.get(A)!, r: 45, s: { f: '#111111', sw: 3 } } as StoredObject)
		raw(changeKey(s1, A), {
			set: { xy: [1, 1], o: 0.5, s: { f: '#222222', s: '#333333' } },
			p: [9, 9]
		})
		raw(changeKey(s2, A), { set: { xy: [2, 2], r: null, s: { f: '#444444' } }, d: 300 })
		raw(changeKey(s3, A), { set: { xy: [3, 3] } })
		const effect = addEffect(yDoc, doc, s2, A, { e: 'pulse', at: 100 })

		// As the panel does it, with the step selected
		const stepDoc = createStepDoc(doc, V1, s2)
		const before = stepDoc.o.get(A)
		applyChangeToSlide(yDoc, doc, s2, [A])

		expect(doc.o.get(A)).toMatchObject({ xy: [2, 2], s: { f: '#444444', sw: 3 } })
		expect(doc.o.get(A)).not.toHaveProperty('r')
		expect(doc.se.get(changeKey(s1, A))).toEqual({ set: { o: 0.5, s: { s: '#333333' } } })
		expect(doc.se.has(changeKey(s2, A))).toBe(false)
		expect(doc.se.get(changeKey(s3, A))).toEqual({ set: { xy: [3, 3] } })
		expect(doc.se.get(effect)).toEqual({ e: 'pulse', at: 100 })
		// The step looks the same
		expect(stepDoc.o.get(A)).toEqual(before)
	})

	it('leaves hiding at the step when a later effect shows the object', () => {
		const { yDoc, doc, raw, s1, s3 } = loadSteps()
		raw(changeKey(s1, A), { set: { hid: true, o: 0.5 } })
		const effect = addEffect(yDoc, doc, s3, A, { e: 'fade', m: 'in' })
		applyChangeToSlide(yDoc, doc, s1, [A])
		expect(doc.o.get(A)).toHaveProperty('o', 0.5)
		expect(doc.o.get(A)).not.toHaveProperty('hid')
		expect(doc.se.get(changeKey(s1, A))).toEqual({ set: { hid: true } })
		expect(
			getEntries(doc, s3)
				.effects.get(A)
				?.map(({ key }) => key)
		).toEqual([effect])
	})

	it('hides the object on the whole slide when no later effect shows it', () => {
		const { yDoc, doc, raw, s1 } = loadSteps()
		raw(changeKey(s1, A), { set: { hid: true } })
		applyChangeToSlide(yDoc, doc, s1, [A])
		expect(doc.o.get(A)).toHaveProperty('hid', true)
		expect(doc.se.size).toBe(0)
	})

	it('leaves showing at the step when an earlier effect hides the object', () => {
		const { yDoc, doc, raw, s1, s2 } = loadSteps()
		addEffect(yDoc, doc, s1, A, { e: 'fade', m: 'out' })
		raw(changeKey(s2, A), { set: { hid: null, o: 0.5 } })
		const before = createStepDoc(doc, V1, s2).o.get(A)
		applyChangeToSlide(yDoc, doc, s2, [A])
		expect(doc.o.get(A)).toHaveProperty('o', 0.5)
		expect(doc.se.get(changeKey(s2, A))).toEqual({ set: { hid: null } })
		expect(createStepDoc(doc, V1, s2).o.get(A)).toEqual(before)
	})

	it('leaves showing at the step when the object is hidden until a later effect', () => {
		const { yDoc, doc, raw, s1, s3 } = loadSteps()
		raw(changeKey(s1, A), { set: { hid: null } })
		addEffect(yDoc, doc, s3, A, { e: 'fade', m: 'in' })
		applyChangeToSlide(yDoc, doc, s1, [A])
		expect(doc.se.get(changeKey(s1, A))).toEqual({ set: { hid: null } })
	})

	it('leaves showing at the step when unhiding an instance would revive a later effect', () => {
		const { yDoc, doc, raw, s1, s3 } = loadSteps()
		doc.o.set('P', { t: 'R', xy: [0, 0], wh: [10, 10] } as StoredObject)
		doc.o.set(A, { t: 'R', vi: V1, proto: 'P', hid: true } as unknown as StoredObject)
		raw(changeKey(s1, A), { set: { hid: null, o: 0.5 } })
		// Ignored while the instance is hidden on the slide
		raw(`${s3}/A/x`, { e: 'fade', m: 'in' })
		const look = () => [s1, s3].map((s) => createStepDoc(doc, V1, s).o.get(A))
		const before = look()
		expect(before[0]).not.toHaveProperty('hid', true)
		applyChangeToSlide(yDoc, doc, s1, [A])
		expect(doc.o.get(A)).toMatchObject({ hid: true, o: 0.5 })
		expect(doc.se.get(changeKey(s1, A))).toEqual({ set: { hid: null } })
		expect(look()).toEqual(before)
	})

	it('shows the object on the whole slide when no effect hides it there', () => {
		const { yDoc, doc, raw, s1, s2 } = loadSteps()
		doc.o.set(A, { ...doc.o.get(A)!, hid: true })
		raw(changeKey(s1, A), { set: { hid: null } })
		addEffect(yDoc, doc, s2, A, { e: 'fade', m: 'out' })
		applyChangeToSlide(yDoc, doc, s1, [A])
		expect(doc.o.get(A)).not.toHaveProperty('hid')
		expect(doc.se.has(changeKey(s1, A))).toBe(false)
	})

	it('deletes an earlier change that is left empty', () => {
		const { yDoc, doc, raw, s1, s2 } = loadSteps()
		raw(changeKey(s1, A), { set: { s: { f: '#222222' } } })
		raw(changeKey(s2, A), { set: { s: { f: null } } })
		applyChangeToSlide(yDoc, doc, s2, [A])
		expect(doc.se.size).toBe(0)
		expect(doc.o.get(A)).not.toHaveProperty('s')
	})

	it('keeps the box of a plain object when the step has none', () => {
		const { yDoc, doc, raw, s1, s2 } = loadSteps()
		raw(changeKey(s1, A), { set: { xy: [1, 1] } })
		raw(changeKey(s2, A), { set: { xy: null, t: 'E', o: 0.5 } })
		applyChangeToSlide(yDoc, doc, s2, [A])
		expect(doc.o.get(A)).toMatchObject({ t: 'R', xy: [0, 0], o: 0.5 })
		expect(doc.se.get(changeKey(s1, A))).toEqual({ set: { xy: [1, 1] } })
	})
})

describe('broken records', () => {
	it('skips broken steps without deleting them', () => {
		const { doc, ids } = load()
		const broken = [
			null,
			5,
			'x',
			[],
			{},
			{ v: V1 },
			{ v: V1, k: Number.NaN },
			{ v: 1, k: 1 },
			{ v: V1, k: 1, w: 3_600_001 }
		]
		broken.forEach((step, i) => {
			doc.sp.set(`b${i}`, step as unknown as StoredStep)
		})
		doc.sp.set('ok', { v: V1, k: 0 })
		expect(ids()).toEqual(['ok'])
		expect(getEntries(doc, 'b0').changes.size).toBe(0)
		expect(getEntries(doc, 'missing').changes.size).toBe(0)
		expect(doc.sp.size).toBe(broken.length + 1)
	})

	it.each([
		['not a record', 's/A', null],
		['no set', 's/A', { d: 100 }],
		['set not a record', 's/A', { set: [1] }],
		['position not finite', 's/A', { set: { xy: [Number.NaN, 0] } }],
		['rotation not a number', 's/A', { set: { r: '90' } }],
		['style not a record', 's/A', { set: { s: 'red' } }],
		['control point not finite', 's/A', { set: {}, p: [0, Number.POSITIVE_INFINITY] }],
		['negative duration', 's/A', { set: {}, d: -1 }],
		['start not finite', 's/A/x', { e: 'fade', at: Number.NaN }],
		['start too late', 's/A/x', { e: 'fade', at: 3_600_001 }],
		['duration too long', 's/A', { set: {}, d: 1e300 }],
		['no effect code', 's/A/x', { m: 'in' }],
		['unknown mode', 's/A/x', { e: 'fade', m: 'explode' }],
		['direction not a string', 's/A/x', { e: 'fly', dir: 1 }],
		['too many repeats', 's/A/x', { e: 'pulse', n: 1001 }],
		['repeat not finite', 's/A/x', { e: 'pulse', n: Number.POSITIVE_INFINITY }],
		['no zoom', 's/@camera', { c: [0, 0] }],
		['zero zoom', 's/@camera', { c: [0, 0], z: 0 }],
		['camera center not finite', 's/@camera', { c: [Number.NaN, 0], z: 1 }],
		['unknown key format', 's/@sound', { set: {} }],
		['missing object', 's/gone', { set: {} }],
		['object of another slide', 's/C', { set: {} }]
	])('skips an entry: %s', (_name, key, value) => {
		const { doc, raw } = load()
		doc.sp.set('s', { v: V1, k: 0 })
		raw(key, value)
		const { changes, effects, camera } = getEntries(doc, 's')
		expect([changes.size, effects.size, camera]).toEqual([0, 0, undefined])
		expect(doc.se.has(key)).toBe(true)
	})

	it('accepts an unknown effect and direction, and the largest numbers', () => {
		const { doc, raw } = load()
		doc.sp.set('s', { v: V1, k: 0, w: 3_600_000 })
		raw('s/A/x', { e: 'explode', m: 'in', dir: 'z', at: 3_600_000, d: 3_600_000, n: 1000 })
		expect(getEntries(doc, 's').effects.get(A)).toHaveLength(1)
	})

	it('accepts null in `set` and an unknown curve', () => {
		const { doc, raw } = load()
		doc.sp.set('s', { v: V1, k: 0 })
		raw('s/A', { set: { r: null, xy: null, s: { f: null, fo: null } }, cv: 'future' })
		expect(getEntries(doc, 's').changes.size).toBe(1)
	})
})

describe('pin and copy history', () => {
	const PROTO = toObjectId('P')
	const INST = toObjectId('I')

	function loadInstance(proto: object, own: object = {}) {
		const { yDoc, doc } = load()
		const base = { t: 'R', xy: [0, 0], wh: [10, 10], ...proto }
		doc.o.set(PROTO, base as unknown as StoredObject)
		doc.o.set(INST, { t: 'R', proto: PROTO, ...own } as unknown as StoredObject)
		return { yDoc, doc }
	}

	it.each(['R', 'Zz'])('round-trips both on type %s', (t) => {
		const stored = { t, xy: [0, 0], wh: [10, 10], pin: true, cf: ['x', 'y'] }
		const runtime = expandObject('o', stored as unknown as StoredObject)
		expect(runtime).toMatchObject({ pinned: true, copiedFrom: ['x', 'y'] })
		expect(compactObject(runtime)).toEqual(stored)
	})

	it('goes back to the pin of the template on reset, and unlocks to an explicit one', () => {
		const { yDoc, doc } = loadInstance({}, { pin: true })
		expect(isPropertyGroupLocked(doc, INST, 'pin')).toBe(false)
		resetPropertyGroup(yDoc, doc, INST, 'pin')
		expect(doc.o.get(INST)).not.toHaveProperty('pin')
		unlockIfLocked(yDoc, doc, INST, 'pin')
		expect(doc.o.get(INST)).toHaveProperty('pin', false)
	})

	it('does not inherit the copy history', () => {
		const { yDoc, doc } = loadInstance({ cf: ['x'], pin: true })
		expect(resolveObject(doc, INST)!.copiedFrom).toBeUndefined()
		detachInstance(yDoc, doc, INST)
		expect(doc.o.get(INST)).not.toHaveProperty('cf')
		expect(doc.o.get(INST)!.pin).toBe(true)
	})
})

describe('existing operations', () => {
	const TPL = toTemplateId('TPL')
	const PROTO = toObjectId('P')
	const INST = toObjectId('I')

	/**
	 * Two slides; A, B and I (instance of template object P) on V1, C on V2. Step `s1` of V1 has a
	 * change and an effect for each of A, B and I and a camera, step `s2` of V2 a change for C.
	 */
	function loadDeck() {
		const { yDoc, doc, ids, raw } = load()
		for (const id of [V1, V2]) {
			doc.v.set(id, { name: id, width: 1920, height: 1080, showBorder: true, tpl: TPL })
			doc.vo.push([id])
		}
		doc.tpl.set(TPL, { n: 'Template', w: 1920, h: 1080 })
		const protos = new Y.Array<string>()
		protos.push([PROTO])
		doc.tpo.set(TPL, protos)
		doc.o.set(PROTO, { t: 'R', xy: [1, 2], wh: [10, 10] } as StoredObject)
		doc.o.set(INST, { t: 'R', vi: V1, proto: PROTO } as unknown as StoredObject)
		for (const id of [PROTO, INST, A, B, 'C']) doc.r.push([[0, id]])

		doc.sp.set('s1', { v: V1, k: 0, auto: true, w: 200 })
		doc.sp.set('s2', { v: V2, k: 0 })
		for (const id of [A, B, INST]) {
			raw(changeKey('s1', id), { set: { xy: [5, 5] } })
			raw(`s1/${id}/fx`, { e: 'fade', m: 'in' })
		}
		raw(cameraKey('s1'), { c: [3, 4], z: 2 })
		raw(changeKey('s2', 'C'), { set: { o: 0.5 } })
		/** Number of entries of an object */
		const count = (id: string) =>
			[...doc.se.keys()].filter((key) => key.split('/')[1] === id).length
		return { yDoc, doc, ids, raw, count }
	}
	type Deck = ReturnType<typeof loadDeck>

	it.each([
		['a plain object', A],
		['a template instance, which is only hidden', INST]
	])('deletes the entries of %s, and undo restores them', (_name, id) => {
		const { yDoc, doc, count } = loadDeck()
		const before = [doc.o.toJSON(), doc.se.toJSON()]
		const undo = createCanvasUndo(yDoc, doc)
		deleteObject(yDoc, doc, id)
		expect(count(id)).toBe(0)
		expect(count(B)).toBe(2)
		expect(doc.o.get(id)?.hid).toBe(id === INST ? true : undefined)
		undo.undo()
		expect([doc.o.toJSON(), doc.se.toJSON()]).toEqual(before)
	})

	it.each([
		['another slide', V2],
		['no slide', null]
	])('deletes the entries of an object moved to %s', (_name, target) => {
		const { yDoc, doc, count } = loadDeck()
		updateObjectPageAssociation(yDoc, doc, A, V1)
		expect(count(A)).toBe(2)
		updateObjectPageAssociation(yDoc, doc, A, target)
		expect(doc.o.get(A)!.vi).toBe(target ?? undefined)
		expect([count(A), count(B)]).toEqual([0, 2])
	})

	const removals: Array<[string, (deck: Deck) => void]> = [
		[
			'deletePrototypeWithInstances',
			({ yDoc, doc }) => deletePrototypeWithInstances(yDoc, doc, PROTO)
		],
		[
			'deleteTemplate',
			({ yDoc, doc }) => deleteTemplate(yDoc, doc, TPL, { viewAction: 'remove-instances' })
		],
		[
			'removeObjectFromTemplate',
			({ yDoc, doc }) =>
				removeObjectFromTemplate(yDoc, doc, TPL, PROTO, { deleteInstances: true })
		],
		[
			'removeTemplateFromView',
			({ yDoc, doc }) => removeTemplateFromView(yDoc, doc, V1, { instanceAction: 'delete' })
		]
	]
	it.each(removals)('%s deletes the entries of the removed instances', (_name, remove) => {
		const deck = loadDeck()
		remove(deck)
		expect(deck.doc.o.has(INST)).toBe(false)
		expect([deck.count(INST), deck.count(A)]).toEqual([0, 2])
	})

	const detaches: Array<[string, (deck: Deck) => void]> = [
		[
			'deletePrototypeWithInstances',
			({ yDoc, doc }) => deletePrototypeWithInstances(yDoc, doc, PROTO, 'detach-instances')
		],
		[
			'deleteTemplate',
			({ yDoc, doc }) => deleteTemplate(yDoc, doc, TPL, { viewAction: 'detach' })
		],
		[
			'removeObjectFromTemplate',
			({ yDoc, doc }) =>
				removeObjectFromTemplate(yDoc, doc, TPL, PROTO, { deleteObject: true })
		],
		['removeTemplateFromView', ({ yDoc, doc }) => removeTemplateFromView(yDoc, doc, V1)]
	]
	it.each(detaches)('%s keeps the entries of detached instances', (_name, detach) => {
		const deck = loadDeck()
		detach(deck)
		expect(deck.doc.o.get(INST)).not.toHaveProperty('proto')
		expect(deck.count(INST)).toBe(2)
	})

	it.each<[string, (deck: Deck) => void]>([
		...detaches,
		['detachInstance', ({ yDoc, doc }) => detachInstance(yDoc, doc, INST)]
	])('%s keeps the look of the steps', (_name, detach) => {
		const deck = loadDeck()
		const { doc, raw } = deck
		const gradient = (from: string) => ({
			gt: 'l',
			ga: 90,
			gs: [
				[from, 0],
				['#0000ff', 1]
			]
		})
		doc.o.set(PROTO, {
			...{ t: 'R', xy: [1, 2], wh: [10, 10], r: 10, o: 0.5 },
			s: { f: '#111111', fg: gradient('#111111'), s: '#333333', sw: 3 }
		} as unknown as StoredObject)
		doc.o.set(INST, {
			...{ t: 'R', vi: V1, proto: PROTO, r: 45 },
			s: { s: '#444444' }
		} as unknown as StoredObject)
		const sets = [
			{ r: null, s: { s: null } },
			// The colour of the first stop, so that only `fg` can tell it from the gradient
			{ s: { f: '#111111' } },
			{ o: 0.7 },
			{ s: { f: null } },
			{ s: { f: '#222222', fg: gradient('#222222') } },
			{ s: { f: '#ff0000', fg: null } },
			{ s: null, o: null }
		]
		const ids = sets.map((set, i) => {
			doc.sp.set(`t${i}`, { v: V1, k: i + 1 })
			raw(changeKey(`t${i}`, INST), { set })
			return `t${i}`
		})
		const look = () =>
			ids.map((id) => {
				const step = createStepDoc(doc, V1, id)
				const { x, y, width, height, rotation, opacity } = resolveObject(step, INST)!
				const style = resolveShapeStyle(step, step.o.get(INST)!)
				return { x, y, width, height, rotation, opacity, style }
			})
		const before = look()
		expect(before.map(({ style }) => !!style.fillGradient)).toEqual([
			...[true, false, false, true, true, false, true]
		])
		detach(deck)
		expect(doc.o.get(INST)).not.toHaveProperty('proto')
		expect(look()).toEqual(before)
	})

	it('deletes the entries of an object that becomes a template object', () => {
		const { yDoc, doc, count } = loadDeck()
		addObjectToTemplate(yDoc, doc, TPL, A)
		expect(doc.o.get(A)).not.toHaveProperty('vi')
		expect([count(A), count(B)]).toEqual([0, 2])
	})

	it('deletes the entries of objects that a repair deletes or takes off their slide', () => {
		const { yDoc, doc, count } = loadDeck()
		doc.o.delete(PROTO)
		doc.o.set(A, { ...doc.o.get(A)!, vi: 'gone' })
		fixDocumentIssues(yDoc, doc, checkDocumentConsistency(doc))
		expect(doc.o.has(INST)).toBe(false)
		expect(doc.o.get(A)).not.toHaveProperty('vi')
		expect([count(INST), count(A), count(B)]).toEqual([0, 0, 2])
	})

	it('deletes the steps of a deleted slide, also broken ones, and undo restores them', () => {
		const { yDoc, doc, raw } = loadDeck()
		doc.sp.set('broken', { v: V1 } as unknown as StoredStep)
		doc.sp.set('null', null as unknown as StoredStep)
		raw(cameraKey('broken'), { c: [0, 0], z: 1 })
		raw(changeKey('s2', A), { set: {} })
		const before = [doc.sp.toJSON(), doc.se.toJSON()]
		const undo = createCanvasUndo(yDoc, doc)
		deleteView(yDoc, doc, V1)
		expect([...doc.sp.keys()].sort()).toEqual(['null', 's2'])
		expect([...doc.se.keys()]).toEqual([changeKey('s2', 'C')])
		undo.undo()
		expect([doc.sp.toJSON(), doc.se.toJSON()]).toEqual(before)
	})

	it('duplicates a slide with its steps', () => {
		const { yDoc, doc, ids } = loadDeck()
		doc.sp.set('s0', { v: V1, k: -1 })
		doc.o.set(B, { ...doc.o.get(B)!, cf: ['x', 'y'] })
		const source = ['s0', 's1'].map((id) => getEntries(doc, id))

		const copy = duplicateView(yDoc, doc, V1)
		const steps = getSteps(doc, copy)
		expect(steps.map(({ step }) => step)).toEqual([
			{ v: copy, k: -1 },
			{ v: copy, k: 0, auto: true, w: 200 }
		])
		expect(ids()).toEqual(['s0', 's1'])
		expect(['s0', 's1'].map((id) => getEntries(doc, id))).toEqual(source)

		const { changes, effects, camera } = getEntries(doc, steps[1].id)
		expect(camera).toEqual({ c: [3, 4], z: 2 })
		expect([...changes.values()]).toEqual(Array(3).fill({ set: { xy: [5, 5] } }))
		expect([...effects.keys()].sort()).toEqual([...changes.keys()].sort())
		const histories = [...changes.keys()].map((id) => doc.o.get(id)!.cf)
		expect(histories).toHaveLength(3)
		expect(histories).toEqual(expect.arrayContaining([[A], [B, 'y'], [INST]]))
	})

	it('duplicates an instance with what its entries take from the template', () => {
		const { yDoc, doc } = loadDeck()
		doc.o.set(PROTO, { ...doc.o.get(PROTO)!, xy: [1, 2], s: { f: '#111111' } })
		doc.o.set(INST, { ...doc.o.get(INST)!, xy: [50, 50], s: { f: '#222222' } })
		const entry = { set: { xy: null, s: { f: null } } } as StoredStepEntry
		doc.se.set(changeKey('s1', INST), entry)
		const copy = duplicateObject(yDoc, doc, INST, 20, 30)!
		expect(doc.o.get(copy)).toMatchObject({ xy: [70, 80], s: { f: '#222222' } })
		expect(doc.o.get(copy)).not.toHaveProperty('proto')
		expect(doc.se.get(changeKey('s1', copy))).toEqual({
			set: { xy: [21, 32], s: { f: '#111111' } }
		})
		expect(doc.se.get(changeKey('s1', INST))).toEqual(entry)
	})

	it('remembers the direct source and the first original of a copy', () => {
		const { yDoc, doc } = loadDeck()
		const first = duplicateObject(yDoc, doc, A)!
		const second = duplicateObject(yDoc, doc, first)!
		const third = duplicateObject(yDoc, doc, second)!
		expect([first, second, third].map((id) => doc.o.get(id)!.cf)).toEqual([
			[A],
			[first, A],
			[second, A]
		])
		doc.o.set(B, { ...doc.o.get(B)!, cf: 5 } as unknown as StoredObject)
		expect(doc.o.get(duplicateObject(yDoc, doc, B)!)!.cf).toEqual([B])
	})

	it('pastes the copy history, but no entries', () => {
		const { yDoc, doc } = loadDeck()
		const first = duplicateObject(yDoc, doc, A)!
		const size = doc.se.size
		const payload = collectClipboard(doc, [A, first])!
		expect(payload.objects.map(({ src }) => src)).toEqual([[A], [first, A]])
		const pasted = pasteClipboard(yDoc, doc, payload, 0, 0, V1)
		expect(pasted.map((id) => doc.o.get(id)!.cf)).toEqual([[A], [first, A]])
		expect(doc.se.size).toBe(size)
	})

	it.each([[undefined], ['x'], [[]], [[1]], [['x', null]], [['x', 'y', 'z']], [['']]])(
		'ignores the copy history %j of a crafted payload',
		(src) => {
			const { yDoc, doc } = loadDeck()
			const object = { type: 'rect', x: 0, y: 0, width: 1, height: 1, copiedFrom: ['evil'] }
			const payload = { objects: [{ object, src }] } as unknown as PrezilloClipboard
			const [id] = pasteClipboard(yDoc, doc, payload, 0, 0, V1)
			expect(doc.o.get(id)).not.toHaveProperty('cf')
		}
	)

	it('clears the steps when a PPTX replaces the deck', async () => {
		const { yDoc, doc } = loadDeck()
		const pptx = new PptxGenJS()
		pptx.addSlide().addText('Hello', { x: 1, y: 1, w: 2, h: 1 })
		const data = (await pptx.write({ outputType: 'arraybuffer' })) as ArrayBuffer
		await importPptx(yDoc, doc, data, () => true)
		expect([doc.sp.size, doc.se.size]).toEqual([0, 0])
	})
})

// vim: ts=4
