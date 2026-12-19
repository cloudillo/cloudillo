// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ActionView } from '@cloudillo/types'

import { deleteDraft } from '../apps/feed/draft-actions.js'

function fakeApi(status: ActionView['status'], cancelError?: Error) {
	const calls: string[] = []
	const view = { status } as ActionView
	return {
		calls,
		actions: {
			get: async () => view,
			cancel: async (id: string) => {
				calls.push(`cancel ${id}`)
				if (cancelError) throw cancelError
				return view
			},
			delete: async (id: string) => {
				calls.push(`delete ${id}`)
				return null
			}
		}
	}
}

test('a scheduled post is cancelled, then deleted', async () => {
	const api = fakeApi('scheduled')
	await deleteDraft(api, '@1')
	expect(api.calls).toEqual(['cancel @1', 'delete @1'])
})

test('a plain draft is only deleted', async () => {
	const api = fakeApi('draft')
	await deleteDraft(api, '@1')
	expect(api.calls).toEqual(['delete @1'])
})

test('a failed cancel deletes nothing', async () => {
	const api = fakeApi('scheduled', new Error('gone'))
	await expect(deleteDraft(api, '@1')).rejects.toThrow('gone')
	expect(api.calls).toEqual(['cancel @1'])
})

test('a post that was published meanwhile is an error, not a silent no-op', async () => {
	const api = fakeApi('active')
	await expect(deleteDraft(api, '@1')).rejects.toThrow('Not a draft')
	expect(api.calls).toEqual([])
})

// vim: ts=4
