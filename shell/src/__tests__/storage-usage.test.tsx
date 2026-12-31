// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Storage usage in Files: the levels, when it is loaded or hidden, the meter, the banner per
 *  level, and that logout forgets its dismissal. Also the size of one file. */

import type { StorageUsage } from '@cloudillo/core'
import { jest } from '@jest/globals'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import * as React from 'react'
import { MemoryRouter } from 'react-router-dom'

import type { File } from '../apps/files/types.js'
import { settingsPath } from '../routes.js'
import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

const { FetchError, UploadError } = await mockRealCore()
await mockCloudilloReact()
mockI18n(true)

const storage = jest.fn<() => Promise<StorageUsage>>()
let hook = { api: { profile: { storage } }, authenticated: true }
jest.unstable_mockModule('../context/index.js', () => ({
	useContextAwareApi: () => hook,
	useCtx: () => ({ base: '~' })
}))
let onFrame: (msg: { type: string; data?: unknown }) => void = () => {}
jest.unstable_mockModule('../ws-bus.js', () => ({
	useWsBus: (_opts: unknown, cb: typeof onFrame) => {
		onFrame = cb
	}
}))

// The logout wipe, down to its localStorage part
jest.unstable_mockModule('../../shared/idb.js', () => ({
	APP_STORAGE_DB: 'a',
	CRDT_DB: 'b',
	DATA_CACHE_DB: 'c',
	LEGACY_CRDT_DB: 'd',
	deleteDatabase: async () => 'deleted'
}))
jest.unstable_mockModule('../apps/messages/composer/drafts.js', () => ({ DRAFT_PREFIX: 'draft.' }))
jest.unstable_mockModule('../cache/index.js', () => ({
	clearCache: async () => {},
	getCachedFileByFileId: async () => undefined,
	resetKeyErrorState: () => {}
}))
jest.unstable_mockModule('../context/guest-document.js', () => ({ clearRefTokens: () => {} }))
jest.unstable_mockModule('../doc-schema/host-schemas-store.js', () => ({
	forgetHostSchemas: () => {}
}))
jest.unstable_mockModule('../message-bus/handlers/crdt.js', () => ({
	getDirtyDocs: async () => new Map()
}))
jest.unstable_mockModule('../message-bus/handlers/storage.js', () => ({
	closeAppStorage: () => {}
}))
jest.unstable_mockModule('../pwa.js', () => ({
	cleanupEncryptionCookie: () => {},
	resetEncryptionState: async () => true
}))

const { storageLevel, useStorageUsage } = await import('../apps/files/hooks/useStorageUsage.js')
const { StorageNotice } = await import('../apps/files/components/StorageNotice.js')
const { StorageBar } = await import('../apps/files/components/StorageBar.js')
const { StorageMeter } = await import('../apps/files/components/StorageMeter.js')
const { FileSize } = await import('../apps/files/components/FileSize.js')
const { getUploadErrorMessage } = await import('../upload-errors.js')
const { wipeLocalData } = await import('../auth/wipe-local-data.js')

const breakdown = { files: 1, documents: 1, versions: 1, trash: 1 }

beforeEach(() => {
	localStorage.clear()
	storage.mockReset()
	hook = { api: { profile: { storage } }, authenticated: true }
})

describe('storageLevel', () => {
	it.each([
		[0, 1000, 'ok'],
		[899, 1000, 'ok'],
		[900, 1000, 'warn'],
		// 99.96% rounds to 100, but is not full
		[9996, 10000, 'warn'],
		[1000, 1000, 'full'],
		[1200, 1000, 'full'],
		[0, 0, 'full']
	])('%d of %d is %s', (used, quota, level) => {
		expect(storageLevel({ used, quota })).toBe(level)
	})
})

describe('useStorageUsage', () => {
	const levelOf = (usage?: StorageUsage) => usage && storageLevel(usage)

	it('loads the usage, and again on a quota notification', async () => {
		storage.mockResolvedValue({ used: 95, quota: 100 })
		const { result } = renderHook(() => useStorageUsage(true))
		await waitFor(() => expect(levelOf(result.current.usage)).toBe('warn'))
		await act(async () => onFrame({ type: 'notification', data: { kind: 'other' } }))
		expect(storage).toHaveBeenCalledTimes(1)
		await act(async () => onFrame({ type: 'notification', data: { kind: 'system.quota' } }))
		expect(storage).toHaveBeenCalledTimes(2)
	})

	it.each([403, 404])('shows nothing on a %d', async (status) => {
		storage.mockRejectedValue(new FetchError('E', 'x', status))
		const { result } = renderHook(() => useStorageUsage(true))
		await act(async () => {})
		expect(storage).toHaveBeenCalled()
		expect(result.current.usage).toBeUndefined()
	})

	it('loads the usage again when the uploads are done, not when they start', async () => {
		storage.mockResolvedValue({ used: 1, quota: 100 })
		const { rerender } = renderHook(({ uploading }) => useStorageUsage(true, uploading), {
			initialProps: { uploading: false }
		})
		await act(async () => {})
		await act(async () => rerender({ uploading: true }))
		expect(storage).toHaveBeenCalledTimes(1)
		await act(async () => rerender({ uploading: false }))
		expect(storage).toHaveBeenCalledTimes(2)
	})

	it("drops the previous tenant's usage at once", async () => {
		storage.mockResolvedValueOnce({ used: 1, quota: 100 })
		const { result, rerender } = renderHook(() => useStorageUsage(true))
		await waitFor(() => expect(result.current.usage).toBeDefined())
		storage.mockReturnValue(new Promise(() => {}))
		hook = { api: { profile: { storage } }, authenticated: true }
		rerender()
		expect(result.current.usage).toBeUndefined()
	})
})

describe('StorageNotice', () => {
	const notice = (used: number, withBreakdown = true) => (
		<MemoryRouter>
			<StorageNotice
				idTag="a.example"
				usage={{ used, quota: 100, ...(withBreakdown && { breakdown }) }}
			/>
		</MemoryRouter>
	)

	it('is dismissible from 90%, until the usage falls below it', () => {
		const { unmount } = render(notice(92))
		expect(screen.getByText('Show storage')).toBeTruthy()
		fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
		expect(screen.queryByRole('alert')).toBeNull()
		unmount()

		const again = render(notice(93))
		expect(screen.queryByRole('alert')).toBeNull()
		again.rerender(notice(50))
		again.rerender(notice(91))
		expect(screen.getByRole('alert')).toBeTruthy()
	})

	it('leaves no dismissal behind after logout', async () => {
		render(notice(92))
		fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
		expect(Object.keys(localStorage).join()).toContain('a.example')
		await wipeLocalData()
		expect(Object.keys(localStorage).join()).not.toContain('a.example')
	})

	it('cannot be dismissed when full, even after an earlier dismissal', () => {
		const { rerender } = render(notice(92))
		fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
		rerender(notice(100))
		expect(screen.getByRole('alert').textContent).toContain('Storage is full.')
		expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull()
	})

	it('sends members without a breakdown to a leader, not to settings', () => {
		render(notice(92, false))
		expect(screen.getByRole('alert').textContent).toContain('Ask a community leader')
		expect(screen.queryByText('Show storage')).toBeNull()
	})
})

describe('StorageMeter', () => {
	it.each([
		[50, 100, undefined, '50'],
		[95, 100, 'Storage is almost full', '95'],
		[100, 100, 'Storage is full', '100'],
		[0, 0, 'Storage is full', '100']
	])('%d of %d: warning %s, bar at %s', (used, quota, warning, value) => {
		render(<StorageMeter usage={{ used, quota }} />)
		expect(screen.queryByText(/^Storage is/)?.textContent).toBe(warning)
		const bar = screen.getByRole('progressbar', { name: 'Storage' })
		expect(bar.getAttribute('aria-valuenow')).toBe(value)
		expect(bar.getAttribute('aria-valuetext')).toBe(`${used} B of ${quota} B`)
	})
})

describe('StorageBar', () => {
	const bar = (usage: StorageUsage) =>
		render(
			<MemoryRouter>
				<StorageBar usage={usage} />
			</MemoryRouter>
		)

	it('is plain text without a breakdown', () => {
		bar({ used: 1, quota: 100 })
		expect(screen.queryByRole('link')).toBeNull()
		expect(screen.getByText('Storage')).toBeTruthy()
	})

	it('links to the Files settings with one', () => {
		bar({ used: 1, quota: 100, breakdown })
		expect(screen.getByRole('link', { name: 'Storage' }).getAttribute('href')).toBe(
			settingsPath('~' as Parameters<typeof settingsPath>[0], 'files')
		)
	})
})

describe('FileSize', () => {
	const NOTE = 'Approximate, updated after editing'
	const size = (file: Partial<File>) => render(<FileSize file={file as File} />).container

	it('explains the size of a live document on hover and to screen readers', () => {
		const container = size({ fileType: 'CRDT', size: 512 })
		expect(container.textContent).toBe(`~512 B ${NOTE}`)
		expect(screen.getByTitle(NOTE)).toBeTruthy()
	})
})

describe('getUploadErrorMessage', () => {
	const t = ((key: string) => key) as unknown as Parameters<typeof getUploadErrorMessage>[0]

	it('tells a full storage from a file that is too large', () => {
		const err = (code?: string) => new UploadError('too_large', 'x', 413, undefined, code)
		expect(getUploadErrorMessage(t, err('E-FILE-QUOTA'))).toBe(
			'Storage is full. Free up some space and try again.'
		)
		expect(getUploadErrorMessage(t, err())).toBe('File is too large for this server.')
	})
})

// vim: ts=4
