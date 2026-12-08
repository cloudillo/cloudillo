// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `loadCommunityNotificationCounts`: only the latest successful request writes the count. */

import type { ApiClient } from '@cloudillo/core'
import { jest } from '@jest/globals'

import { loadCommunityNotificationCounts } from '../context/atoms.js'
import type { CommunityRef } from '../context/types.js'

function setup(idTag: string) {
	const state = {
		communities: [
			{
				idTag,
				name: idTag,
				isFavorite: false,
				showInHome: true,
				unreadCount: 3,
				lastActivityAt: null
			} as CommunityRef
		]
	}
	const setCommunities = (fn: (prev: CommunityRef[]) => CommunityRef[]) => {
		state.communities = fn(state.communities)
	}
	let releaseSlow: () => void = () => {}
	const slow = {
		notifications: {
			count: () =>
				new Promise((resolve) => {
					releaseSlow = () => resolve({ pending: 0, unseen: 5 })
				})
		}
	} as unknown as ApiClient
	const plain = loadCommunityNotificationCounts([idTag], async () => slow, setCommunities)
	return { state, setCommunities, plain, release: () => releaseSlow() }
}

it('keeps the markSeen count when an earlier plain count resolves later', async () => {
	const { state, setCommunities, plain, release } = setup('comm.tld')
	const fast = {
		notifications: {
			seen: async () => {},
			count: async () => ({ pending: 0, unseen: 0 })
		}
	} as unknown as ApiClient
	await loadCommunityNotificationCounts(['comm.tld'], async () => fast, setCommunities, {
		markSeen: true
	})
	release()
	await plain

	expect(state.communities[0].unreadCount).toBe(0)
})

it('applies the earlier plain count when the newer markSeen request fails', async () => {
	const { state, setCommunities, plain, release } = setup('other.tld')
	const failing = {
		notifications: {
			seen: async () => {
				throw new Error('offline')
			},
			count: async () => ({ pending: 0, unseen: 0 })
		}
	} as unknown as ApiClient
	const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
	await loadCommunityNotificationCounts(['other.tld'], async () => failing, setCommunities, {
		markSeen: true
	})
	release()
	await plain
	warn.mockRestore()

	expect(state.communities[0].unreadCount).toBe(5)
})

// vim: ts=4
