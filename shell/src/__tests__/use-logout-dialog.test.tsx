// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Signing out deletes the local data: it must stop when a document became unsynced meanwhile. */

import { jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import * as React from 'react'

import type { DirtyDocSummary } from '../auth/wipe-local-data.js'
import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

await mockRealCore()
await mockCloudilloReact()
mockI18n()

const realCache = await import('../cache/index.js')
jest.unstable_mockModule('../cache/index.js', () => ({
	...realCache,
	getCachedFileByFileId: async () => undefined
}))

const listDirtyDocs = jest.fn<() => Promise<DirtyDocSummary[]>>()
const realWipe = await import('../auth/wipe-local-data.js')
jest.unstable_mockModule('../auth/wipe-local-data.js', () => ({ ...realWipe, listDirtyDocs }))

const { documentTitleAtom } = await import('../title.js')
const { useLogoutDialog } = await import('../auth/useLogoutDialog.js')

const doc = { docId: 'bob.org:f1', name: 'Cached' }
const signOut = jest.fn<(everywhere: boolean) => Promise<void>>()

beforeEach(() => {
	listDirtyDocs.mockReset().mockResolvedValue([])
	signOut.mockReset().mockResolvedValue(undefined)
})

/** The hook with its dialog open, showing what is unsynced now */
async function openDialog() {
	const store = createStore()
	const wrapper = ({ children }: { children: React.ReactNode }) => (
		<Provider store={store}>{children}</Provider>
	)
	const { result } = renderHook(() => useLogoutDialog(signOut), { wrapper })
	await act(() => result.current.request())
	expect(result.current.open).toBe(true)
	return { result, store }
}

it('asks again when a document became unsynced, then signs out', async () => {
	const { result } = await openDialog()
	expect(result.current.dirtyDocs).toEqual([])

	listDirtyDocs.mockResolvedValue([doc])
	await act(() => result.current.confirm(true))
	expect(signOut).not.toHaveBeenCalled()
	expect(result.current).toMatchObject({ open: true, dirtyDocs: [doc], busy: false })

	await act(() => result.current.confirm(true))
	expect(signOut.mock.calls).toEqual([[true]])
	expect(result.current.open).toBe(false)
})

it('asks again when the open document became dirty', async () => {
	const { result, store } = await openDialog()
	store.set(documentTitleAtom, { resId: 'bob.org:f2', title: 'Open', dirty: true })
	await act(() => result.current.confirm(false))
	expect(signOut).not.toHaveBeenCalled()
	expect(result.current.open).toBe(true)
	expect(result.current.dirtyDocs).toMatchObject([{ docId: 'bob.org:f2', name: 'Open' }])
})

it('signs out once for two clicks, and is not busy after a failure', async () => {
	const { result } = await openDialog()
	signOut.mockRejectedValue(new Error('no'))
	const { confirm } = result.current
	await act(async () => {
		const [first] = await Promise.allSettled([confirm(false), confirm(false)])
		expect(first.status).toBe('rejected')
	})
	expect(signOut).toHaveBeenCalledTimes(1)
	expect(result.current.busy).toBe(false)
})

// vim: ts=4
