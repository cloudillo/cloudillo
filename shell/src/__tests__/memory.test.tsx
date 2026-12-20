// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Site-admin memory page: the verdicts, figures the server could not read, and the cache
 * presets with their Custom inputs.
 */

import { jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'

import type { MemoryStatus } from '../../../libs/core/src/index.js'
import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

const MB = 1024 * 1024

const STATUS: MemoryStatus = {
	startedAt: '2023-11-14T22:13:20Z',
	total: 400 * MB,
	peak: 780 * MB,
	capacity: { kind: 'machine', bytes: 4096 * MB, available: 2048 * MB },
	status: 'ok',
	docCache: { bytes: 200 * MB, files: 3 },
	openDocs: { bytes: 60 * MB, count: 7 },
	mainDb: 15 * MB,
	smallCaches: 2 * MB,
	topAccounts: [{ idTag: 'a.example', name: 'Alice', cacheBytes: 100 * MB, openDocs: 2 }]
}

type Update = (name: string, data: { value: unknown }, opts?: { level?: string }) => Promise<void>

const api = {
	admin: { memoryStatus: jest.fn<() => Promise<MemoryStatus>>() },
	settings: { update: jest.fn<Update>() }
}
const toast = { error: jest.fn() }
const refresh = jest.fn(async () => {})
let stored: Record<string, number> = {}
let settingsError: unknown

await mockRealCore()
await mockCloudilloReact({ useApi: () => ({ api }), useToast: () => toast })
mockI18n(true)

jest.unstable_mockModule('../settings/settings.js', () => ({
	useSettings: () => {
		const [settings, setSettings] = React.useState(stored)
		return { settings, setSettings, refresh, denied: false, error: settingsError }
	},
	SettingsDenied: () => <div>denied</div>
}))

const { Memory } = await import('../site-admin/memory.js')

async function show(status: Partial<MemoryStatus> = {}) {
	api.admin.memoryStatus.mockResolvedValue({ ...STATUS, ...status })
	render(<Memory />)
	await screen.findByText('What Cloudillo is using')
}

const radio = (name: RegExp) => screen.getByRole('radio', { name }) as HTMLInputElement

async function choose(name: RegExp) {
	await act(async () => {
		fireEvent.click(radio(name))
	})
}

describe('Memory', () => {
	beforeEach(() => {
		api.admin.memoryStatus.mockReset()
		api.settings.update.mockReset().mockResolvedValue(undefined)
		toast.error.mockClear()
		refresh.mockClear()
		stored = {}
		settingsError = undefined
	})

	describe('verdict', () => {
		it('says memory is fine, with the numbers', async () => {
			await show()
			expect(screen.getByText('Memory is fine')).toBeTruthy()
			expect(
				screen.getByText('Cloudillo is using 400 MB. This computer has 2 GB of 4 GB free.')
			).toBeTruthy()
		})

		it('suggests the Small server preset when low and Cloudillo uses the most', async () => {
			await show({
				status: 'low',
				capacity: { kind: 'container', bytes: 500 * MB, available: 75 * MB }
			})
			expect(screen.getByText('Memory is getting low')).toBeTruthy()
			expect(
				screen.getByText(/This server's limit is 500 MB, with 75 MB free\./)
			).toBeTruthy()
			expect(screen.getByText(/Choose "Small server"/)).toBeTruthy()
		})

		it('blames other programs when low and they use the most', async () => {
			await show({
				status: 'low',
				capacity: { kind: 'machine', bytes: 4096 * MB, available: 600 * MB }
			})
			expect(screen.getByText('Other programs use most of the memory.')).toBeTruthy()
			expect(screen.queryByText(/Choose "Small server"/)).toBeNull()
		})

		it('does not blame "other programs" in a container', async () => {
			await show({
				status: 'low',
				capacity: { kind: 'container', bytes: 2048 * MB, available: 200 * MB }
			})
			expect(screen.queryByText(/Other programs/)).toBeNull()
			expect(screen.getByText(/^Other memory counted towards the limit/)).toBeTruthy()
			expect(
				screen.getByText('Most of the memory in use is not used by Cloudillo.')
			).toBeTruthy()
			expect(screen.queryByText(/Choose "Small server"/)).toBeNull()
		})

		it('does not suggest "Small server" when it would raise the limits', async () => {
			stored = { 'cache.db_file_mb': 4, 'cache.idle_minutes': 5 }
			await show({
				status: 'low',
				capacity: { kind: 'machine', bytes: 500 * MB, available: 75 * MB }
			})
			expect(screen.queryByText(/Choose "Small server"/)).toBeNull()
		})

		it('warns and suggests "Small server" when critical and Cloudillo uses the most', async () => {
			await show({
				status: 'critical',
				capacity: { kind: 'machine', bytes: 500 * MB, available: 20 * MB }
			})
			expect(screen.getByText('Memory is almost full')).toBeTruthy()
			expect(
				screen.getByText('The server may slow down, or the system may stop it.')
			).toBeTruthy()
			expect(screen.getByText(/^Choose "Small server"/)).toBeTruthy()
		})

		it('still shows when the settings could not be loaded', async () => {
			settingsError = new Error('x')
			await show()
			expect(screen.getByText('Memory is fine')).toBeTruthy()
			expect(screen.getByText("Couldn't load these settings")).toBeTruthy()
			expect(screen.queryByRole('radio')).toBeNull()
		})

		it('says so when there is no status', async () => {
			await show({ status: undefined, capacity: undefined })
			expect(
				screen.getByText("This information isn't available on this system.")
			).toBeTruthy()
			expect(screen.queryByText('Memory is fine')).toBeNull()
		})
	})

	describe('breakdown', () => {
		it('shows the remainder as "Everything else"', async () => {
			await show()
			expect(screen.getByText('200 MB')).toBeTruthy()
			expect(screen.getByText('~60 MB')).toBeTruthy()
			expect(screen.getByText('Everything else')).toBeTruthy()
			expect(screen.getByText('~123 MB')).toBeTruthy()
		})

		it('shows the main database as an upper limit', async () => {
			await show()
			const row = screen.getByText('Main database').parentElement
			expect(row?.textContent).toContain('up to 15 MB')
		})

		it('hides "Everything else" without a total', async () => {
			await show({ total: undefined })
			expect(screen.queryByText('Everything else')).toBeNull()
			expect(screen.getByText('~60 MB')).toBeTruthy()
		})

		it('keeps the row of a part it could not read, and hides "Everything else"', async () => {
			await show({ mainDb: undefined })
			const row = screen.getByText('Main database').parentElement
			expect(row?.textContent).toContain('not available')
			expect(screen.queryByText('Everything else')).toBeNull()
		})

		it('hides the accounts when they could not be read', async () => {
			await show({ topAccounts: undefined })
			expect(screen.queryByText('Which accounts use the most?')).toBeNull()
		})
	})

	describe('presets', () => {
		it.each([
			['the defaults', {}, /Balanced/],
			['8 / 10', { 'cache.db_file_mb': 8, 'cache.idle_minutes': 10 }, /Small server/],
			['128 / 240', { 'cache.db_file_mb': 128, 'cache.idle_minutes': 240 }, /Fast/],
			['one number off', { 'cache.db_file_mb': 8, 'cache.idle_minutes': 60 }, /Custom/]
		])('matches %s', async (_name, values, expected) => {
			stored = values as Record<string, number>
			await show()
			expect(radio(expected).checked).toBe(true)
		})

		it('writes both settings', async () => {
			await show()
			await choose(/Small server/)
			expect(api.settings.update.mock.calls).toEqual([
				['cache.db_file_mb', { value: 8 }, { level: 'global' }],
				['cache.idle_minutes', { value: 10 }, { level: 'global' }]
			])
			expect(radio(/Small server/).checked).toBe(true)
		})

		it('reports a failed write and reloads', async () => {
			jest.spyOn(console, 'error').mockImplementationOnce(() => {})
			api.settings.update.mockRejectedValue(new Error('x'))
			await show()
			await choose(/Fast/)
			expect(toast.error).toHaveBeenCalledWith('Failed to save setting. Please try again.')
			expect(refresh).toHaveBeenCalledTimes(1)
		})

		it('shows a second choice at once but writes it after the first', async () => {
			let finish = () => {}
			api.settings.update.mockImplementationOnce(
				() =>
					new Promise<void>((resolve) => {
						finish = resolve
					})
			)
			await show()
			await choose(/Small server/)
			await choose(/Fast/)
			expect(radio(/Fast/).checked).toBe(true)
			expect(api.settings.update).toHaveBeenCalledTimes(1)

			await act(async () => finish())
			expect(api.settings.update.mock.calls.map(([, data]) => data.value)).toEqual([
				8, 10, 128, 240
			])
			expect(radio(/Fast/).checked).toBe(true)
		})

		it('reloads only after the last queued save when an earlier one fails', async () => {
			jest.spyOn(console, 'error').mockImplementationOnce(() => {})
			let fail = (_err: Error) => {}
			api.settings.update.mockImplementationOnce(
				() =>
					new Promise<void>((_resolve, reject) => {
						fail = reject
					})
			)
			let callsAtRefresh = 0
			refresh.mockImplementationOnce(async () => {
				callsAtRefresh = api.settings.update.mock.calls.length
			})
			await show()
			await choose(/Small server/)
			await choose(/Fast/)
			await act(async () => fail(new Error('x')))
			expect(toast.error).toHaveBeenCalledTimes(1)
			expect(refresh).toHaveBeenCalledTimes(1)
			// The failed call, then both of the second save
			expect(callsAtRefresh).toBe(3)
			expect(radio(/Fast/).checked).toBe(true)
		})

		it('shows the inputs for Custom and writes nothing', async () => {
			await show()
			expect(screen.queryByRole('spinbutton')).toBeNull()
			await choose(/Custom/)
			expect(radio(/Custom/).checked).toBe(true)
			expect(screen.getAllByRole('spinbutton')).toHaveLength(2)
			expect(api.settings.update).not.toHaveBeenCalled()
		})

		it('saves a valid custom number once and refuses an invalid one', async () => {
			await show()
			await choose(/Custom/)
			const input = screen.getByLabelText('Memory per open database')

			fireEvent.change(input, { target: { value: '1025' } })
			await act(async () => {
				fireEvent.blur(input)
			})
			expect(screen.getByText('Enter a whole number between 1 and 1024.')).toBeTruthy()
			expect(api.settings.update).not.toHaveBeenCalled()

			fireEvent.change(input, { target: { value: '64' } })
			await act(async () => {
				fireEvent.keyDown(input, { key: 'Enter' })
			})
			await act(async () => {
				fireEvent.blur(input)
			})
			expect(api.settings.update.mock.calls).toEqual([
				['cache.db_file_mb', { value: 64 }, { level: 'global' }]
			])
		})
	})
})

// vim: ts=4
