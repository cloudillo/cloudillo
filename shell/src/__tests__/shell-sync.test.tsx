// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The shell's sync state: when the unsynced documents are read, and what the indicator says. */

import { jest } from '@jest/globals'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import * as React from 'react'
import { MemoryRouter } from 'react-router-dom'

import type { DirtyDocSummary } from '../auth/wipe-local-data.js'
import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

let auth: { idTag: string } | null = null
await mockRealCore()
const confirm = jest.fn<() => Promise<boolean>>()
const toastError = jest.fn()
await mockCloudilloReact({
	useAuth: () => [auth],
	useDialog: () => ({ confirm }),
	useToast: () => ({ error: toastError })
})
mockI18n(true)

const listDirtyDocs = jest.fn<() => Promise<DirtyDocSummary[]>>()
jest.unstable_mockModule('../auth/wipe-local-data.js', () => ({ listDirtyDocs }))

const discardUnsynced = jest.fn<(docId: string) => Promise<'done' | 'open'>>()
const listeners = new Set<() => void>()
jest.unstable_mockModule('../message-bus/handlers/crdt.js', () => ({
	discardUnsynced,
	onDirtyDocsChange: (cb: () => void) => {
		listeners.add(cb)
		return () => listeners.delete(cb)
	}
}))
let connected = true
jest.unstable_mockModule('../ws-bus.js', () => ({ useWsBusState: () => [{ connected }] }))
jest.unstable_mockModule('../context/index.js', () => ({ useCtx: () => ({ base: '/~' }) }))
jest.unstable_mockModule('../app-name.js', () => ({ resolveAppId: () => 'quillo' }))
jest.unstable_mockModule('../utils.js', () => ({ useAppConfig: () => [undefined] }))

const { useShellSyncState } = await import('../sync/state.js')
const { ShellSyncIndicator } = await import('../sync/ShellSyncIndicator.js')

const doc = (id: string): DirtyDocSummary => ({
	docId: `bob.org:${id}`,
	name: `Doc ${id}`,
	contentType: 'cloudillo/quillo'
})

const change = () =>
	act(async () => {
		for (const cb of [...listeners]) cb()
	})

beforeEach(() => {
	auth = { idTag: 'bob.org' }
	connected = true
	listeners.clear()
	listDirtyDocs.mockReset().mockResolvedValue([])
	confirm.mockReset()
	toastError.mockReset()
	discardUnsynced.mockReset()
	window.matchMedia = ((query: string) => ({
		matches: false,
		media: query,
		addEventListener() {},
		removeEventListener() {}
	})) as unknown as typeof window.matchMedia
})

describe('useShellSyncState', () => {
	it('reads the list, and again on a change and when the page becomes visible', async () => {
		listDirtyDocs.mockResolvedValueOnce([doc('a')])
		const { result, unmount } = renderHook(() => useShellSyncState())
		await waitFor(() => expect(result.current.dirtyDocs).toEqual([doc('a')]))

		listDirtyDocs.mockResolvedValueOnce([doc('a'), doc('b')])
		await change()
		expect(result.current.dirtyDocs).toHaveLength(2)

		// jsdom pages are always visible
		await act(async () => void document.dispatchEvent(new Event('visibilitychange')))
		expect(result.current.dirtyDocs).toEqual([])
		expect(listDirtyDocs).toHaveBeenCalledTimes(3)

		unmount()
		expect(listeners.size).toBe(0)
		document.dispatchEvent(new Event('visibilitychange'))
		expect(listDirtyDocs).toHaveBeenCalledTimes(3)
	})
})

describe('ShellSyncIndicator', () => {
	const mount = () =>
		act(async () =>
			render(
				<MemoryRouter>
					<ShellSyncIndicator />
				</MemoryRouter>
			)
		)

	it('shows nothing to a guest', async () => {
		auth = null
		const { container } = await mount()
		expect(container.innerHTML).toBe('')
		expect(listDirtyDocs).not.toHaveBeenCalled()
	})

	it('shows only the icon when all is synced', async () => {
		await mount()
		expect(screen.getByRole('button', { name: 'All changes saved' })).toBeTruthy()
		expect(screen.getByRole('status').textContent).toBe('')
	})

	it('counts and links the unsynced documents', async () => {
		listDirtyDocs.mockResolvedValue([doc('a'), doc('b')])
		await mount()
		expect(screen.getByRole('status').textContent).toBe('2 unsynced documents')
		fireEvent.click(screen.getByRole('button', { name: '2 unsynced documents' }))
		const link = (await screen.findByText('Doc a')).closest('a')
		expect(link?.getAttribute('href')).toBe('/~/app/quillo/bob.org:a')
		expect(screen.getByText('Doc b')).toBeTruthy()
	})

	it('links a document of an unknown type by the app that edited it', async () => {
		listDirtyDocs.mockResolvedValue([
			{ docId: 'bob.org:a', name: 'a', appId: 'ideallo' },
			{ docId: 'bob.org:b', name: 'b' }
		])
		await mount()
		fireEvent.click(screen.getByRole('button', { name: '2 unsynced documents' }))
		const link = (await screen.findByText('a')).closest('a')
		expect(link?.getAttribute('href')).toBe('/~/app/ideallo/bob.org:a')
		expect(screen.getByText('b').closest('a')).toBeNull()
	})

	describe('without a connection', () => {
		let onLine: jest.SpiedGetter<boolean>
		beforeEach(() => {
			// The list is read in a microtask
			jest.useFakeTimers({ doNotFake: ['queueMicrotask'] })
			onLine = jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
			connected = false
		})
		afterEach(() => {
			jest.useRealTimers()
			onLine.mockRestore()
		})
		const status = () => screen.getByRole('status').textContent
		const advance = (ms: number) => act(async () => void jest.advanceTimersByTime(ms))

		it('says "Offline" at once when the browser is offline', async () => {
			onLine.mockReturnValue(false)
			await mount()
			expect(status()).toBe('Offline')
		})

		it('still lists the unsynced documents', async () => {
			listDirtyDocs.mockResolvedValue([doc('a')])
			await mount()
			await advance(3000)
			expect(status()).toBe('Reconnecting… · unsynced changes')
			fireEvent.click(
				screen.getByRole('button', { name: 'Reconnecting… · unsynced changes' })
			)
			await advance(200)
			expect(screen.getByText('Doc a')).toBeTruthy()
		})
	})

	it('discards the changes of a document only after asking', async () => {
		listDirtyDocs.mockResolvedValue([doc('a')])
		await mount()
		fireEvent.click(screen.getByRole('button', { name: '1 unsynced documents' }))
		const discard = await screen.findByLabelText('Discard changes in “Doc a”')

		confirm.mockResolvedValueOnce(false)
		fireEvent.click(discard)
		await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
		await act(async () => {})
		expect(discardUnsynced).not.toHaveBeenCalled()

		confirm.mockResolvedValue(true)
		discardUnsynced.mockResolvedValueOnce('done')
		fireEvent.click(discard)
		await waitFor(() => expect(discardUnsynced).toHaveBeenCalledWith('bob.org:a'))
		await act(async () => {})
		expect(toastError).not.toHaveBeenCalled()

		discardUnsynced.mockResolvedValueOnce('open')
		fireEvent.click(discard)
		await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1))

		const error = jest.spyOn(console, 'error').mockImplementation(() => {})
		discardUnsynced.mockRejectedValueOnce(new Error('x'))
		fireEvent.click(discard)
		await waitFor(() => expect(toastError).toHaveBeenCalledTimes(2))
		error.mockRestore()
	})
})

// vim: ts=4
