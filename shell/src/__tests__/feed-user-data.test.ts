// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient } from '@cloudillo/core'
import { jest } from '@jest/globals'
import type { ActionView } from '@cloudillo/types'

import { mergeHomeUserData } from '../apps/feed/feed-query.js'

function action(id: string, over: Partial<ActionView> = {}): ActionView {
	return { actionId: id, id, type: 'POST', ...over } as unknown as ActionView
}

function homeApi(getUserData: (ids: string[]) => Promise<unknown>) {
	const fn = jest.fn(getUserData)
	return { api: { actions: { getUserData: fn } } as unknown as ApiClient, fn }
}

describe('mergeHomeUserData', () => {
	it('returns empty items as-is without a request', async () => {
		const { api, fn } = homeApi(async () => ({}))
		const items: ActionView[] = []
		expect(await mergeHomeUserData(api, items)).toBe(items)
		expect(fn).not.toHaveBeenCalled()
	})

	it('asks for subjects too and merges, defaulting absent ids to unstarred', async () => {
		const { api, fn } = homeApi(async () => ({ b1: { starred: true }, s2: { starred: true } }))
		const items = [
			action('b1', { subjectAction: action('s1') } as Partial<ActionView>),
			action('b2', { subjectAction: action('s2') } as Partial<ActionView>)
		]
		const out = await mergeHomeUserData(api, items)
		expect(fn.mock.calls[0][0]).toEqual(['b1', 's1', 'b2', 's2'])
		expect(out[0].userData).toEqual({ starred: true })
		expect(out[0].subjectAction?.userData).toEqual({ starred: false })
		expect(out[1].userData).toEqual({ starred: false })
		expect(out[1].subjectAction?.userData).toEqual({ starred: true })
	})

	it('returns the items unchanged when the request fails', async () => {
		const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
		const { api } = homeApi(async () => {
			throw new Error('offline')
		})
		const items = [action('a1')]
		expect(await mergeHomeUserData(api, items)).toBe(items)
		spy.mockRestore()
	})
})

// vim: ts=4
