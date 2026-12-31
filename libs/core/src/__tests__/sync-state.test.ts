// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `joinSync`: one state for a document and a second store beside it. */

import { joinSync } from '../sync-state'
import { fakeSource } from './helpers'

it('shows what is pending or lost in either', () => {
	const main = fakeSource()
	const extra = fakeSource()
	const joined = joinSync(main, extra)
	expect(joined.getSyncState()).toMatchObject({ pending: false, lost: undefined })

	extra.set({ pending: true, pendingSince: 200 })
	expect(joined.getSyncState()).toMatchObject({ pending: true, pendingSince: 200 })
	main.set({ pending: true, pendingSince: 100 })
	expect(joined.getSyncState().pendingSince).toBe(100)
	extra.set({ pending: false, pendingSince: undefined, lost: true })
	expect(joined.getSyncState()).toMatchObject({ pending: true, pendingSince: 100, lost: true })
})

it('is safe on the device only if every pending edit is', () => {
	const main = fakeSource({ safeOnDevice: true })
	const extra = fakeSource({ pending: true })
	const joined = joinSync(main, extra)
	expect(joined.getSyncState().safeOnDevice).toBe(false)
	extra.set({ safeOnDevice: true })
	expect(joined.getSyncState().safeOnDevice).toBe(true)
	main.set({ pending: true, safeOnDevice: false })
	expect(joined.getSyncState().safeOnDevice).toBe(false)
})

it('follows the link of the main source only', () => {
	const main = fakeSource()
	const extra = fakeSource({ connected: false })
	const joined = joinSync(main, extra)
	expect(joined.getSyncState().connected).toBe(true)
	extra.set({ connected: true })
	main.set({ connected: false })
	expect(joined.getSyncState().connected).toBe(false)
})

it('returns the same object until something changes', () => {
	const main = fakeSource()
	const extra = fakeSource()
	const joined = joinSync(main, extra)
	const state = joined.getSyncState()
	extra.set({ connected: false })
	expect(joined.getSyncState()).toBe(state)
	extra.set({ pending: true })
	expect(joined.getSyncState()).not.toBe(state)
})

it('listens to both, and stops with one call', () => {
	const main = fakeSource()
	const extra = fakeSource()
	let calls = 0
	const stop = joinSync(main, extra).onSyncChange(() => {
		calls++
	})
	main.set({ pending: true })
	extra.set({ pending: true })
	expect(calls).toBe(2)
	stop()
	expect([main.count(), extra.count()]).toEqual([0, 0])
})

// vim: ts=4
