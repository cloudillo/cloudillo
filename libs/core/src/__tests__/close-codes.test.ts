// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	CLOSE_DENIED,
	CLOSE_NOT_FOUND,
	CLOSE_TOO_LARGE,
	CLOSE_UNAUTHORIZED,
	CLOSE_UPDATE_REFUSED,
	CLOSE_UPDATE_UNSENT,
	closeCodeError
} from '../close-codes.js'

describe('closeCodeError', () => {
	it.each([
		[CLOSE_UNAUTHORIZED, 'You no longer have access', true],
		[CLOSE_DENIED, 'You no longer have access', true],
		[CLOSE_NOT_FOUND, 'Document not found', true],
		[CLOSE_TOO_LARGE, 'Document too large to sync', false],
		[CLOSE_UPDATE_REFUSED, "Couldn't save your changes", false],
		[CLOSE_UPDATE_UNSENT, "Couldn't save your changes", true],
		[1006, 'Connection error', true],
		[undefined, 'Connection error', true]
	])('%s → %s (retry %s)', (code, title, retry) => {
		expect(closeCodeError(code)).toEqual({ title, retry })
	})

	it('uses the given fallback for an unmapped code', () => {
		expect(closeCodeError(4499, 'x').title).toBe('x')
	})
})
