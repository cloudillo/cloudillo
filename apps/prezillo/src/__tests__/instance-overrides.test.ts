// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Template instances: overrides per type, an explicit "none" over a template's value, and what
 * unlocking and resetting a property group stores.
 */

import * as Y from 'yjs'

import {
	getOrCreateDocument,
	isPropertyGroupLocked,
	type LineObject,
	NO_SHADOW,
	resetPropertyGroup,
	resizeObject,
	resolveObject,
	resolveShapeStyle,
	resolveTextStyle,
	toObjectId,
	unlockIfLocked,
	unlockPropertyGroup,
	updateObject,
	updateObjectPivot,
	updateObjectShapeStyle,
	updateObjectTextStyle
} from '../crdt'
import type { StoredObject } from '../crdt/stored-types'

const PROTO = toObjectId('P1')
const INST = toObjectId('I1')

/** A template object and its instance, which stores only `own` */
function load(proto: object, own: object = {}) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	const base = { xy: [0, 0], wh: [100, 50], ...proto } as unknown as StoredObject
	// Set after opening, which detaches an instance whose template is missing, as here
	doc.o.set(PROTO, base)
	doc.o.set(INST, { t: base.t, proto: PROTO, ...own } as unknown as StoredObject)
	return {
		yDoc,
		doc,
		stored: () => doc.o.get(INST) as unknown as Record<string, unknown>,
		line: () => resolveObject(doc, INST) as LineObject
	}
}

const PTS = [
	[0, 0],
	[100, 50]
]
const LINE = { t: 'L', pts: PTS, sa: ['T'], s: { sd: '8 4', sh: [4, 4, 0, '#000000'] } }
const CONNECTOR = { t: 'C', sa: 't', ea: 'b', sar: ['T'] }
const TEXT = { t: 'T', ts: { td: 'u', lb: 'star', fw: 'bold' } }

describe('own values', () => {
	it('shows the arrows and points of a line instance', () => {
		const own = [
			[0, 0],
			[10, 10]
		]
		const { line } = load(LINE, { pts: own, ea: ['C'] })
		expect(line().points).toEqual(own)
		expect(line().startArrow?.type).toBe('triangle')
		expect(line().endArrow?.type).toBe('circle')
	})

	it('shows the arrows of a connector instance', () => {
		const { line } = load(CONNECTOR, { sar: null, ear: ['C'] })
		expect(line().startArrow).toBeUndefined()
		expect(line().endArrow?.type).toBe('circle')
	})

	it('shows the columns and rows of a grid instance, and resets them', () => {
		const { yDoc, doc } = load({ t: 'Tg', c: 3, rw: 2 })
		unlockIfLocked(yDoc, doc, INST, 'tableGrid')
		updateObject(yDoc, doc, INST, { cols: 5 })
		expect(resolveObject(doc, INST)).toMatchObject({ cols: 5, rows: 2 })
		resetPropertyGroup(yDoc, doc, INST, 'tableGrid')
		expect(resolveObject(doc, INST)).toMatchObject({ cols: 3, rows: 2 })
	})
})

describe('explicit none', () => {
	it('removes an arrow of the template', () => {
		const { yDoc, doc, stored, line } = load(LINE)
		updateObject(yDoc, doc, INST, { startArrow: { type: 'none' } })
		expect(stored().sa).toBeNull()
		expect(line().startArrow).toBeUndefined()
	})

	it('deletes the key on a plain object', () => {
		const { yDoc, doc } = load(LINE)
		updateObject(yDoc, doc, PROTO, { startArrow: { type: 'none' } })
		expect(doc.o.get(PROTO)).not.toHaveProperty('sa')
	})

	it('removes the shadow and dash of the template', () => {
		const { yDoc, doc } = load(LINE)
		updateObjectShapeStyle(yDoc, doc, INST, { sh: NO_SHADOW, sd: '' })
		const style = resolveShapeStyle(doc, doc.o.get(INST)!)
		expect(style.shadow).toBeUndefined()
		expect(style.strokeDasharray).toBe('')
	})

	it('removes the decoration and bullet of the template', () => {
		const { yDoc, doc, stored } = load(TEXT)
		updateObjectTextStyle(yDoc, doc, INST, { td: null, lb: null })
		expect(stored().ts).toEqual({ td: null, lb: '' })
		const style = resolveTextStyle(doc, doc.o.get(INST)!)
		expect(style.textDecoration).toBe('none')
		expect(style.listBullet).toBeFalsy()
		expect(style.fontWeight).toBe('bold')
	})
})

describe('unlock and reset', () => {
	it('unlocks a rotation the template does not store', () => {
		const { yDoc, doc, stored } = load(LINE)
		unlockPropertyGroup(yDoc, doc, INST, 'rotation')
		expect(stored().r).toBe(0)
		expect(isPropertyGroupLocked(doc, INST, 'rotation')).toBe(false)
	})

	it('unlocks both arrows, with null for the one the template lacks', () => {
		const { yDoc, doc, stored } = load(LINE)
		unlockPropertyGroup(yDoc, doc, INST, 'arrows')
		expect(stored()).toMatchObject({ sa: ['T'], ea: null })
		expect(isPropertyGroupLocked(doc, INST, 'arrows')).toBe(false)

		resetPropertyGroup(yDoc, doc, INST, 'arrows')
		expect(stored()).not.toHaveProperty('sa')
		expect(stored()).not.toHaveProperty('ea')
		expect(isPropertyGroupLocked(doc, INST, 'arrows')).toBe(true)
	})

	it("leaves a connector's anchors alone", () => {
		const { yDoc, doc, stored } = load(CONNECTOR, { sa: 'l' })
		expect(isPropertyGroupLocked(doc, INST, 'arrows')).toBe(true)
		unlockPropertyGroup(yDoc, doc, INST, 'arrows')
		expect(stored()).toMatchObject({ sa: 'l', sar: ['T'], ear: null })
		expect(stored()).not.toHaveProperty('ea')
		resetPropertyGroup(yDoc, doc, INST, 'arrows')
		expect(stored()).toHaveProperty('sa', 'l')
		expect(stored()).not.toHaveProperty('sar')
	})

	it('has no arrows on other types', () => {
		const { yDoc, doc } = load({ t: 'R' })
		unlockPropertyGroup(yDoc, doc, INST, 'arrows')
		expect(isPropertyGroupLocked(doc, INST, 'arrows')).toBe(true)
	})

	it('does not unlock an overridden group again', () => {
		const { yDoc, doc, stored } = load(LINE, { sa: ['C'] })
		unlockIfLocked(yDoc, doc, INST, 'arrows')
		expect(stored().sa).toEqual(['C'])
	})

	it('copies the points of a line with its size, and removes them on reset', () => {
		const { yDoc, doc, stored } = load(LINE)
		unlockPropertyGroup(yDoc, doc, INST, 'size')
		expect(stored()).toMatchObject({ wh: [100, 50], pts: PTS })
		resetPropertyGroup(yDoc, doc, INST, 'size')
		expect(stored()).not.toHaveProperty('wh')
		expect(stored()).not.toHaveProperty('pts')
	})
})

describe('image overrides', () => {
	const IMAGE = { t: 'I', fid: 'f1', cp: [0, 0, 0.5, 1], alt: 'A cat' }
	const CP = [0.2, 0.2, 0.5, 0.5]

	it("counts an own crop as an own picture, and resets to the template's", () => {
		const { yDoc, doc, stored } = load(IMAGE, { cp: CP })
		expect(isPropertyGroupLocked(doc, INST, 'picture')).toBe(false)
		resetPropertyGroup(yDoc, doc, INST, 'picture')
		expect(stored()).toEqual({ t: 'I', proto: PROTO })
		expect(resolveObject(doc, INST)).toHaveProperty('crop', IMAGE.cp)
	})

	it('resets the crop with the size it was made for', () => {
		const { yDoc, doc, stored } = load(IMAGE, { wh: [50, 50], cp: CP })
		resetPropertyGroup(yDoc, doc, INST, 'size')
		expect(stored()).toEqual({ t: 'I', proto: PROTO })
	})

	it("does not crop another file with the template's crop", () => {
		const { yDoc, doc, stored } = load(IMAGE, { wh: [50, 50], fid: 'f2', cp: CP })
		resetPropertyGroup(yDoc, doc, INST, 'size')
		expect(stored()).toEqual({ t: 'I', proto: PROTO, fid: 'f2', cp: null })
	})

	it('resets file, crop and size with the picture', () => {
		const { yDoc, doc, stored } = load(IMAGE, { wh: [50, 50], fid: 'f2', cp: CP })
		resetPropertyGroup(yDoc, doc, INST, 'picture')
		expect(stored()).toEqual({ t: 'I', proto: PROTO })
	})

	it('resets the alt text on its own', () => {
		const { yDoc, doc, stored } = load(IMAGE, { cp: CP, alt: 'A dog' })
		resetPropertyGroup(yDoc, doc, INST, 'alt')
		expect(stored()).toEqual({ t: 'I', proto: PROTO, cp: CP })
		expect(resolveObject(doc, INST)).toHaveProperty('alt', 'A cat')
	})
})

describe('position after a reset', () => {
	const IMAGE = { t: 'I', fid: 'f1' }

	function expectPosition(stored: Record<string, unknown>, x: number, y: number) {
		const xy = stored.xy as [number, number]
		expect(xy[0]).toBeCloseTo(x)
		expect(xy[1]).toBeCloseTo(y)
	}

	it('stays where it is shown when the pivot of a rotated object is reset', () => {
		const { yDoc, doc, stored } = load({ t: 'R', wh: [200, 100], r: 90 })
		updateObjectPivot(yDoc, doc, INST, 0, 0)
		expectPosition(stored(), 150, -50)
		resetPropertyGroup(yDoc, doc, INST, 'pivot')
		expect(stored()).not.toHaveProperty('pv')
		expectPosition(stored(), 0, 0)
	})

	it.each(['picture', 'size'] as const)('undoes the shift of a cropped edge: %s', (group) => {
		// 50 of 100 cropped away on the left
		const own = { xy: [350, 20], wh: [50, 50], cp: [0.5, 0, 0.5, 1] }
		const { yDoc, doc, stored } = load(IMAGE, own)
		resetPropertyGroup(yDoc, doc, INST, group)
		expect(stored()).not.toHaveProperty('cp')
		expectPosition(stored(), 300, 20)
	})

	it('undoes it on a rotated image too', () => {
		// The box of a 100x50 image at 0,0 turned by 90 degrees, without its left half: the middle of
		// that is 25 below the middle of the whole one
		const own = { xy: [25, 25], wh: [50, 50], cp: [0.5, 0, 0.5, 1] }
		const { yDoc, doc, stored } = load({ ...IMAGE, r: 90 }, own)
		resetPropertyGroup(yDoc, doc, INST, 'picture')
		expectPosition(stored(), 0, 0)
	})

	it("goes back to the part the template's crop shows", () => {
		// Template: the right half at 0,0; own: its left edge moved in by 50 of 100
		const own = { xy: [50, 0], wh: [50, 50], cp: [0.75, 0, 0.25, 1] }
		const { yDoc, doc, stored } = load({ ...IMAGE, cp: [0.5, 0, 0.5, 1] }, own)
		resetPropertyGroup(yDoc, doc, INST, 'picture')
		expectPosition(stored(), 0, 0)
	})

	it('does not move a box whose picture was only moved under it', () => {
		const own = { xy: [300, 20], cp: [0.2, 0, 0.5, 1] }
		const { yDoc, doc, stored } = load({ ...IMAGE, cp: [0, 0, 0.5, 1] }, own)
		resetPropertyGroup(yDoc, doc, INST, 'picture')
		expectPosition(stored(), 300, 20)
	})
})

describe('resizing a line', () => {
	it('scales the points of an instance into its own', () => {
		const { yDoc, doc, line } = load(LINE)
		resizeObject(yDoc, doc, INST, { width: 200, height: 25 })
		expect(line().points).toEqual([
			[0, 0],
			[200, 25]
		])
		expect(doc.o.get(PROTO)).toHaveProperty('pts', PTS)
	})

	it('leaves an axis without extent alone', () => {
		const flat = [
			[0, 0],
			[100, 0]
		]
		const { yDoc, doc, line } = load({ ...LINE, wh: [100, 0], pts: flat })
		resizeObject(yDoc, doc, INST, { width: 50, height: 10 })
		expect(line().points).toEqual([
			[0, 0],
			[50, 0]
		])
	})
})

// vim: ts=4
