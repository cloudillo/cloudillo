// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	CLOSE_DENIED,
	CLOSE_NOT_FOUND,
	CLOSE_QUOTA,
	CLOSE_REPLACED,
	CLOSE_TOO_LARGE,
	CLOSE_UNAUTHORIZED,
	CLOSE_UPDATE_REFUSED,
	CLOSE_UPDATE_UNSENT,
	closeCodeError,
	createReloadGuard,
	REPLACED_RELOAD_GUARD_MS
} from '../close-codes.js'

describe('closeCodeError', () => {
	it.each([
		[CLOSE_UNAUTHORIZED, 'Your session has expired', true],
		[CLOSE_DENIED, 'You no longer have access', true],
		[CLOSE_NOT_FOUND, 'Document not found', true],
		[CLOSE_TOO_LARGE, 'Document too large to sync', false],
		[CLOSE_QUOTA, 'Storage is full', true],
		[CLOSE_UPDATE_REFUSED, "Couldn't save your changes", false],
		[CLOSE_UPDATE_UNSENT, "Couldn't save your changes", true],
		[CLOSE_REPLACED, 'Document was replaced', true],
		[1006, 'Connection error', true],
		[undefined, 'Connection error', true]
	])('%s → %s (retry %s)', (code, title, retry) => {
		expect(closeCodeError(code)).toEqual({ title, retry })
	})

	it('uses the given fallback for an unmapped code', () => {
		expect(closeCodeError(4499, 'x').title).toBe('x')
	})
})

it('createReloadGuard: one reload per guard time, each guard on its own', () => {
	const real = Date.now
	let now = 1000
	Date.now = () => now
	try {
		const mayReload = createReloadGuard()
		expect(mayReload()).toBe(true)
		now += REPLACED_RELOAD_GUARD_MS - 1
		expect(mayReload()).toBe(false)
		expect(createReloadGuard()()).toBe(true)
		now += 1
		expect(mayReload()).toBe(true)
		expect(mayReload()).toBe(false)
	} finally {
		Date.now = real
	}
})
