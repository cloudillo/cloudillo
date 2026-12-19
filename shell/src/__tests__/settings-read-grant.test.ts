// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { jest } from '@jest/globals'

import { applySchemaChoices } from '../doc-schema/choice.js'
import {
	appSettingsPrefix,
	initSettingsHandlers,
	readGrant,
	scopeKey
} from '../message-bus/handlers/settings.js'
import type { ShellMessageBus } from '../message-bus/shell-bus.js'

describe('readGrant', () => {
	it('grants a public key the bundled manifest asks for', () => {
		expect(readGrant('mapillo', 'map.tile_sources')).toBe('map.tile_sources')
	})

	it('refuses a key that is not public', () => {
		expect(readGrant('mapillo', 'federation.peers')).toBeUndefined()
	})

	it('refuses an app that is not bundled', () => {
		expect(readGrant('evil', 'map.tile_sources')).toBeUndefined()
	})
})

describe('the settings scope of an app', () => {
	const SHORT = 'quillo@foo.co'
	const LONG = 'quillo@foo.co.uk'

	it("never covers another host's version, nor the plain app a host's", () => {
		const [plain, short, long] = ['quillo', SHORT, LONG].map(appSettingsPrefix)
		expect(long.startsWith(short)).toBe(false)
		expect(short.startsWith(long)).toBe(false)
		expect(scopeKey(SHORT, 'zoom')?.startsWith(plain)).toBe(false)
	})

	it('refuses a full key of another host', () => {
		const key = scopeKey(LONG, 'zoom') ?? ''
		expect(scopeKey(LONG, key)).toBe(key)
		expect(scopeKey(SHORT, key)).toBeUndefined()
		expect(scopeKey(SHORT, `app.${LONG}.zoom`)).toBeUndefined()
	})

	it('keeps the keys of a plain app', () => {
		expect(scopeKey('quillo', 'ui.zoom')).toBe('app.quillo.ui.zoom')
		expect(scopeKey('quillo', 'app.quillo.ui.zoom')).toBe('app.quillo.ui.zoom')
	})

	it.each(['x/../ui.app_trust.evil.com:quillo', 'a..b', 'a,b', 'a%2Fb', ''])(
		'refuses the malformed key "%s"',
		(key) => {
			const app = 'quillo@evil.com'
			expect(scopeKey(app, key)).toBeUndefined()
			expect(scopeKey(app, appSettingsPrefix(app) + key)).toBeUndefined()
		}
	)

	/** Sends a request as `appName` */
	async function request(type: string, payload: unknown, appName = 'quillo') {
		type Handler = (msg: unknown, source: unknown) => Promise<void>
		const handlers = new Map<string, Handler>()
		const list = jest.fn(async (_opts: unknown) => [])
		const update = jest.fn(async (..._args: unknown[]) => {})
		const sendResponse = jest.fn()
		initSettingsHandlers({
			on: (type: string, fn: Handler) => handlers.set(type, fn),
			getAppTracker: () => ({ validateSource: () => ({ appName }) }),
			getApi: () => ({ settings: { list, update } }),
			sendResponse
		} as unknown as ShellMessageBus)
		await handlers.get(type)?.({ id: 1, payload }, {})
		return { list, update, sendResponse }
	}
	const listSettings = (prefix?: string) => request('settings:list.req', { prefix })

	it.each([
		['quillo', false, true],
		['quillo@host.example', false, false],
		['quillo@host.example', true, true]
	])('is written by %s (trusted from the host: %s): %s', async (appName, trusted, ok) => {
		applySchemaChoices([{ key: 'ui.app_trust.host.example:quillo', value: trusted }])
		const { update, sendResponse } = await request(
			'settings:set.req',
			{ key: 'zoom', value: 2 },
			appName
		)
		applySchemaChoices([])
		expect(update).toHaveBeenCalledTimes(ok ? 1 : 0)
		const res = sendResponse.mock.calls[0].slice(1)
		expect(res).toEqual(
			ok
				? ['settings:set.res', 1, true]
				: ['settings:set.res', 1, false, undefined, 'Not allowed']
		)
	})

	it.each([
		[undefined, 'app.quillo'],
		['', 'app.quillo'],
		['ui', 'app.quillo.ui']
	])('is what a list is limited to (%s)', async (prefix, sent) => {
		const { list } = await listSettings(prefix)
		expect(list).toHaveBeenCalledWith({ prefix: sent })
	})

	it('refuses a list prefix that would reach other settings', async () => {
		const { list, sendResponse } = await listSettings('x,ui,app,idp')
		expect(list).not.toHaveBeenCalled()
		expect(sendResponse.mock.calls[0].slice(1)).toEqual([
			'settings:list.res',
			1,
			false,
			undefined,
			'Access denied: key outside app scope'
		])
	})
})

// vim: ts=4
