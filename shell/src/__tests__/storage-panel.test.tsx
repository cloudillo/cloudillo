// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The Storage panel in Settings: who sees it, and what emptying the trash asks and reloads. */

import type { StorageUsage } from '@cloudillo/core'
import { jest } from '@jest/globals'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as React from 'react'

import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

const confirm = jest.fn<() => Promise<boolean>>()
const toastError = jest.fn()
await mockRealCore()
await mockCloudilloReact({
	useDialog: () => ({ confirm }),
	useToast: () => ({ error: toastError })
})
mockI18n(true)

const storage = jest.fn<() => Promise<StorageUsage>>()
const empty = jest.fn<() => Promise<void>>()
const hook = { api: { profile: { storage }, trash: { empty } }, authenticated: true }
jest.unstable_mockModule('../context/index.js', () => ({ useContextAwareApi: () => hook }))
jest.unstable_mockModule('../ws-bus.js', () => ({ useWsBus: () => {} }))

const { StoragePanel } = await import('../settings/storage-panel.js')

const breakdown = { files: 1, documents: 1, versions: 1, trash: 1 }

beforeEach(() => {
	storage.mockReset().mockResolvedValue({ used: 4, quota: 100, breakdown })
	empty.mockReset().mockResolvedValue()
	confirm.mockReset()
	toastError.mockReset()
})

async function clickEmpty() {
	render(<StoragePanel />)
	fireEvent.click(await screen.findByRole('button', { name: 'Empty trash' }))
	await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1))
	await act(async () => {})
}

it('shows nothing without a breakdown', async () => {
	storage.mockResolvedValue({ used: 4, quota: 100 })
	const { container } = render(<StoragePanel />)
	await act(async () => {})
	expect(storage).toHaveBeenCalled()
	expect(container.innerHTML).toBe('')
})

it('neither empties nor reloads when cancelled', async () => {
	confirm.mockResolvedValue(false)
	await clickEmpty()
	expect(empty).not.toHaveBeenCalled()
	expect(storage).toHaveBeenCalledTimes(1)
})

it('empties the trash and reloads the usage when confirmed', async () => {
	confirm.mockResolvedValue(true)
	await clickEmpty()
	expect(empty).toHaveBeenCalledTimes(1)
	expect(storage).toHaveBeenCalledTimes(2)
	expect(toastError).not.toHaveBeenCalled()
})

it('reports a failure, and reloads as some files may be gone', async () => {
	const error = jest.spyOn(console, 'error').mockImplementation(() => {})
	confirm.mockResolvedValue(true)
	empty.mockRejectedValue(new Error('x'))
	await clickEmpty()
	expect(toastError).toHaveBeenCalledTimes(1)
	expect(storage).toHaveBeenCalledTimes(2)
	error.mockRestore()
})

// vim: ts=4
