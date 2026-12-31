// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The notification kind registry: fallback, decision buttons, FSHR links. */

import type { ActionView, Notification } from '@cloudillo/types'
import { jest } from '@jest/globals'
import type { TFunction } from 'i18next'

import { getKind, type KindOps, keepInUnread } from '../notifications/kinds.js'
import { feedPath, filesPath, HOME_BASE, settingsPath } from '../routes.js'
import { formatBytes } from '../utils.js'

const t = ((key: string) => key) as unknown as TFunction

const notif = (kind: string, over: Partial<Notification> = {}): Notification => ({
	id: 'n1',
	seq: 1,
	kind,
	ref: 'a1',
	actor: 'bob.tld',
	data: {},
	createdAt: '2026-01-01T00:00:00Z',
	updatedAt: '2026-01-01T00:00:00Z',
	...over
})
const action = (status: string, over: Partial<ActionView> = {}) =>
	({ actionId: 'a1', type: 'CONN', status, ...over }) as unknown as ActionView

function mockOps() {
	return {
		accept: jest.fn(async (_id: string, _opts?: { parentId?: string }) => true),
		reject: jest.fn(async (_id: string) => true),
		archive: jest.fn(),
		navigate: jest.fn(),
		switchTo: jest.fn(async () => {}),
		pickFolder: jest.fn(async (): Promise<string | undefined> => 'folder1'),
		base: '/@comm.tld' as KindOps['base'],
		t
	}
}

const labels = (kind: string, n: Notification, a: ActionView | null | undefined, ops: KindOps) =>
	(getKind(kind).actions?.(n, a, ops) ?? []).map((x) => x.label)

describe('getKind', () => {
	it('falls back for unknown kinds', () => {
		const k = getKind('nope')
		expect(k.category).toBe('other')
		expect(k.render(notif('nope', { data: { title: 'Hi' } }), t).title).toBe('Hi')
		expect(k.render(notif('nope'), t).title).toBe('nope')
	})

	it('marks exactly the decision kinds', () => {
		const kinds = [
			'action.CONN',
			'action.FSHR',
			'action.INVT',
			'action.PRINVT',
			'action.SUBS',
			'action.held',
			'action.BDG',
			'action.CMNT',
			'action.REACT',
			'action.FLLW',
			'msg.mention',
			'system.task',
			'security.login'
		]
		expect(kinds.filter((k) => getKind(k).decision)).toEqual([
			'action.CONN',
			'action.FSHR',
			'action.INVT',
			'action.PRINVT',
			'action.SUBS',
			'action.held'
		])
	})
})

describe('action.CONN', () => {
	it('offers Accept / Reject while awaiting confirmation', () => {
		expect(
			labels('action.CONN', notif('action.CONN'), action('confirmation'), mockOps())
		).toEqual(['Accept', 'Reject'])
	})
	it('offers Dismiss once active', () => {
		expect(labels('action.CONN', notif('action.CONN'), action('active'), mockOps())).toEqual([
			'Dismiss'
		])
	})
	it('offers Dismiss on a disconnect', () => {
		const n = notif('action.CONN', { data: { subType: 'DEL' } })
		expect(labels('action.CONN', n, action('confirmation'), mockOps())).toEqual(['Dismiss'])
	})
})

describe('decision kinds by action state', () => {
	const cases: [string, ActionView][] = [
		['action.CONN', action('confirmation')],
		['action.held', action('confirmation', { type: 'POST' })],
		['action.FSHR', action('confirmation', { type: 'FSHR' })]
	]
	it.each(cases)('%s: no buttons while loading, Dismiss on failure', (kind, a) => {
		expect(labels(kind, notif(kind), undefined, mockOps())).toEqual([])
		expect(labels(kind, notif(kind), null, mockOps())).toEqual(['Dismiss'])
		expect(labels(kind, notif(kind), a, mockOps())).toEqual(
			kind === 'action.FSHR' ? ['Accept', 'Accept to…', 'Reject'] : ['Accept', 'Reject']
		)
	})
})

describe('action.FSHR', () => {
	const fshr = (status: string) => action(status, { type: 'FSHR', subject: 'f1' })

	it('Accept to… picks a folder and accepts into it', async () => {
		const ops = mockOps()
		const acts = getKind('action.FSHR').actions?.(
			notif('action.FSHR'),
			fshr('confirmation'),
			ops
		)
		expect(acts?.map((a) => a.label)).toEqual(['Accept', 'Accept to…', 'Reject'])
		await acts?.[1].run()
		expect(ops.pickFolder).toHaveBeenCalled()
		expect(ops.accept).toHaveBeenCalledWith('a1', { parentId: 'folder1' })
	})

	it('links an access-key widening to the active context’s Access keys page', () => {
		const base = '/@comm.tld' as KindOps['base']
		expect(
			getKind('security.apikey.widen').href?.(notif('security.apikey.widen'), { base })
		).toBe(settingsPath(base, 'keys'))
	})

	it('gives the storage used, and opens the active context’s Storage panel', () => {
		const base = '/@comm.tld' as KindOps['base']
		const kind = getKind('system.quota')
		const fill = ((key: string, values: Record<string, unknown> = {}) =>
			key.replace(/{{(\w+)}}/g, (_, name) => String(values[name]))) as unknown as TFunction
		const body = (data: Notification['data']) =>
			kind.render(notif('system.quota', { data }), fill).body
		const used = 1.5 * 1024 ** 2
		const quota = 2 * 1024 ** 3
		expect(body({ percent: 95, used, quota })).toBe(
			`${formatBytes(used)} of ${formatBytes(quota)}`
		)
		expect(body({ percent: 95 })).toBeUndefined()
		expect(kind.href?.(notif('system.quota'), { base })).toBe(settingsPath(base, 'files'))
	})

	it('links to the home Shared view, even from a community', () => {
		const shared = filesPath(HOME_BASE, { view: 'shared' })
		const kind = getKind('action.FSHR')
		expect(kind.href?.(notif('action.FSHR'), { base: '/@comm.tld' as KindOps['base'] })).toBe(
			shared
		)
		const ops = mockOps()
		const add = kind
			.actions?.(notif('action.FSHR'), fshr('active'), ops)
			.find((a) => a.label === 'Add to folder')
		add?.run()
		expect(ops.navigate).toHaveBeenCalledWith(shared)
	})

	it('offers no Open file for a path-traversal subject', () => {
		const a = action('active', { type: 'FSHR', subject: '..' })
		expect(labels('action.FSHR', notif('action.FSHR'), a, mockOps())).not.toContain('Open file')
		expect(labels('action.FSHR', notif('action.FSHR'), fshr('active'), mockOps())).toContain(
			'Open file'
		)
	})
})

describe('post links', () => {
	const base = '/@comm.tld' as KindOps['base']

	it('CMNT links to a safe root and rejects a traversal root', () => {
		const kind = getKind('action.CMNT')
		expect(
			kind.href?.(notif('action.CMNT', { data: { root: '..' } }), { base })
		).toBeUndefined()
		expect(kind.href?.(notif('action.CMNT', { data: { root: 'a1~x' } }), { base })).toBeTruthy()
	})

	it('action.held renders the snippet and links the post detail', () => {
		const kind = getKind('action.held')
		const r = kind.render(notif('action.held', { data: { snippet: 'Hello' } }), t)
		expect(r.title).toBe('New post awaiting your approval')
		expect(r.body).toBe('Hello')
		expect(kind.href?.(notif('action.held', { ref: 'a1~x' }), { base })).toBe(
			feedPath(base, 'a1~x')
		)
		expect(kind.href?.(notif('action.held', { ref: '../x' }), { base })).toBeUndefined()
	})

	it('msg.mention links to a safe conv and rejects a traversal conv', () => {
		const kind = getKind('msg.mention')
		expect(
			kind.href?.(notif('msg.mention', { data: { conv: '../x' } }), { base })
		).toBeUndefined()
		expect(
			kind.href?.(notif('msg.mention', { data: { conv: 'bob.tld' } }), { base })
		).toBeTruthy()
	})
})

describe('security.login', () => {
	const render = (data: Record<string, unknown>) =>
		getKind('security.login').render(notif('security.login', { data }), t)

	it('titles by ip and method', () => {
		expect(render({ ip: '1.2.3.4', method: 'passkey' }).title).toBe(
			'New sign-in from {{ip}} · {{method}}'
		)
		expect(render({ ip: '1.2.3.4' }).title).toBe('New sign-in from {{ip}}')
		const bare = render({})
		expect(bare.title).toBe('New sign-in')
		expect(bare.body).toBeUndefined()
	})

	it('is in the sign-ins category', () => {
		expect(getKind('security.login').category).toBe('signins')
	})
})

describe('action.INVT', () => {
	const accept = async (subject: string) => {
		const ops = mockOps()
		const n = notif('action.INVT', { data: { subject } })
		await getKind('action.INVT').actions?.(n, action('confirmation'), ops)[0].run()
		return ops
	}
	it('switches into a community, skips a room channel', async () => {
		expect((await accept('@comm.tld')).switchTo).toHaveBeenCalledWith('comm.tld')
		const ops = await accept('@comm.tld~room')
		expect(ops.switchTo).not.toHaveBeenCalled()
		expect(ops.navigate).not.toHaveBeenCalled()
	})
})

describe('keepInUnread', () => {
	const read = notif('action.held', { readAt: '2026-01-02T00:00:00Z' })
	const states = (st: ActionView | null) => new Map([['a1', st]])

	it('keeps unread rows, waiting or unknown (failed fetch) decision rows, drops decided ones', () => {
		expect(keepInUnread(notif('action.FLLW'), new Map())).toBe(true)
		expect(keepInUnread(read, states(action('confirmation')))).toBe(true)
		expect(keepInUnread(read, states(null))).toBe(true)
		expect(keepInUnread(read, states(action('active')))).toBe(false)
	})

	it('keeps a read decision row with no state yet (paged in, not in the store)', () => {
		expect(keepInUnread(read, new Map())).toBe(true)
	})
})

// vim: ts=4
