// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useGlobalUnreadProbe`: one `/me/summary` per node, its TTL bypasses and the stored counts. */

import { jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'
import { atom, createStore, Provider, useAtomValue } from 'jotai'
import * as React from 'react'

import type { CommunityRef } from '../context/types.js'
import { mockCloudilloReact } from './helpers/mocks.js'

type Summary = {
	notifications?: { unread: number; unseen: number; pending: number }
	connRequests?: { members: number; partners: number }
}
const DAY = 86_400_000

const own = {
	profiles: { get: jest.fn(async (_idTag: string) => null) },
	profile: { summary: jest.fn(async (_q?: object) => ({ unreadConversations: 0 })) },
	notifications: { count: jest.fn(async () => ({ unread: 0, unseen: 0, pending: 0 })) }
}
const summaries: Record<string, jest.Mock<(q?: object) => Promise<Summary>>> = {
	'c1.tld': jest.fn(async () => ({})),
	'c2.tld': jest.fn(async () => ({}))
}
const getTokenFor = jest.fn(async (_idTag: string, _o?: object) => ({ token: 't', roles: [] }))
const getClientFor = jest.fn((idTag: string, _o?: object) => ({
	profile: { summary: summaries[idTag] }
}))

let authIdTag = 'me.tld'
await mockCloudilloReact({ useAuth: () => [{ idTag: authIdTag }], useApi: () => ({ api: own }) })
const atoms = await import('../context/atoms.js')
// Not the real module: `context/hooks` imports `read-position` before these mocks would apply
jest.unstable_mockModule('../context/index.js', () => ({
	useApiContext: () => ({ getTokenFor, getClientFor }),
	useCommunitiesList: () => ({ communities: useAtomValue(atoms.communitiesAtom) })
}))
const wsReconnectAtom = atom(0)
let wsHandler: ((msg: { type: string; data: object }) => void) | undefined
jest.unstable_mockModule('../ws-bus.js', () => ({
	wsReconnectAtom,
	useWsBus: (_o: object, h: typeof wsHandler) => {
		wsHandler = h
	}
}))
const setHomeNotificationCounts = jest.fn()
jest.unstable_mockModule('../notifications/state.js', () => ({ setHomeNotificationCounts }))

const { useGlobalUnreadProbe, communityProbeRequestAtom, unreadCountAtom } = await import(
	'../read-position.js'
)
const { communitiesAtom, partnerRequestsVersionAtom } = atoms

const community = (idTag: string, over: Partial<CommunityRef> = {}) =>
	({ idTag, name: idTag, unreadCount: 0, showInHome: false, ...over }) as CommunityRef

async function setup(list = [community('c1.tld'), community('c2.tld')]) {
	const store = createStore()
	store.set(communitiesAtom, list)
	const wrapper = ({ children }: { children: React.ReactNode }) => (
		<Provider store={store}>{children}</Provider>
	)
	const { rerender } = renderHook(() => useGlobalUnreadProbe(), { wrapper })
	await flush()
	return Object.assign(store, { rerender })
}
const flush = () => act(async () => {})
const calls = (idTag: string) => summaries[idTag].mock.calls.length

beforeAll(() => {
	Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
})

afterEach(() => {
	jest.useRealTimers()
	authIdTag = 'me.tld'
})

beforeEach(() => {
	own.profile.summary.mockClear()
	own.notifications.count.mockClear()
	setHomeNotificationCounts.mockClear()
	for (const s of Object.values(summaries)) {
		s.mockReset()
		s.mockImplementation(async () => ({}))
	}
})

it('one summary per community for a focus + visibilitychange burst', async () => {
	await setup()
	expect([calls('c1.tld'), calls('c2.tld')]).toEqual([1, 1])
	// Past the TTL, both triggers land together: the second finds the summary in flight
	const now = Date.now() + 2 * 60_000
	const spy = jest.spyOn(Date, 'now').mockReturnValue(now)
	await act(async () => {
		window.dispatchEvent(new Event('focus'))
		document.dispatchEvent(new Event('visibilitychange'))
	})
	spy.mockRestore()
	expect([calls('c1.tld'), calls('c2.tld')]).toEqual([2, 2])
})

it('a probe request bypasses the TTL', async () => {
	const store = await setup()
	await act(async () => store.set(communityProbeRequestAtom, { idTag: 'c1.tld' }))
	expect([calls('c1.tld'), calls('c2.tld')]).toEqual([2, 1])
})

it('a summary without notifications zeroes the chip count', async () => {
	const store = await setup([community('c1.tld', { unreadCount: 5 })])
	expect(store.get(communitiesAtom)[0].unreadCount).toBe(0)
})

it('passes a community watermark older than a week through', async () => {
	const readAt = new Date(Math.floor((Date.now() - 30 * DAY) / 1000) * 1000).toISOString()
	await setup([community('c1.tld', { readAt } as Partial<CommunityRef>)])
	const q = summaries['c1.tld'].mock.calls[0][0] as { since: { feed: string } }
	expect(new Date(q.since.feed).getTime()).toBe(new Date(readAt).getTime())
})

it('a user bump of the partner-requests version re-probes every community', async () => {
	const store = await setup()
	await act(async () =>
		store.set(partnerRequestsVersionAtom, store.get(partnerRequestsVersionAtom) + 1)
	)
	expect([calls('c1.tld'), calls('c2.tld')]).toEqual([2, 2])
})

it('an older summary resolving after a forced one does not overwrite its counts', async () => {
	const resolvers: ((s: Summary) => void)[] = []
	summaries['c1.tld'].mockImplementation(() => new Promise<Summary>((res) => resolvers.push(res)))
	const store = await setup([community('c1.tld')])
	await act(async () => store.set(communityProbeRequestAtom, { idTag: 'c1.tld' }))
	expect(resolvers).toHaveLength(2)
	const n = (unseen: number) => ({ notifications: { unread: 0, unseen, pending: 0 } })
	await act(async () => resolvers[1](n(2)))
	await act(async () => resolvers[0](n(9)))
	expect(store.get(communitiesAtom)[0].unreadCount).toBe(2)
})

it('a first community summary with requests bumps the partner-requests version', async () => {
	summaries['c1.tld'].mockImplementation(async () => ({
		connRequests: { members: 1, partners: 0 }
	}))
	const store = await setup([community('c1.tld')])
	expect(store.get(partnerRequestsVersionAtom)).toBe(1)
	// Its own bump does not re-probe
	expect(calls('c1.tld')).toBe(1)
})

it('a first community summary without requests does not bump the version', async () => {
	summaries['c1.tld'].mockImplementation(async () => ({
		connRequests: { members: 0, partners: 0 }
	}))
	const store = await setup([community('c1.tld')])
	expect(store.get(partnerRequestsVersionAtom)).toBe(0)
})

it('a failed own summary falls back to the counts GET', async () => {
	own.profile.summary.mockRejectedValueOnce(new Error('down'))
	const counts = { unread: 1, unseen: 2, pending: 3 }
	own.notifications.count.mockResolvedValueOnce(counts)
	await setup([])
	expect(own.notifications.count).toHaveBeenCalledTimes(1)
	expect(setHomeNotificationCounts).toHaveBeenCalledWith(
		expect.anything(),
		counts,
		expect.any(Number)
	)
})

it('own-bus MSG frames within 3 s force one own summary', async () => {
	await setup([])
	expect(own.profile.summary).toHaveBeenCalledTimes(1)
	jest.useFakeTimers()
	wsHandler?.({ type: 'action', data: { type: 'MSG' } })
	wsHandler?.({ type: 'action', data: { type: 'MSG' } })
	await act(async () => jest.advanceTimersByTime(2999))
	expect(own.profile.summary).toHaveBeenCalledTimes(1)
	await act(async () => jest.advanceTimersByTime(1))
	expect(own.profile.summary).toHaveBeenCalledTimes(2)
})

it('POST frames naming communities force one summary per community after 4 s', async () => {
	await setup()
	jest.useFakeTimers()
	const post = (idTag: string) =>
		wsHandler?.({ type: 'action', data: { type: 'POST', audience: { idTag } } })
	post('c1.tld')
	post('c2.tld')
	post('c1.tld')
	await act(async () => jest.advanceTimersByTime(4000))
	expect([calls('c1.tld'), calls('c2.tld')]).toEqual([2, 2])
})

it('a bus reconnect forces an own summary', async () => {
	const store = await setup([])
	expect(own.profile.summary).toHaveBeenCalledTimes(1)
	await act(async () => store.set(wsReconnectAtom, 1))
	expect(own.profile.summary).toHaveBeenCalledTimes(2)
})

it('a community summary resolving after an identity change writes nothing', async () => {
	let resolve: (s: Summary) => void = () => {}
	summaries['c1.tld'].mockImplementation(() => new Promise<Summary>((res) => (resolve = res)))
	const store = await setup([community('c1.tld', { unreadCount: 5 })])
	authIdTag = 'other.tld'
	await act(async () => store.rerender())
	const before = store.get(communitiesAtom)
	await act(async () => resolve({ notifications: { unread: 0, unseen: 1, pending: 0 } }))
	expect(store.get(communitiesAtom)).toBe(before)
	expect(store.get(unreadCountAtom)['c1.tld']).toBeUndefined()
})

// vim: ts=4
