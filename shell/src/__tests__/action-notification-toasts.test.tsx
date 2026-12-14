// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useActionNotifications`: which WS notification rows toast, and how. */

import { jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'
import { atom } from 'jotai'
import * as React from 'react'
import { MemoryRouter } from 'react-router-dom'

import { mockCloudilloReact, mockI18n } from './helpers/mocks.js'

type Handler = (msg: { cmd?: string; type: string; data: unknown }) => unknown
const handlers: Record<string, Handler> = {}
jest.unstable_mockModule('../ws-bus.js', () => ({
	wsReconnectAtom: atom(0),
	useWsBus: (opts: { types: string[] }, cb: Handler) => {
		handlers[opts.types[0]] = cb
	}
}))

const toast = jest.fn()
const api = {
	actions: { get: jest.fn(async (_id: string) => ({ status: 'confirmation' })) },
	notifications: { count: jest.fn(async () => ({ unread: 0, unseen: 0, pending: 0 })) }
}
await mockCloudilloReact({
	useAuth: () => [{ idTag: 'me.tld' }],
	useApi: () => ({ api }),
	useToast: () => ({ toast })
})
mockI18n()

const { useActionNotifications } = await import('../notifications/useActionNotifications.js')
const { useNotifications } = await import('../notifications/state.js')

for (const m of ['play', 'pause', 'load'] as const) {
	HTMLMediaElement.prototype[m] = jest.fn(async () => {}) as never
}

const row = (id: string, kind: string, over: Record<string, unknown> = {}) => ({
	id,
	seq: 1,
	kind,
	data: {},
	createdAt: '2026-01-01T00:00:00Z',
	updatedAt: '2026-01-01T00:00:00Z',
	...over
})

/** `social` toasts are off by default; turn them on unless a test overrides it. */
function setSocialToast(on: boolean) {
	localStorage.setItem(
		'notify.local',
		JSON.stringify({ categories: { social: { toast: on, sound: '' } } })
	)
}

function setup(path = '/~/feed') {
	const wrapper = ({ children }: { children: React.ReactNode }) => (
		<MemoryRouter initialEntries={[path]}>{children}</MemoryRouter>
	)
	renderHook(() => useActionNotifications(), { wrapper })
	return (data: object) =>
		act(async () => {
			await handlers.notification({ type: 'notification', data })
		})
}

beforeEach(() => {
	toast.mockClear()
	api.actions.get.mockClear()
	setSocialToast(true)
})

it('toasts an insert once', async () => {
	const send = setup()
	await send(row('n1', 'action.FLLW'))
	await send(row('n1', 'action.FLLW'))
	expect(toast).toHaveBeenCalledTimes(1)
})

it.each([
	['an update', { updatedAt: '2026-01-02T00:00:00Z' }],
	['a read row', { readAt: '2026-01-02T00:00:00Z' }],
	['an archived row', { archivedAt: '2026-01-02T00:00:00Z' }],
	['a revoked row', { data: { revoked: true } }]
])('does not toast %s', async (_name, over) => {
	const send = setup()
	await send(row('n2', 'action.FLLW', over))
	expect(toast).not.toHaveBeenCalled()
})

it('does not toast msg.* or toast: false kinds', async () => {
	const send = setup()
	await send(row('n3', 'msg.mention'))
	await send(row('n4', 'system.task'))
	expect(toast).not.toHaveBeenCalled()
})

it('stays silent during onboarding', async () => {
	const send = setup('/onboarding/x')
	await send(row('n5', 'action.FLLW'))
	expect(toast).not.toHaveBeenCalled()
})

it('honours a disabled category toast', async () => {
	setSocialToast(false)
	const send = setup()
	await send(row('n6', 'action.FLLW'))
	expect(toast).not.toHaveBeenCalled()
})

it('fetches the action of a decision kind and toasts longer', async () => {
	const send = setup()
	await send(row('n7', 'action.CONN', { ref: 'a1' }))
	expect(api.actions.get).toHaveBeenCalledWith('a1')
	expect(toast).toHaveBeenCalledWith(expect.objectContaining({ duration: 7000 }))
})

it.each([
	[true, 1],
	[false, 0]
])('follows the backend insert flag (inserted: %s) over the timestamps', async (inserted, n) => {
	const send = setup()
	await send({ ...row(`ins-${inserted}`, 'action.FLLW'), updatedAt: '2026-01-02', inserted })
	expect(toast).toHaveBeenCalledTimes(n)
})

it('reuses the bell store fetch of a decision action', async () => {
	const wrapper = ({ children }: { children: React.ReactNode }) => (
		<MemoryRouter initialEntries={['/~/feed']}>{children}</MemoryRouter>
	)
	const { result } = renderHook(
		() => {
			useActionNotifications()
			return useNotifications()
		},
		{ wrapper }
	)
	const data = row('n8', 'action.CONN', { ref: 'a8' })
	await act(async () => {
		// Layout order: the bell store applies the frame before the toast listener runs
		result.current.applyFrame({ type: 'notification', data })
		await handlers.notification({ type: 'notification', data })
	})
	expect(api.actions.get).toHaveBeenCalledTimes(1)
	expect(toast).toHaveBeenCalledTimes(1)
})

// vim: ts=4
