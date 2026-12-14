// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useCommunityInbox`: moderator gate, home short-circuit, mark-seen then summary request. */

import { jest } from '@jest/globals'
import { act, render, renderHook } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import * as React from 'react'
import { MemoryRouter } from 'react-router-dom'

import type { CommunityRef } from '../context/types.js'
import { mockCloudilloReact, mockI18n } from './helpers/mocks.js'

const calls: string[] = []
const client = {
	notifications: {
		seen: jest.fn(async () => {
			calls.push('seen')
		}),
		list: jest.fn(async (_q: object) => []),
		count: jest.fn(async () => ({ unread: 0, unseen: 0, pending: 0 })),
		listPaginated: jest.fn(async (_q: object) => ({ data: [], meta: {} }))
	}
}
let roles = ['leader']
const getTokenFor = jest.fn(async (_idTag: string) => ({ token: 't', roles }))
const getClientFor = jest.fn((_idTag: string) => client)
let ctx = { idTag: 'c.tld', isHome: false, base: '/@c.tld' }

const context = await import('../context/index.js')
jest.unstable_mockModule('../context/index.js', () => ({
	...context,
	useApiContext: () => ({ getTokenFor, getClientFor }),
	useCtx: () => ctx
}))
await mockCloudilloReact({ useAuth: () => [{ idTag: 'me.tld' }], useApi: () => ({ api: null }) })
mockI18n()

const { Notifications, useCommunityInbox } = await import('../notifications/notifications.js')
const { activeContextAtom, communitiesAtom } = await import('../context/atoms.js')
const { communityProbeRequestAtom } = await import('../read-position.js')

function setup(active = 'c.tld') {
	const store = createStore()
	store.set(activeContextAtom, { type: 'community', idTag: active } as never)
	store.set(communitiesAtom, [{ idTag: 'c.tld', name: 'C', unreadCount: 5 } as CommunityRef])
	const wrapper = ({ children }: { children: React.ReactNode }) => (
		<Provider store={store}>{children}</Provider>
	)
	return { store, ...renderHook(() => useCommunityInbox(), { wrapper }) }
}

const flush = () => act(async () => {})

function renderInbox() {
	const store = createStore()
	store.set(activeContextAtom, { type: 'community', idTag: 'c.tld' } as never)
	store.set(communitiesAtom, [{ idTag: 'c.tld', name: 'C', unreadCount: 5 } as CommunityRef])
	const ui = (
		<Provider store={store}>
			<MemoryRouter>
				<Notifications />
			</MemoryRouter>
		</Provider>
	)
	return { ui, ...render(ui) }
}

beforeEach(() => {
	calls.length = 0
	roles = ['leader']
	ctx = { idTag: 'c.tld', isHome: false, base: '/@c.tld' }
	getTokenFor.mockClear()
	client.notifications.seen.mockClear()
})

it('targets the community a leader opens', async () => {
	const { result } = setup()
	await flush()
	expect(result.current.target?.idTag).toBe('c.tld')
})

it('targets the community a moderator opens', async () => {
	roles = ['moderator']
	const { result } = setup()
	await flush()
	expect(result.current.target?.idTag).toBe('c.tld')
})

it('shows the personal inbox while refused, then re-resolves once the community is active', async () => {
	roles = ['member']
	const { result, store } = setup('other.tld')
	await flush()
	expect(result.current.target).toBeNull()
	roles = ['leader']
	await act(async () =>
		store.set(activeContextAtom, { type: 'community', idTag: 'c.tld' } as never)
	)
	expect(result.current.target?.idTag).toBe('c.tld')
})

it('falls back to the personal inbox for a member', async () => {
	roles = ['member']
	const { result } = setup()
	await flush()
	expect(result.current.target).toBeNull()
})

it('never asks for a token at home', async () => {
	ctx = { idTag: 'me.tld', isHome: true, base: '/~' }
	const { result } = setup()
	await flush()
	expect(result.current.target).toBeNull()
	expect(getTokenFor).not.toHaveBeenCalled()
})

it('refreshChip(true) marks seen, then requests a summary for the community', async () => {
	const { result, store } = setup()
	await flush()
	await act(() => result.current.refreshChip(true))
	expect(calls).toEqual(['seen'])
	expect(store.get(communityProbeRequestAtom)).toEqual({ idTag: 'c.tld' })
})

it('opening the inbox marks it seen once, not again on a re-render', async () => {
	roles = ['moderator']
	const { ui, rerender } = renderInbox()
	await flush()
	expect(client.notifications.seen).toHaveBeenCalledTimes(1)
	rerender(ui)
	await flush()
	expect(client.notifications.seen).toHaveBeenCalledTimes(1)
})

it('leaving and returning marks the inbox seen again', async () => {
	roles = ['moderator']
	const first = renderInbox()
	await flush()
	first.unmount()
	renderInbox()
	await flush()
	expect(client.notifications.seen).toHaveBeenCalledTimes(2)
})

// vim: ts=4
