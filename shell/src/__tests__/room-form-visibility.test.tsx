// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// `describeRoom`'s visibility phrase for every file visibility word. `.test.tsx` so jest gives
// this suite jsdom: the helper lives in a component module.

import type { TFunction } from 'i18next'

import { describeRoom, type RoomSettings } from '../settings/room-form.js'

const t = ((s: string) => s) as unknown as TFunction

const seen = (visibility: RoomSettings['visibility']) =>
	describeRoom({ minRole: null, visibility, closed: false }, t).split(' · ')[1]

describe('describeRoom visibility', () => {
	it.each([
		['public', 'visible to everyone'],
		['verified', 'visible to signed-in people'],
		['followers', 'visible to followers'],
		['connected', 'visible to connections'],
		['subscribed', 'visible to subscribers'],
		['direct', 'hidden from people who cannot enter'],
		['unknown', 'hidden from people who cannot enter'],
		[undefined, 'hidden from people who cannot enter']
	] as const)('%s → %s', (visibility, phrase) => {
		expect(seen(visibility)).toBe(phrase)
	})

	it('joins the role floor, closed flag and visibility', () => {
		expect(
			describeRoom({ minRole: 'supporter', visibility: 'connected', closed: true }, t)
		).toBe('Supporters and above · invitation only · visible to connections')
	})
})

// vim: ts=4
