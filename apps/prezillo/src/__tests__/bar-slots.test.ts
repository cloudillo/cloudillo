// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	type BarMode,
	type BarSlot,
	computeBarSlots,
	MAX_BAR_SLOTS
} from '../components/PropertyBar/bar-slots'
import type { ObjectType } from '../crdt'

const TEXT: BarSlot[] = ['font', 'align', 'textColor', 'more']
const SHAPE: BarSlot[] = ['fill', 'stroke', 'more']
const LINE: BarSlot[] = ['stroke', 'arrows', 'more']

// A Record, so that a new type has to be added here
const SINGLE: Record<ObjectType, BarSlot[]> = {
	text: TEXT,
	statevar: TEXT,
	rect: SHAPE,
	ellipse: SHAPE,
	polygon: SHAPE,
	path: SHAPE,
	line: LINE,
	connector: LINE,
	image: ['more'],
	embed: ['more'],
	document: ['more'],
	qrcode: ['more'],
	pollframe: ['more'],
	tablegrid: ['more'],
	symbol: ['more'],
	unknown: ['more']
}
const TYPES = Object.keys(SINGLE) as ObjectType[]

const MULTI: [ObjectType[], BarSlot[]][] = [
	[
		['text', 'text'],
		['arrange', 'font', 'align', 'textColor', 'more']
	],
	[
		['text', 'statevar'],
		['arrange', 'font', 'align', 'textColor', 'more']
	],
	[
		['rect', 'ellipse', 'path'],
		['arrange', 'fill', 'stroke', 'more']
	],
	[
		['line', 'connector'],
		['arrange', 'stroke', 'arrows', 'more']
	],
	[
		['line', 'rect'],
		['arrange', 'stroke', 'more']
	],
	[
		['text', 'rect'],
		['arrange', 'more']
	],
	[
		['rect', 'rect', 'image'],
		['arrange', 'more']
	]
]

const MODES: Record<BarMode, BarSlot[]> = {
	pivot: ['done', 'cancel'],
	crop: ['done', 'cancel', 'reset'],
	gradient: ['done', 'cancel']
}

describe('computeBarSlots', () => {
	it.each(TYPES)('single %s', (type) => {
		expect(computeBarSlots([type])).toEqual(SINGLE[type])
	})

	it.each(MULTI)('multi %j', (types, slots) => {
		expect(computeBarSlots(types)).toEqual(slots)
	})

	it.each(Object.keys(MODES) as BarMode[])('mode %s', (mode) => {
		expect(computeBarSlots(['rect'], mode)).toEqual(MODES[mode])
	})

	it('has only `more` without editable objects', () => {
		expect(computeBarSlots([])).toEqual(['more'])
	})

	it('never exceeds the maximum', () => {
		expect(MAX_BAR_SLOTS).toBe(5)
		for (const a of TYPES) {
			expect(computeBarSlots([a]).length).toBeLessThanOrEqual(MAX_BAR_SLOTS)
			for (const b of TYPES) {
				expect(computeBarSlots([a, b]).length).toBeLessThanOrEqual(MAX_BAR_SLOTS)
			}
		}
		for (const mode of Object.keys(MODES) as BarMode[]) {
			expect(computeBarSlots(['text', 'text'], mode).length).toBeLessThanOrEqual(
				MAX_BAR_SLOTS
			)
		}
	})
})

// vim: ts=4
