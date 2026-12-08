// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The notification store's WS frames, and the local settings' pre-category migration. */

import { jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import * as React from 'react'

import { mockCloudilloReact, mockI18n } from './helpers/mocks.js'

const api = {
	notifications: {
		count: jest.fn(async () => ({ unread: 0, unseen: 0, pending: 0 })),
		update: jest.fn(async (id: string, _p: object) => row(id, 'action.FLLW')),
		readAll: jest.fn(async (_kind?: string) => {})
	},
	actions: { get: jest.fn(async () => ({})) }
}
await mockCloudilloReact({ useApi: () => ({ api }) })
mockI18n()

const { useNotifications } = await import('../notifications/state.js')
const { categorySettings, loadSettings } = await import(
	'../notifications/useLocalNotifySettings.js'
)

const row = (id: string, kind: string, over: Record<string, unknown> = {}) => ({
	id,
	seq: 1,
	kind,
	data: {},
	createdAt: '2026-01-01T00:00:00Z',
	updatedAt: '2026-01-01T00:00:00Z',
	...over
})

describe('applyFrame', () => {
	function setup() {
		const store = createStore()
		const wrapper = ({ children }: { children: React.ReactNode }) => (
			<Provider store={store}>{children}</Provider>
		)
		return renderHook(() => useNotifications(), { wrapper }).result
	}

	it('upserts a row, and drops it once archived', () => {
		const res = setup()
		act(() => res.current.applyFrame({ type: 'notification', data: row('n1', 'action.FLLW') }))
		expect([...res.current.items.keys()]).toEqual(['n1'])
		act(() =>
			res.current.applyFrame({
				type: 'notification',
				data: row('n1', 'action.FLLW', { archivedAt: '2026-01-02T00:00:00Z' })
			})
		)
		expect(res.current.items.size).toBe(0)
	})

	it('read-all marks only the rows matching the kind prefix', () => {
		const res = setup()
		act(() => {
			res.current.applyFrame({ type: 'notification', data: row('a', 'action.FLLW') })
			res.current.applyFrame({ type: 'notification', data: row('b', 'msg.mention') })
		})
		const at = '2026-01-03T00:00:00Z'
		act(() =>
			res.current.applyFrame({
				type: 'notificationsReadAll',
				data: { at, kindPrefix: 'action.' }
			})
		)
		expect(res.current.items.get('a')?.readAt).toBe(at)
		expect(res.current.items.get('b')?.readAt).toBeUndefined()
	})

	it('applies a forced refetch over a still-pending first fetch', async () => {
		const pending: ((v: object) => void)[] = []
		api.actions.get.mockImplementation(() => new Promise((r) => pending.push(r)))
		const res = setup()
		const conn = row('c1', 'action.CONN', { ref: 'a1' })
		act(() => res.current.applyFrame({ type: 'notification', data: conn }))
		// An update of a known row forces a refetch while the first is in flight
		act(() => res.current.applyFrame({ type: 'notification', data: { ...conn, seq: 2 } }))
		expect(pending).toHaveLength(2)
		await act(async () => pending[1]({ status: 'active' }))
		await act(async () => pending[0]({ status: 'confirmation' }))
		expect(res.current.actionStates.get('a1')).toEqual({ status: 'active' })
		api.actions.get.mockReset()
	})

	it('stores null when the action fetch fails', async () => {
		api.actions.get.mockImplementation(async () => {
			throw new Error('gone')
		})
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
		const res = setup()
		await act(async () =>
			res.current.applyFrame({
				type: 'notification',
				data: row('c2', 'action.CONN', { ref: 'a2' })
			})
		)
		expect(res.current.actionStates.get('a2')).toBeNull()
		warn.mockRestore()
		api.actions.get.mockReset()
	})

	it('keeps the last good action when a forced refetch fails', async () => {
		api.actions.get.mockImplementationOnce(async () => ({ status: 'active' }))
		const res = setup()
		const conn = row('c3', 'action.CONN', { ref: 'a3' })
		await act(async () => res.current.applyFrame({ type: 'notification', data: conn }))
		api.actions.get.mockImplementationOnce(async () => {
			throw new Error('offline')
		})
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
		await act(async () =>
			res.current.applyFrame({ type: 'notification', data: { ...conn, seq: 2 } })
		)
		expect(res.current.actionStates.get('a3')).toEqual({ status: 'active' })
		warn.mockRestore()
		api.actions.get.mockReset()
	})
})

describe('markRead / readAll', () => {
	function setup() {
		const store = createStore()
		const wrapper = ({ children }: { children: React.ReactNode }) => (
			<Provider store={store}>{children}</Provider>
		)
		return renderHook(() => useNotifications(), { wrapper }).result
	}

	it('leaves the unread count and the bell alone for an archived row', async () => {
		api.notifications.count.mockImplementationOnce(async () => ({
			unread: 3,
			unseen: 0,
			pending: 0
		}))
		const res = setup()
		await act(async () => res.current.loadCounts())
		await act(async () =>
			res.current.markRead(
				row('x1', 'action.FLLW', { archivedAt: '2026-01-02T00:00:00Z' }) as never
			)
		)
		expect(res.current.counts.unread).toBe(3)
		expect(res.current.items.has('x1')).toBe(false)
	})

	it('reads several kinds with one counts refetch', async () => {
		const res = setup()
		api.notifications.count.mockClear()
		await act(async () => res.current.readAll(['a.x', 'b.y']))
		expect(api.notifications.readAll.mock.calls.map((c) => c[0])).toEqual(['a.x', 'b.y'])
		expect(api.notifications.count).toHaveBeenCalledTimes(1)
	})
})

describe('categorySettings', () => {
	it("files unknown kinds ('other') under system", () => {
		const system = { toast: false, sound: 'chime' }
		expect(categorySettings({ categories: { system } as never }, 'other')).toEqual(system)
	})
})

describe('loadSettings', () => {
	afterEach(() => localStorage.clear())

	it('migrates the flat pre-category shape', () => {
		localStorage.setItem(
			'notify.local',
			JSON.stringify({
				'toast.follow': false,
				'toast.comment': true,
				'sound.connection': 'ding'
			})
		)
		const s = loadSettings()
		expect(s.categories.social.toast).toBe(true)
		expect(s.categories.connections.sound).toBe('ding')
		expect(s.categories.calendar).toEqual({ toast: true, sound: '' })
	})

	it('keeps the category shape as is', () => {
		const files = { toast: false, sound: 'chime' }
		localStorage.setItem('notify.local', JSON.stringify({ toast: true, categories: { files } }))
		expect(loadSettings().categories.files).toEqual(files)
	})
})

// vim: ts=4
