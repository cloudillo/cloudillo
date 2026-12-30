// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { resolveContextColor } from '../context/context-colors.js'

describe('resolveContextColor', () => {
	const colors = { 'me.org': 'teal', 'comm.tld|me.org': 'amber', 'old.tld': 'mauve' }

	it('returns a known swatch', () => {
		expect(resolveContextColor(colors, 'me.org')).toBe('teal')
		expect(resolveContextColor(colors, 'comm.tld|me.org')).toBe('amber')
	})

	it('falls back to the default for an unknown swatch', () => {
		expect(resolveContextColor(colors, 'old.tld')).toBeUndefined()
	})

	it('leaves home untinted when it has no entry', () => {
		expect(resolveContextColor({}, 'me.org')).toBeUndefined()
	})

	it('leaves an unpinned community on the default tint', () => {
		expect(resolveContextColor(colors, undefined)).toBeUndefined()
	})
})

// vim: ts=4
