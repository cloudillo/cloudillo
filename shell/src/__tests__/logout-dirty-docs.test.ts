// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The logout warning also names the open document, whose edits may be in memory only. */

import { jest } from '@jest/globals'

import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

await mockRealCore()
await mockCloudilloReact()
mockI18n()

const realCache = await import('../cache/index.js')
jest.unstable_mockModule('../cache/index.js', () => ({
	...realCache,
	getCachedFileByFileId: async () => undefined
}))

const { hasNewDirtyDocs, withOpenDoc } = await import('../auth/wipe-local-data.js')

const cached = { docId: 'bob.org:f1', name: 'Cached' }

it('adds the open document when it is dirty', async () => {
	const open = { resId: 'bob.org:f2', title: 'Open', dirty: true }
	expect(await withOpenDoc([cached], open)).toEqual([
		cached,
		{ docId: 'bob.org:f2', name: 'Open' }
	])
})

it('does not add a clean one, or one that is listed already', async () => {
	expect(await withOpenDoc([cached], {})).toEqual([cached])
	expect(await withOpenDoc([cached], { resId: 'bob.org:f2', title: 'Open' })).toEqual([cached])
	const same = { resId: cached.docId, title: 'Open', dirty: true }
	expect(await withOpenDoc([cached], same)).toEqual([cached])
})

it('asks again only for a document that was not shown', () => {
	const other = { docId: 'bob.org:f2', name: 'Other' }
	expect(hasNewDirtyDocs([], [])).toBe(false)
	expect(hasNewDirtyDocs([cached, other], [cached])).toBe(false)
	expect(hasNewDirtyDocs([cached], [{ ...cached, name: 'Renamed' }])).toBe(false)
	expect(hasNewDirtyDocs([], [cached])).toBe(true)
	expect(hasNewDirtyDocs([cached], [other])).toBe(true)
})

// vim: ts=4
