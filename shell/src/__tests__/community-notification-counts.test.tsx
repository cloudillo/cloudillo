// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useCommunityNotificationCounts`: leader gate, pending skip, mark-seen once per entry. */

import { jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import * as React from 'react'

import type { CommunityRef } from '../context/types.js'
import { mockCloudilloReact } from './helpers/mocks.js'

const clients: Record<
	string,
	{ notifications: { seen: jest.Mock<() => Promise<void>>; count: jest.Mock } }
> = {}
const clientFor = (idTag: string) => {
	clients[idTag] ??= {
		notifications: {
			seen: jest.fn(async () => {}),
			count: jest.fn(async () => ({ pending: 1, unseen: 1 }))
		}
	}
	return clients[idTag]
}
const leaders = new Set(['a.tld', 'b.tld', 'p.tld'])
const getTokenFor = jest.fn(async (idTag: string) => ({
	token: 't',
	roles: leaders.has(idTag) ? ['leader'] : ['member']
}))
const getClientFor = jest.fn((idTag: string) => clientFor(idTag))

const hooks = await import('../context/hooks.js')
jest.unstable_mockModule('../context/hooks.js', () => ({
	...hooks,
	useApiContext: () => ({ getTokenFor, getClientFor })
}))
await mockCloudilloReact({ useAuth: () => [{ idTag: 'me.tld' }] })

const { useCommunityNotificationCounts } = await import(
	'../context/useCommunityNotificationCounts.js'
)

const comm = (idTag: string, over: Partial<CommunityRef> = {}) =>
	({ idTag, name: idTag, unreadCount: 0, ...over }) as CommunityRef

function setup(communities: CommunityRef[], activeIdTag?: string) {
	const store = createStore()
	const wrapper = ({ children }: { children: React.ReactNode }) => (
		<Provider store={store}>{children}</Provider>
	)
	return renderHook(
		(p: { communities: CommunityRef[]; active?: string }) =>
			useCommunityNotificationCounts(p.communities, p.active),
		{ wrapper, initialProps: { communities, active: activeIdTag } }
	)
}

const flush = () => act(async () => {})

beforeEach(() => {
	for (const k of Object.keys(clients)) delete clients[k]
	getClientFor.mockClear()
})

it('does not count a community it does not lead', async () => {
	setup([comm('m.tld')])
	await flush()
	expect(getClientFor).not.toHaveBeenCalled()
})

it('marks the active community seen once per entry', async () => {
	const h = setup([comm('a.tld')], 'a.tld')
	await flush()
	expect(clients['a.tld'].notifications.seen).toHaveBeenCalledTimes(1)
	h.rerender({ communities: [comm('a.tld'), comm('b.tld')], active: 'a.tld' })
	await flush()
	expect(clients['a.tld'].notifications.seen).toHaveBeenCalledTimes(1)
})

it('re-arms mark-seen after leaving to home', async () => {
	const communities = [comm('a.tld')]
	const h = setup(communities, 'a.tld')
	await flush()
	h.rerender({ communities, active: undefined })
	await flush()
	h.rerender({ communities, active: 'a.tld' })
	await flush()
	expect(clients['a.tld'].notifications.seen).toHaveBeenCalledTimes(2)
})

it('does not count a pending community', async () => {
	setup([comm('p.tld', { isPending: true })])
	await flush()
	expect(getClientFor).not.toHaveBeenCalled()
})

// vim: ts=4
