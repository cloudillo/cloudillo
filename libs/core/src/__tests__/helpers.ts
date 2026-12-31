// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { SyncState } from '../sync-state'

/** A `SyncSource` whose state the test sets; `count()` tells how many listen. */
export function fakeSource(init: Partial<SyncState> = {}) {
	const listeners = new Set<() => void>()
	let state: SyncState = { connected: true, pending: false, safeOnDevice: false, ...init }
	return {
		getSyncState: () => state,
		onSyncChange: (cb: () => void) => {
			listeners.add(cb)
			return () => void listeners.delete(cb)
		},
		set: (change: Partial<SyncState>) => {
			state = { ...state, ...change }
			for (const cb of [...listeners]) cb()
		},
		count: () => listeners.size
	}
}

// vim: ts=4
