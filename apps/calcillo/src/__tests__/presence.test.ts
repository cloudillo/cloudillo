// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Peers' presence states are untrusted: only valid ones become marks

import type { PresenceEntry } from '@cloudillo/core'

import { remoteMarks } from '../grid/presence'
import { toSheetId } from '../model/ids'

const S1 = toSheetId('sheet1_00000')
const S2 = toSheetId('sheet2_00000')

const entry = (state: unknown, over: Partial<PresenceEntry> = {}) =>
	({ clientId: 2, self: false, hue: 120, state, ...over }) as PresenceEntry
const marks = (state: Record<string, unknown>) =>
	remoteMarks([entry({ sheet: S1, cell: { r: 1, c: 2 }, ...state })], S1)

const CELL = { r0: 1, c0: 2, r1: 1, c1: 2 }

it('skips this client, other sheets and empty states', () => {
	const cell = { r: 0, c: 0 }
	const entries = [
		entry({ sheet: S1, cell }, { self: true }),
		entry({ sheet: S2, cell }),
		entry({ cell }),
		entry(undefined)
	]
	expect(remoteMarks(entries, S1)).toEqual([])
})

it.each([
	undefined,
	null,
	'A1',
	{ r: 1 },
	{ r: -1, c: 0 },
	{ r: 0.5, c: 0 },
	{ r: '1', c: 0 },
	{ r: 0, c: Number.POSITIVE_INFINITY }
])('drops the malformed cell %j', (cell) => {
	expect(marks({ cell })).toEqual([])
})

it.each([undefined, 'A1:B2', { r0: 0, c0: 0, r1: 1 }, { r0: 0, c0: 0, r1: -1, c1: 1 }])(
	'falls back to the cell for the range %j',
	(range) => {
		expect(marks({ range })).toMatchObject([{ range: CELL, cell: { r: 1, c: 2 } }])
	}
)

it('normalizes a reversed range', () => {
	expect(marks({ range: { r0: 5, c0: 4, r1: 1, c1: 2 } })[0]?.range).toEqual({
		r0: 1,
		c0: 2,
		r1: 5,
		c1: 4
	})
})

it('is dashed only while editing', () => {
	expect(
		[true, false, 'yes', 1, undefined].map((editing) => marks({ editing })[0]?.dashed)
	).toEqual([true, false, false, false, false])
})

it('takes the colour from the hue of the entry, never from the state', () => {
	const [m] = marks({ color: 'red', hue: 7, user: { color: 'red' } })
	expect(m?.color).toBe('hsl(120 70% 45%)')
})

// vim: ts=4
