// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { isPostVisibility } from '../apps/feed/VisibilitySelector.js'

describe('isPostVisibility', () => {
	it.each(['public', 'connected', 'followers'])('accepts %s', (v) => {
		expect(isPostVisibility(v)).toBe(true)
	})

	it.each(['P', 'direct', ''])('rejects %p', (v) => {
		expect(isPostVisibility(v)).toBe(false)
	})
})
