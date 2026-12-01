// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * `useTaskDoneToast` replay dedup, `useBackgroundTask` confirm/busy/error flow and its
 * double-click guard, and `retryAfterMinutes`.
 */

import { jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'

import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

const toast = jest.fn()
const dialog = {
	confirm: jest.fn(async (..._args: unknown[]) => true),
	tell: jest.fn(async (..._args: unknown[]) => {})
}
type Msg = { type: string; data?: unknown }
const subscribers = new Map<string, (msg: Msg) => void>()

const { FetchError } = await mockRealCore()
await mockCloudilloReact({
	useDialog: () => dialog,
	useToast: () => ({ toast })
})
mockI18n()
jest.unstable_mockModule('../ws-bus.js', () => ({
	useWsBus: (filter: { types: string[] }, cb: (msg: Msg) => void) => {
		subscribers.set(filter.types[0], cb)
	}
}))

const { useTaskDoneToast } = await import('../notifications/useTaskDoneToast.js')
const { useBackgroundTask } = await import('../hooks/useBackgroundTask.js')
const { retryAfterMinutes } = await import('../auth/utils.js')

beforeEach(() => {
	toast.mockClear()
	dialog.confirm.mockReset().mockResolvedValue(true)
	dialog.tell.mockClear()
})

describe('useTaskDoneToast', () => {
	it('toasts once per message object, per type', () => {
		renderHook(() => {
			useTaskDoneToast('aDone', () => ({ title: 'a' }))
			useTaskDoneToast('bDone', () => ({ title: 'b' }))
		})
		const a1 = { type: 'aDone' }
		const b1 = { type: 'bDone' }
		subscribers.get('aDone')!(a1)
		subscribers.get('aDone')!(a1) // replay on remount
		expect(toast).toHaveBeenCalledTimes(1)
		subscribers.get('bDone')!(b1)
		subscribers.get('aDone')!(a1)
		expect(toast).toHaveBeenCalledTimes(2)
		subscribers.get('aDone')!({ type: 'aDone' })
		expect(toast).toHaveBeenCalledTimes(3)
	})
})

describe('useBackgroundTask', () => {
	const opts = { title: 'T', confirm: 'C', started: 'S' }

	it('does not call when the confirm is declined', async () => {
		dialog.confirm.mockResolvedValue(false)
		const call = jest.fn(async () => {})
		const { result } = renderHook(() => useBackgroundTask())
		await act(() => result.current.run({ ...opts, call }))
		expect(call).not.toHaveBeenCalled()
	})

	it('calls, toasts and clears busy', async () => {
		const call = jest.fn(async () => {})
		const { result } = renderHook(() => useBackgroundTask())
		await act(() => result.current.run({ ...opts, call }))
		expect(call).toHaveBeenCalledTimes(1)
		expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: 'info', title: 'S' }))
		expect(result.current.busy).toBe(false)
	})

	it('ignores a second run while the first is pending', async () => {
		let resolve!: () => void
		const call = jest.fn(() => new Promise<void>((r) => (resolve = r)))
		const { result } = renderHook(() => useBackgroundTask())
		let first!: Promise<void>
		await act(async () => {
			first = result.current.run({ ...opts, call })
		})
		expect(result.current.busy).toBe(true)
		await act(() => result.current.run({ ...opts, call }))
		await act(async () => {
			resolve()
			await first
		})
		expect(dialog.confirm).toHaveBeenCalledTimes(1)
		expect(call).toHaveBeenCalledTimes(1)
		expect(result.current.busy).toBe(false)
	})

	it('shows a mapped error under the task title', async () => {
		const { result } = renderHook(() => useBackgroundTask())
		await act(() =>
			result.current.run({
				...opts,
				call: () => Promise.reject(new Error('raw')),
				errorMessage: () => 'friendly'
			})
		)
		expect(dialog.tell).toHaveBeenCalledWith('T', 'friendly')
	})

	it('shows a non-Error rejection as text', async () => {
		const { result } = renderHook(() => useBackgroundTask())
		await act(() => result.current.run({ ...opts, call: () => Promise.reject('boom') }))
		expect(dialog.tell).toHaveBeenCalledWith('Error', 'boom')
	})
})

describe('retryAfterMinutes', () => {
	const limited = (retryAfter: number) =>
		new FetchError('E', 'limited', 429, 'E-RATE-LIMITED', { retryAfter })

	it('rounds up to whole minutes, at least 1', () => {
		expect(retryAfterMinutes(limited(61))).toBe(2)
		expect(retryAfterMinutes(limited(0))).toBe(1)
	})

	it('is undefined for other errors', () => {
		expect(retryAfterMinutes(new FetchError('E', 'conflict', 409, 'E-CORE-CONFLICT'))).toBe(
			undefined
		)
	})
})

// vim: ts=4
