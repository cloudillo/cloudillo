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
		list: jest.fn(async (_q: object) => [row('l1', 'action.FLLW')]),
		count: jest.fn(async () => ({ unread: 0, unseen: 0, pending: 0 })),
		update: jest.fn(async (id: string, _p: object) => row(id, 'action.FLLW')),
		readAll: jest.fn(async (_kind?: string) => {})
	},
	actions: {
		get: jest.fn(async (_id: string) => ({})),
		accept: jest.fn(async (_id: string) => {}),
		reject: jest.fn(async (_id: string) => {})
	}
}
let ownIdTag: string | undefined
await mockCloudilloReact({ useApi: () => ({ api }), useAuth: () => [{ idTag: ownIdTag }] })
mockI18n()

const { resetNotifications, setHomeNotificationCounts, useNotifications } = await import(
	'../notifications/state.js'
)
const { useDecideHeld } = await import('../apps/feed/useDecideHeld.js')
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

	it('reads several kinds without a counts refetch (frames carry counts)', async () => {
		const res = setup()
		api.notifications.count.mockClear()
		await act(async () => res.current.readAll(['a.x', 'b.y']))
		expect(api.notifications.readAll.mock.calls.map((c) => c[0])).toEqual(['a.x', 'b.y'])
		expect(api.notifications.count).not.toHaveBeenCalled()
	})
})

describe('target store', () => {
	it("reads through the target's client and leaves the home store alone", async () => {
		const other = {
			notifications: {
				list: jest.fn(async () => [row('c1', 'action.SUBS')]),
				count: jest.fn(async () => ({ unread: 0, unseen: 0, pending: 2 }))
			},
			actions: { get: jest.fn(async () => ({})) }
		}
		const store = createStore()
		const wrapper = ({ children }: { children: React.ReactNode }) => (
			<Provider store={store}>{children}</Provider>
		)
		const res = renderHook(
			() => ({
				home: useNotifications(),
				comm: useNotifications({ idTag: 'c.tld', api: other as never })
			}),
			{ wrapper }
		).result
		await act(async () => {
			await res.current.comm.load()
			await res.current.comm.loadCounts()
		})
		expect([...res.current.comm.items.keys()]).toEqual(['c1'])
		expect(res.current.comm.counts.pending).toBe(2)
		expect(res.current.home.items.size).toBe(0)
		expect(res.current.home.counts.pending).toBe(0)
	})
})

describe('home counts', () => {
	function setup() {
		const store = createStore()
		const wrapper = ({ children }: { children: React.ReactNode }) => (
			<Provider store={store}>{children}</Provider>
		)
		return { store, res: renderHook(() => useNotifications(), { wrapper }).result }
	}
	const counts = (unseen: number) => ({ unread: 0, unseen, pending: 0 })

	afterEach(() => {
		ownIdTag = undefined
	})

	it('drops a summary that started before a counts-carrying frame', () => {
		const { store, res } = setup()
		resetNotifications(store)
		const before = Date.now() - 1
		act(() =>
			res.current.applyFrame({ type: 'notificationsSeen', data: { counts: counts(1) } })
		)
		act(() => setHomeNotificationCounts(store, counts(7), before))
		expect(res.current.counts.unseen).toBe(1)
		act(() => setHomeNotificationCounts(store, counts(7), Date.now() + 1))
		expect(res.current.counts.unseen).toBe(7)
	})

	it('fetches the counts for a frame without them', async () => {
		const { res } = setup()
		api.notifications.count.mockClear()
		api.notifications.count.mockImplementationOnce(async () => counts(4))
		await act(async () =>
			res.current.applyFrame({ type: 'notification', data: row('f1', 'action.FLLW') })
		)
		expect(api.notifications.count).toHaveBeenCalledTimes(1)
		expect(res.current.counts.unseen).toBe(4)
	})

	it('keeps a row framed in while the home list is loading', async () => {
		ownIdTag = 'me.tld'
		const { store, res } = setup()
		act(() => resetNotifications(store))
		let resolve!: (rows: ReturnType<typeof row>[]) => void
		api.notifications.list.mockImplementationOnce(
			() =>
				new Promise((r) => {
					resolve = r
				})
		)
		let loading!: Promise<void>
		act(() => {
			loading = res.current.load()
		})
		act(() =>
			res.current.applyFrame({
				type: 'notification',
				data: row('f1', 'action.FLLW', { seq: 5, counts: counts(1) })
			})
		)
		await act(async () => {
			resolve([row('l1', 'action.FLLW')])
			await loading
		})
		expect([...res.current.items.keys()].sort()).toEqual(['f1', 'l1'])
	})

	it('an empty response drops the rows the server no longer returns', async () => {
		ownIdTag = 'me.tld'
		const { store, res } = setup()
		act(() => resetNotifications(store))
		await act(async () => res.current.load())
		expect(res.current.items.size).toBe(1)
		api.notifications.list.mockImplementationOnce(async () => [])
		await act(async () => res.current.load())
		expect(res.current.items.size).toBe(0)
	})

	it('a reset while the list is loading drops the response', async () => {
		ownIdTag = 'me.tld'
		const { store, res } = setup()
		act(() => resetNotifications(store))
		let resolve!: (rows: ReturnType<typeof row>[]) => void
		api.notifications.list.mockImplementationOnce(
			() =>
				new Promise((r) => {
					resolve = r
				})
		)
		let loading!: Promise<void>
		act(() => {
			loading = res.current.load()
		})
		act(() => resetNotifications(store))
		await act(async () => {
			resolve([row('l1', 'action.FLLW')])
			await loading
		})
		expect(res.current.items.size).toBe(0)
	})

	it('reset empties the home store and lets loadOnce load again', async () => {
		ownIdTag = 'me.tld'
		const { store, res } = setup()
		act(() => resetNotifications(store))
		api.notifications.list.mockClear()
		await act(async () => res.current.loadOnce())
		await act(async () => res.current.loadOnce())
		expect(api.notifications.list).toHaveBeenCalledTimes(1)
		expect(res.current.items.size).toBe(1)
		const wrapper = ({ children }: { children: React.ReactNode }) => (
			<Provider store={store}>{children}</Provider>
		)
		const comm = renderHook(() => useNotifications({ idTag: 'c.org', api: api as never }), {
			wrapper
		}).result
		await act(async () => comm.current.load())
		expect(comm.current.items.size).toBe(1)
		act(() => resetNotifications(store))
		expect(res.current.items.size).toBe(0)
		expect(comm.current.items.size).toBe(0)
		api.notifications.list.mockClear()
		await act(async () => res.current.loadOnce())
		expect(api.notifications.list).toHaveBeenCalledTimes(1)
	})
})

describe('useDecideHeld', () => {
	type Api = Parameters<typeof useDecideHeld>[0]
	function setup(client: Api, onDecided?: (id: string, accept: boolean) => void) {
		const store = createStore()
		const wrapper = ({ children }: { children: React.ReactNode }) => (
			<Provider store={store}>{children}</Provider>
		)
		return renderHook(() => useDecideHeld(client, undefined, onDecided), { wrapper }).result
	}
	beforeEach(() => {
		api.actions.get.mockReset()
		api.actions.get.mockImplementation(async () => ({}))
		api.actions.accept.mockClear()
		api.actions.reject.mockClear()
	})

	it('accepts, then refreshes the row', async () => {
		const res = setup(api as unknown as Api)
		await act(() => res.current('h1', true))
		expect(api.actions.accept).toHaveBeenCalledWith('h1')
		expect(api.actions.get).toHaveBeenCalledWith('h1')
	})

	it('rethrows a failed decision, and still refreshes', async () => {
		api.actions.reject.mockRejectedValueOnce(new Error('nope'))
		const res = setup(api as unknown as Api)
		await expect(act(() => res.current('h2', false))).rejects.toThrow('nope')
		expect(api.actions.get).toHaveBeenCalledWith('h2')
	})

	it('throws without a client', async () => {
		const res = setup(null)
		await expect(act(() => res.current('h3', true))).rejects.toThrow()
		expect(api.actions.accept).not.toHaveBeenCalled()
		expect(api.actions.get).not.toHaveBeenCalled()
	})

	it('calls onDecided on success only', async () => {
		const onDecided = jest.fn()
		const res = setup(api as unknown as Api, onDecided)
		await act(() => res.current('h4', true))
		expect(onDecided).toHaveBeenCalledWith('h4', true)
		onDecided.mockClear()
		api.actions.reject.mockRejectedValueOnce(new Error('nope'))
		await expect(act(() => res.current('h5', false))).rejects.toThrow('nope')
		expect(onDecided).not.toHaveBeenCalled()
	})

	it('keeps the decided state in the community store when the refetch fails', async () => {
		const store = createStore()
		const wrapper = ({ children }: { children: React.ReactNode }) => (
			<Provider store={store}>{children}</Provider>
		)
		const client = api as unknown as Api & object
		const res = renderHook(
			() => ({
				decide: useDecideHeld(client, 'club.test'),
				n: useNotifications({ idTag: 'club.test', api: client })
			}),
			{ wrapper }
		).result
		api.actions.get.mockImplementation(async () => ({ id: 'h6', status: 'confirmation' }))
		await act(async () =>
			res.current.n.fetchActionStates([
				row('n6', 'action.held', { ref: 'h6' }) as unknown as Parameters<
					typeof res.current.n.fetchActionStates
				>[0][number]
			])
		)
		expect(res.current.n.actionStates.get('h6')?.status).toBe('confirmation')
		const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
		api.actions.get.mockImplementation(async () => {
			throw new Error('down')
		})
		await act(() => res.current.decide('h6', true))
		expect(res.current.n.actionStates.get('h6')?.status).toBe('active')
		warn.mockRestore()
	})

	it('propagates a throwing onDecided, after the decision and its refresh', async () => {
		const res = setup(api as unknown as Api, () => {
			throw new Error('patch')
		})
		await expect(act(() => res.current('h7', true))).rejects.toThrow('patch')
		expect(api.actions.accept).toHaveBeenCalledWith('h7')
		expect(api.actions.get).toHaveBeenCalledWith('h7')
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

	it('lets signins inherit a stored security setting', () => {
		const security = { toast: false, sound: '' }
		localStorage.setItem('notify.local', JSON.stringify({ categories: { security } }))
		expect(loadSettings().categories.signins).toEqual(security)
	})
})

// vim: ts=4
