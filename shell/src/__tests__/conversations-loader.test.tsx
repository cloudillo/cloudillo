// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useConversationsLoader`: loads once, reuses the cached list on remount, reloads on a bump. */

import { jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import * as React from 'react'

import { mockCloudilloReact, mockI18n } from './helpers/mocks.js'

const api = {
	readerState: {
		listPaginated: jest.fn(async (_q: object) => ({ data: [], meta: {} }))
	},
	profiles: { listAll: jest.fn(async (_q: object) => []) },
	actions: { list: jest.fn(async (_q: object) => []), get: jest.fn(async () => ({})) }
}
await mockCloudilloReact({ useAuth: () => [{ idTag: 'me.tld' }], useApi: () => ({ api }) })
mockI18n()

const { useConversationsLoader, useConversationsReload, conversationsAtom } = await import(
	'../apps/messages/hooks/useConversations.js'
)

const store = createStore()
const wrapper = ({ children }: { children: React.ReactNode }) => (
	<Provider store={store}>{children}</Provider>
)
const mount = () =>
	renderHook(
		() => {
			useConversationsLoader()
			return useConversationsReload()
		},
		{ wrapper }
	)
const flush = () => act(async () => {})

it('loads on first mount, not on a remount, and again after a reload bump', async () => {
	const first = mount()
	await flush()
	expect(api.readerState.listPaginated).toHaveBeenCalledTimes(1)
	expect(store.get(conversationsAtom)).toEqual([])
	first.unmount()

	const second = mount()
	await flush()
	expect(api.readerState.listPaginated).toHaveBeenCalledTimes(1)

	act(() => second.result.current())
	await flush()
	expect(api.readerState.listPaginated).toHaveBeenCalledTimes(2)
})

// vim: ts=4
