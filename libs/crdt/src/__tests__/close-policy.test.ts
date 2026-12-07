// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { classifyClose, largePostFailure, QUICK_1009_MS } from '../close-policy.js'

describe('classifyClose', () => {
	it('keeps a single quick 1009 as not too large and starts a streak', () => {
		expect(classifyClose(1009, 500, false)).toEqual({ tooLarge: false, quick: true })
	})

	it('escalates two consecutive quick 1009s to too-large', () => {
		const first = classifyClose(1009, 500, false)
		expect(classifyClose(1009, 800, first.quick)).toEqual({ tooLarge: true, quick: true })
	})

	it('does not escalate a 1009 on a long-lived connection, and resets the streak', () => {
		expect(classifyClose(1009, QUICK_1009_MS, true)).toEqual({ tooLarge: false, quick: false })
	})

	it('resets the streak on any other close', () => {
		const other = classifyClose(1006, 100, true)
		expect(other).toEqual({ tooLarge: false, quick: false })
		expect(classifyClose(1009, 100, other.quick).tooLarge).toBe(false)
	})

	it('never flags non-1009 codes', () => {
		for (const code of [1000, 1001, 1006, 4401, 4403, 4404]) {
			expect(classifyClose(code, 100, true).tooLarge).toBe(false)
		}
	})
})

describe('largePostFailure', () => {
	it.each([
		[401, 'refresh'],
		[413, 'tooLarge'],
		[403, 'denied'],
		[404, 'missing'],
		[400, 'refused'],
		[411, 'refused'],
		[422, 'refused'],
		[429, 'retry'],
		[503, 'retry'],
		[0, 'reconnect'],
		[408, 'reconnect'],
		[409, 'reconnect'],
		[500, 'reconnect'],
		[502, 'reconnect']
	])('%i -> %s', (status, action) => {
		expect(largePostFailure(status)).toBe(action)
	})
})
