// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Object writes on template instances, which store only their overrides; copies that keep the
 * look; and z-order lists in which concurrent edits left an id twice.
 */

import * as Y from 'yjs'

import {
	createContainer,
	deletePrototypeWithInstances,
	deleteTemplate,
	detachInstance,
	duplicateObject,
	getAbsoluteBounds,
	getLayerRows,
	getObjectsInViewInZOrder,
	getOrCreateDocument,
	moveContainer,
	moveObject,
	removeObjectFromTemplate,
	removeTemplateFromView,
	reorderContainer,
	reorderObject,
	reorderObjects,
	resizeObject,
	resolveObject,
	toggleObjectHidden,
	toggleObjectVisibility,
	toObjectId,
	toTemplateId,
	toViewId,
	updateObject,
	updateObjectOpacity,
	updateObjectPivot,
	updateObjectPosition,
	updateObjectRotation,
	type YPrezilloDocument
} from '../crdt'
import type { StoredObject } from '../crdt/stored-types'

const TPL = toTemplateId('TPL1')
const VIEW = toViewId('V1')
/** Rotated, transparent, hidden rect prototype with a pivot of its own, and its bare instance */
const PROTO = toObjectId('P1')
const INST = toObjectId('I1')
/** Text prototype, and its instance with one text override */
const TEXT_PROTO = toObjectId('P2')
const TEXT_INST = toObjectId('I2')
/** Plain rects */
const A = toObjectId('A')
const B = toObjectId('B')
const C = toObjectId('C')

const ACCENT = { pi: 'a1' }

const rect = (extra: object = {}) =>
	({ t: 'R', vi: VIEW, xy: [10, 20], wh: [30, 40], ...extra }) as unknown as StoredObject

function load() {
	const yDoc = new Y.Doc()
	yDoc.getMap('v').set(VIEW, { name: 'A', width: 1920, height: 1080, tpl: TPL })
	yDoc.getArray<string>('vo').push([VIEW])
	yDoc.getMap('tpl').set(TPL, { n: 'Template', w: 1920, h: 1080 })
	const protos = new Y.Array<string>()
	protos.push([PROTO, TEXT_PROTO])
	yDoc.getMap('tpo').set(TPL, protos)

	const o = yDoc.getMap<StoredObject>('o')
	o.set(
		PROTO,
		rect({ vi: undefined, xy: [30, 40], wh: [100, 50], r: 30, o: 0.5, pv: [0, 0], hid: true })
	)
	o.set(INST, { t: 'R', vi: VIEW, proto: PROTO } as unknown as StoredObject)
	o.set(TEXT_PROTO, {
		t: 'T',
		xy: [0, 0],
		wh: [200, 60],
		ts: { fs: 48, fc: ACCENT }
	} as unknown as StoredObject)
	o.set(TEXT_INST, {
		t: 'T',
		vi: VIEW,
		proto: TEXT_PROTO,
		ts: { fw: 'bold' }
	} as unknown as StoredObject)
	o.set(A, rect({ n: 'Box', s: { f: ACCENT, sw: 2 } }))
	o.set(B, rect())
	o.set(C, rect())
	yDoc.getArray('r').push([PROTO, INST, TEXT_PROTO, TEXT_INST, A, B, C].map((id) => [0, id]))

	const text = new Y.Text()
	yDoc.getMap<Y.Text>('rt').set(TEXT_PROTO, text)
	text.insert(0, 'Template')

	return { yDoc, doc: getOrCreateDocument(yDoc, true) }
}

/** Replace the root list, repeats included */
function setRoot(doc: YPrezilloDocument, ids: string[]) {
	doc.r.delete(0, doc.r.length)
	doc.r.push(ids.map((id) => [0, id]))
}

const ids = (list: Y.Array<[0 | 1, string]> | undefined) => list?.toArray().map(([, id]) => id)
const drawn = (doc: YPrezilloDocument) => getObjectsInViewInZOrder(doc, VIEW).map((obj) => obj.id)

/** Where the top left corner of a rotated object is drawn */
function corner(doc: YPrezilloDocument, id: typeof INST) {
	const { x, y, width, height, rotation, pivotX, pivotY } = resolveObject(doc, id)!
	const [cx, cy] = [width * pivotX, height * pivotY]
	const a = (rotation * Math.PI) / 180
	return [
		x + cx - cx * Math.cos(a) + cy * Math.sin(a),
		y + cy - cx * Math.sin(a) - cy * Math.cos(a)
	]
}

describe('an instance without its own geometry', () => {
	it('moves and resizes from what it inherits', () => {
		const { yDoc, doc } = load()
		updateObject(yDoc, doc, INST, { x: 99 })
		expect(doc.o.get(INST)?.xy).toEqual([99, 40])
		updateObjectPosition(yDoc, doc, INST, 1, 2)
		expect(doc.o.get(INST)?.xy).toEqual([1, 2])

		updateObject(yDoc, doc, INST, { height: 7 })
		expect(doc.o.get(INST)?.wh).toEqual([100, 7])
		resizeObject(yDoc, doc, INST, { width: 8, height: 9 })
		expect(doc.o.get(INST)?.wh).toEqual([8, 9])

		updateObject(yDoc, doc, INST, { pivotX: 1 })
		expect(doc.o.get(INST)?.pv).toEqual([1, 0])
		expect(doc.o.get(PROTO)).toMatchObject({ xy: [30, 40], wh: [100, 50], pv: [0, 0] })
	})

	it('gets a centered pivot and stays in place', () => {
		const { yDoc, doc } = load()
		const before = corner(doc, INST)
		updateObjectPivot(yDoc, doc, INST, 0.5, 0.5)

		expect(resolveObject(doc, INST)).toMatchObject({ pivotX: 0.5, pivotY: 0.5 })
		const after = corner(doc, INST)
		expect(after[0]).toBeCloseTo(before[0])
		expect(after[1]).toBeCloseTo(before[1])
	})
})

describe('default values', () => {
	it('override the prototype on an instance', () => {
		const { yDoc, doc } = load()
		updateObjectRotation(yDoc, doc, INST, 360)
		updateObjectOpacity(yDoc, doc, INST, 1)
		toggleObjectHidden(yDoc, doc, INST)
		expect(resolveObject(doc, INST)).toMatchObject({ rotation: 0, opacity: 1, hidden: false })

		doc.o.set(PROTO, { ...doc.o.get(PROTO)!, v: false })
		toggleObjectVisibility(yDoc, doc, INST)
		expect(resolveObject(doc, INST)?.visible).toBe(true)
		toggleObjectVisibility(yDoc, doc, INST)
		expect(resolveObject(doc, INST)?.visible).toBe(false)
	})

	it('are omitted on a plain object', () => {
		const { yDoc, doc } = load()
		const before = doc.o.get(B)
		updateObject(yDoc, doc, B, { rotation: 30, opacity: 0.5, pivotX: 0 })
		toggleObjectHidden(yDoc, doc, B)
		toggleObjectVisibility(yDoc, doc, B)
		updateObject(yDoc, doc, B, { rotation: 0, opacity: 1, pivotX: 0.5 })
		toggleObjectHidden(yDoc, doc, B)
		toggleObjectVisibility(yDoc, doc, B)
		expect(doc.o.get(B)).toEqual(before)
	})
})

describe('type-specific default values', () => {
	it.each([
		['cornerRadius', 0, { t: 'R', cr: 12 }],
		['textFit', 'fixed', { t: 'T', tf: 'G' }],
		['errorCorrection', 'medium', { t: 'Q', url: 'u', ecl: 'H' }],
		['foreground', '#000000', { t: 'Q', url: 'u', fg: '#ff0000' }],
		['background', '#ffffff', { t: 'Q', url: 'u', bg: '#ff0000' }]
	])('%s overrides the prototype, and is omitted on a plain object', (field, value, extra) => {
		const { yDoc, doc } = load()
		const { t } = extra
		doc.o.set(PROTO, rect(extra))
		doc.o.set(INST, { t, vi: VIEW, proto: PROTO } as unknown as StoredObject)
		expect(resolveObject(doc, INST)).not.toHaveProperty(field, value)
		updateObject(yDoc, doc, INST, { [field]: value })
		expect(resolveObject(doc, INST)).toHaveProperty(field, value)

		const key = Object.keys(extra).at(-1)!
		doc.o.set(B, rect(extra))
		updateObject(yDoc, doc, B, { [field]: value })
		expect(doc.o.get(B)).not.toHaveProperty(key)
	})
})

describe('duplicateObject', () => {
	it('keeps palette colors, the parent and the page', () => {
		const { yDoc, doc } = load()
		const layer = createContainer(yDoc, doc, 'layer')
		moveObject(yDoc, doc, A, layer)

		const copy = duplicateObject(yDoc, doc, A, 5, 6)!
		expect(doc.o.get(copy)).toEqual({
			...doc.o.get(A),
			xy: [15, 26],
			n: 'Box (copy)',
			cf: [A]
		})
		expect(ids(doc.ch.get(layer))).toEqual([A, copy])
	})

	it('makes a standalone copy of an instance, with its text and styles', () => {
		const { yDoc, doc } = load()
		const copy = duplicateObject(yDoc, doc, TEXT_INST)!
		expect(doc.o.get(copy)).toEqual({
			t: 'T',
			vi: VIEW,
			xy: [20, 20],
			wh: [200, 60],
			ts: { fs: 48, fc: ACCENT, fw: 'bold' },
			cf: [TEXT_INST]
		})
		expect(doc.rt.get(copy)?.toString()).toBe('Template')
	})

	it('puts the copy of a prototype on the given page', () => {
		const { yDoc, doc } = load()
		const copy = duplicateObject(yDoc, doc, TEXT_PROTO, 0, 0, VIEW)!
		expect(doc.o.get(copy)?.vi).toBe(VIEW)
	})
})

describe('detaching keeps the text styles next to an override', () => {
	const detaches: Array<[string, (yDoc: Y.Doc, doc: YPrezilloDocument) => void]> = [
		['detachInstance', (yDoc, doc) => detachInstance(yDoc, doc, TEXT_INST)],
		[
			'deletePrototypeWithInstances',
			(yDoc, doc) => deletePrototypeWithInstances(yDoc, doc, TEXT_PROTO, 'detach-instances')
		],
		[
			'removeObjectFromTemplate',
			(yDoc, doc) =>
				removeObjectFromTemplate(yDoc, doc, TPL, TEXT_PROTO, { detachInstances: true })
		],
		['deleteTemplate', (yDoc, doc) => deleteTemplate(yDoc, doc, TPL, { viewAction: 'detach' })],
		['removeTemplateFromView', (yDoc, doc) => removeTemplateFromView(yDoc, doc, VIEW)]
	]

	it.each(detaches)('%s', (_name, detach) => {
		const { yDoc, doc } = load()
		detach(yDoc, doc)
		expect(doc.o.get(TEXT_INST)?.proto).toBeUndefined()
		expect(doc.o.get(TEXT_INST)?.ts).toEqual({ fs: 48, fc: ACCENT, fw: 'bold' })
	})
})

describe('an id listed twice', () => {
	it('is drawn once, at its first place', () => {
		const { doc } = load()
		setRoot(doc, [A, B, A, C])
		expect(drawn(doc)).toEqual([A, B, C])
	})

	it('does not shift the order of the others', () => {
		const { yDoc, doc } = load()
		setRoot(doc, [A, A, B, C])
		reorderObject(yDoc, doc, B, 3)
		expect(ids(doc.r)).toEqual([A, C, B])

		setRoot(doc, [A, B, A, C])
		reorderObjects(yDoc, doc, [A], 'forward')
		expect(ids(doc.r)).toEqual([B, A, C])

		const group = createContainer(yDoc, doc, 'group')
		doc.r.insert(0, [[0, A]])
		reorderContainer(yDoc, doc, group, 1)
		expect(ids(doc.r)).toEqual([A, group, B, C])
	})

	it('is gone after a move, wherever it was', () => {
		const { yDoc, doc } = load()
		const layer = createContainer(yDoc, doc, 'layer')
		const other = createContainer(yDoc, doc, 'layer')
		const group = createContainer(yDoc, doc, 'group')
		doc.r.push([
			[0, A],
			[1, group]
		])
		doc.ch.get(other)!.push([
			[0, A],
			[1, group]
		])

		moveObject(yDoc, doc, A, layer)
		moveContainer(yDoc, doc, group, layer, 0)
		expect(ids(doc.ch.get(layer))).toEqual([group, A])
		expect(ids(doc.ch.get(other))).toEqual([])
		expect(ids(doc.r)).not.toContain(A)
		expect(ids(doc.r)).not.toContain(group)
	})
})

describe('z-order of several objects', () => {
	it.each([
		['forward', [A, B], [C, A, B]],
		['backward', [B, C], [B, C, A]],
		['forward', [B, C], [A, B, C]],
		['backward', [A, B], [A, B, C]],
		['toFront', [B, A], [C, A, B]],
		['toBack', [C, B], [B, C, A]]
	] as const)('%s %j', (operation, selected, expected) => {
		const { yDoc, doc } = load()
		setRoot(doc, [A, B, C])
		reorderObjects(yDoc, doc, selected, operation)
		expect(ids(doc.r)).toEqual(expected)
	})
})

describe('resizing a flat line', () => {
	const pts = [
		[0, 0],
		[100, 0]
	]
	const line = { t: 'L', xy: [0, 0], wh: [100, 0], pts } as unknown as StoredObject

	it('gives it no height', () => {
		const { yDoc, doc } = load()
		doc.o.set(A, line)
		resizeObject(yDoc, doc, A, { height: 100 })
		expect(doc.o.get(A)).toEqual(line)
	})

	it('scales its length', () => {
		const { yDoc, doc } = load()
		doc.o.set(A, line)
		resizeObject(yDoc, doc, A, { width: 200 })
		expect(doc.o.get(A)).toMatchObject({
			wh: [200, 0],
			pts: [
				[0, 0],
				[200, 0]
			]
		})
	})
})

describe('two clients', () => {
	/** Two synced docs with two layers */
	function pair() {
		const one = load()
		const layers = [1, 2].map(() => createContainer(one.yDoc, one.doc, 'layer'))
		const yDoc = new Y.Doc()
		Y.applyUpdate(yDoc, Y.encodeStateAsUpdate(one.yDoc))
		const two = { yDoc, doc: getOrCreateDocument(yDoc, true) }
		const sync = () => {
			Y.applyUpdate(two.yDoc, Y.encodeStateAsUpdate(one.yDoc))
			Y.applyUpdate(one.yDoc, Y.encodeStateAsUpdate(two.yDoc))
		}
		return { one, two, layers, sync }
	}

	it('keep a z-order change and a concurrent move', () => {
		const { one, two, sync } = pair()
		reorderObjects(one.yDoc, one.doc, [A], 'toFront')
		updateObjectPosition(two.yDoc, two.doc, A, 300, 400)
		sync()

		for (const { doc } of [one, two]) {
			expect(doc.o.get(A)?.xy).toEqual([300, 400])
			expect(drawn(doc).at(-1)).toBe(A)
		}
	})

	it('see one object after moving it to two layers', () => {
		const { one, two, layers, sync } = pair()
		moveObject(one.yDoc, one.doc, A, layers[0])
		moveObject(two.yDoc, two.doc, A, layers[1])
		sync()

		for (const { doc } of [one, two]) {
			expect(layers.map((id) => ids(doc.ch.get(id)))).toEqual([[A], [A]])
			expect(drawn(doc).filter((id) => id === A)).toHaveLength(1)
		}
		moveObject(one.yDoc, one.doc, A, undefined)
		expect(layers.map((id) => ids(one.doc.ch.get(id)))).toEqual([[], []])
	})

	it('still see two layers moved into each other, and can take them apart', () => {
		const { one, two, layers, sync } = pair()
		moveObject(one.yDoc, one.doc, A, layers[0])
		sync()
		moveContainer(one.yDoc, one.doc, layers[0], layers[1])
		moveContainer(two.yDoc, two.doc, layers[1], layers[0])
		sync()

		const [top, inner] = [...layers].sort()
		for (const { doc } of [one, two]) {
			expect(ids(doc.r)).not.toContain(top)
			const rows = getLayerRows(doc)
			expect(rows.get('')).toContainEqual([1, top])
			expect(rows.get(top)).toContainEqual([1, inner])
			expect(drawn(doc)).toContain(A)
			expect(getAbsoluteBounds(doc, A)).not.toBeNull()
		}

		reorderContainer(one.yDoc, one.doc, top, 0)
		expect(ids(one.doc.r)?.[0]).toBe(top)
		expect(one.doc.c.get(top)?.p).toBeUndefined()
		expect(ids(one.doc.ch.get(top))).toContain(inner)
		expect(ids(one.doc.ch.get(inner))).not.toContain(top)
	})
})

describe('moving a container into itself', () => {
	it('does nothing, at any depth', () => {
		const { yDoc, doc } = load()
		const outer = createContainer(yDoc, doc, 'layer')
		const inner = createContainer(yDoc, doc, 'group', { parentId: outer })
		moveObject(yDoc, doc, A, inner)
		const before = yDoc.toJSON()

		moveContainer(yDoc, doc, outer, outer, 0)
		moveContainer(yDoc, doc, outer, inner, 0)
		expect(yDoc.toJSON()).toEqual(before)
		expect(drawn(doc)).toContain(A)
	})
})

// vim: ts=4
