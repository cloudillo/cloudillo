// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient } from '@cloudillo/core'
import { afterEach, beforeEach, describe, expect, jest, test } from '@jest/globals'
import { getDefaultStore } from 'jotai'

import { appTrust } from '../app-trust.js'
import { bundledManifests } from '../bundled-manifests.js'
import {
	applySchemaChoices,
	clearSchemaChoices,
	getSchemaChoice,
	isHostAppTrusted,
	retrySchemaChoices,
	saveHostAppTrust,
	saveSchemaChoice,
	schemaChoicesAtom
} from '../doc-schema/choice.js'
import { HOST_SCHEMAS_PREFIX } from '../doc-schema/host-schemas-store.js'
import {
	canUpgrade,
	fetchHostDiff,
	fetchHostDocSchemas,
	homeDocSchema,
	hostBundleAppName,
	hostSchemaDiff,
	isOutdated,
	usableChoice
} from '../doc-schema/index.js'

const QUILLO = 'cloudillo/quillo'

describe('isOutdated', () => {
	const schemas = { [QUILLO]: { docSchema: 2 } }

	test('is true only below the schema the node writes', () => {
		expect(isOutdated({ contentType: QUILLO, docSchema: 1 }, schemas)).toBe(true)
		expect(isOutdated({ contentType: QUILLO, docSchema: 0 }, schemas)).toBe(true)
		expect(isOutdated({ contentType: QUILLO, docSchema: 2 }, schemas)).toBe(false)
		expect(isOutdated({ contentType: QUILLO, docSchema: 3 }, schemas)).toBe(false)
	})

	test('claims nothing when either side is unknown', () => {
		expect(isOutdated({ contentType: QUILLO, docSchema: null }, schemas)).toBe(false)
		expect(isOutdated({ contentType: QUILLO }, schemas)).toBe(false)
		expect(isOutdated({ contentType: 'image/png', docSchema: 1 }, schemas)).toBe(false)
		expect(isOutdated({ contentType: QUILLO, docSchema: 1 }, undefined)).toBe(false)
		// Kept by an upgrade: an original or a discarded copy
		expect(isOutdated({ contentType: QUILLO, docSchema: 1, keptFor: 'c0' }, schemas)).toBe(
			false
		)
	})
})

test('canUpgrade asks more than write access only for a conversion by swap', () => {
	const scope = { host: 'team.example', authIdTag: 'me.example', roles: ['contributor'] }
	const old = (app: string, docSchema: number) => ({
		contentType: `cloudillo/${app}`,
		docSchema,
		owner: { idTag: 'bob.example' },
		accessLevel: 'write' as const
	})
	expect(canUpgrade(old('calcillo', 1), scope)).toBe(false)
	expect(canUpgrade(old('calcillo', 1), { ...scope, roles: ['leader'] })).toBe(true)
	// Already converted: a later migration would be in place
	expect(canUpgrade(old('calcillo', 2), scope)).toBe(true)
	expect(canUpgrade(old('quillo', 0), scope)).toBe(true)
	expect(canUpgrade({ ...old('quillo', 0), accessLevel: 'read' }, scope)).toBe(false)
	// No bundle here declares a schema for it
	expect(canUpgrade(old('nosuchapp', 0), scope)).toBe(false)
})

describe('hostSchemaDiff', () => {
	const home = homeDocSchema('quillo', QUILLO) ?? Number.NaN

	test('tells the direction, and nothing when equal or unknown', () => {
		const host = (docSchema: number) => ({ [QUILLO]: { docSchema } })
		expect(home).toBeGreaterThan(0)
		expect(hostSchemaDiff('quillo', host(home + 1))).toBe('newer')
		expect(hostSchemaDiff('quillo', host(home - 1))).toBe('older')
		expect(hostSchemaDiff('quillo', host(home))).toBeUndefined()
		expect(hostSchemaDiff('quillo', undefined)).toBeUndefined()
		expect(hostSchemaDiff('nosuchapp', host(home + 1))).toBeUndefined()
	})

	test('tells a host that answered without our content type from a matching one', () => {
		expect(hostSchemaDiff('quillo', {})).toBe('unreported')
		expect(hostSchemaDiff('quillo', { 'cloudillo/x': { docSchema: 1 } })).toBe('unreported')
		expect(hostSchemaDiff('nosuchapp', {})).toBeUndefined()
	})
})

test('a host bundle is never named like one of our own apps', () => {
	expect(hostBundleAppName('quillo', 'bob.org')).toBe('quillo@bob.org')
	for (const { id } of bundledManifests) {
		const name = hostBundleAppName(id, 'bob.org')
		expect(bundledManifests.some((m) => m.id === name)).toBe(false)
	}
})

describe('fetchHostDiff', () => {
	const HOME = 'home.example'
	const ours = homeDocSchema('quillo', QUILLO) ?? Number.NaN
	const schemas = (offset: number) => ({ [QUILLO]: { docSchema: ours + offset } })
	const json = (data: unknown, status = 200) =>
		new Response(JSON.stringify(data), { status }) as Response
	const ok = (offset: number) => json({ data: schemas(offset) })
	const me = () =>
		json({ data: { idTag: 'bob.org', name: 'Bob', type: 'person', keys: [], r: 1 } })

	const realFetch = globalThis.fetch
	const realStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
	let stored: Map<string, string>
	let calls: string[]
	let nr = 0
	let host: string

	/** Answers the host's requests: `null` = never, an Error = rejects. Our own node answers with
	 *  `home`, by default our schemas, and is not in `calls`. */
	function stub(
		answer: (path: string, n: number) => Response | Error | null,
		home: () => Response | Promise<Response> = () => ok(0),
		homeIdTag = HOME
	) {
		globalThis.fetch = (async (url: string | URL) => {
			const { hostname, pathname: path } = new URL(String(url))
			if (hostname === `cl-o.${homeIdTag}`) return home()
			calls.push(path)
			const res = answer(path, calls.filter((c) => c === path).length)
			if (!res) return new Promise(() => {})
			if (res instanceof Error) throw res
			return res
		}) as typeof fetch
	}
	const remember = (value: unknown) =>
		stored.set(
			HOST_SCHEMAS_PREFIX + host,
			typeof value === 'string' ? value : JSON.stringify(value)
		)
	const remembered = () => stored.get(HOST_SCHEMAS_PREFIX + host)
	const offline = () => new TypeError('Failed to fetch')
	const isMe = (path: string) => path === '/api/me'

	beforeEach(() => {
		host = `probe${++nr}.example`
		calls = []
		stored = new Map()
		Object.defineProperty(globalThis, 'localStorage', {
			configurable: true,
			value: {
				getItem: (k: string) => stored.get(k) ?? null,
				setItem: (k: string, v: string) => void stored.set(k, v)
			}
		})
		jest.spyOn(console, 'warn').mockImplementation(() => {})
		jest.spyOn(console, 'log').mockImplementation(() => {})
	})
	afterEach(() => {
		globalThis.fetch = realFetch
		if (realStorage) Object.defineProperty(globalThis, 'localStorage', realStorage)
		else Reflect.deleteProperty(globalThis, 'localStorage')
		jest.restoreAllMocks()
		jest.useRealTimers()
	})

	test('compares with the live answer and remembers it', async () => {
		stub(() => ok(1))
		expect(await fetchHostDiff('quillo', host, HOME)).toBe('newer')
		expect(JSON.parse(remembered() ?? '')).toEqual(schemas(1))
	})

	test.each<[string, () => Promise<Response>, string | undefined]>([
		['upgraded since this shell was loaded', async () => ok(1), 'older'],
		['unreachable', () => Promise.reject(offline()), undefined]
	])('our own node counts with what it reports now (%s)', async (_, home, diff) => {
		const homeIdTag = `home-${host}`
		globalThis.fetch = (async (url: string | URL) =>
			new URL(String(url)).hostname === `cl-o.${homeIdTag}` ? home() : ok(0)) as typeof fetch
		expect(await fetchHostDiff('quillo', host, homeIdTag)).toBe(diff)
	})

	test('only what is compared is remembered', async () => {
		const extra = { ...schemas(1)[QUILLO], x: 'y' }
		stub(() => json({ data: { [QUILLO]: extra, 'evil/type': { docSchema: 1 } } }))
		expect(await fetchHostDiff('quillo', host, HOME)).toBe('newer')
		expect(JSON.parse(remembered() ?? '')).toEqual(schemas(1))
	})

	test('an answer without our content type is "unreported"', async () => {
		stub(() => json({ data: {} }))
		expect(await fetchHostDiff('quillo', host, HOME)).toBe('unreported')
	})

	test('a 404 is an old release, and is not remembered', async () => {
		stub(() => json({ error: { code: 'E-CORE-NOROUTE' } }, 404))
		expect(await fetchHostDiff('quillo', host, HOME)).toBeUndefined()
		expect(await fetchHostDocSchemas(host)).toBeUndefined()
		expect(remembered()).toBeUndefined()
	})

	test('a repeated network error with a working /me is an old release', async () => {
		stub((path) => (isMe(path) ? me() : offline()))
		expect(await fetchHostDiff('quillo', host, HOME)).toBeUndefined()
		expect(calls).toEqual(['/api/doc-schemas', '/api/me', '/api/doc-schemas'])
		expect(remembered()).toBeUndefined()
	})

	test.each([
		[1, 'newer'],
		[0, undefined]
	])('that guess does not override a remembered version (%i)', async (offset, diff) => {
		remember(schemas(offset))
		stub((path) => (isMe(path) ? me() : offline()))
		expect(await fetchHostDiff('quillo', host, HOME)).toBe(diff)
	})

	test('a network blip that recovers returns the real schemas', async () => {
		stub((path, n) => (isMe(path) ? me() : n === 1 ? offline() : ok(1)))
		expect(await fetchHostDiff('quillo', host, HOME)).toBe('newer')
	})

	test.each<[string, (path: string) => Response | Error | null]>([
		['a dead host', () => offline()],
		['a server error', () => json({ error: { code: 'E-X' } }, 500)],
		['a rate limit', () => json({ error: { code: 'E-RATE-LIMITED' } }, 429)],
		['a page that is no API answer', () => new Response('<html>')],
		// `/me` working must not turn a hung request into an old release
		[
			'a timeout',
			(path) => (isMe(path) ? me() : Object.assign(new Error('t'), { name: 'TimeoutError' }))
		]
	])('%s is unknown', async (_, answer) => {
		stub(answer)
		expect(await fetchHostDiff('quillo', host, HOME)).toBe('unknown')
	})

	test('a silent host is unknown after the wait', async () => {
		jest.useFakeTimers()
		stub(() => null)
		const done = jest.fn()
		void fetchHostDiff('quillo', host, HOME).then(done)
		await jest.advanceTimersByTimeAsync(2900)
		expect(done).not.toHaveBeenCalled()
		await jest.advanceTimersByTimeAsync(200)
		expect(done).toHaveBeenCalledWith('unknown')
	})

	test('a host remembered to match does not wait, but is asked again', async () => {
		remember(schemas(0))
		stub(() => null)
		expect(await fetchHostDiff('quillo', host, HOME)).toBeUndefined()
		expect(calls).toEqual(['/api/doc-schemas'])
	})

	test.each([
		['our schemas', 0, undefined],
		['a newer schema', 1, 'unknown']
	])(
		'a silent host remembered to match waits for our slow node (%s)',
		async (_, offset, diff) => {
			jest.useFakeTimers()
			remember(schemas(0))
			const homeIdTag = `home-${host}`
			const slow = () =>
				new Promise<Response>((resolve) => setTimeout(() => resolve(ok(offset)), 5000))
			stub(() => null, slow, homeIdTag)
			const done = jest.fn()
			void fetchHostDiff('quillo', host, homeIdTag).then(done)
			await jest.advanceTimersByTimeAsync(4900)
			expect(done).not.toHaveBeenCalled()
			await jest.advanceTimersByTimeAsync(200)
			expect(done.mock.calls).toEqual([[diff]])
		}
	)

	test('a remembered difference holds while the host is dead', async () => {
		remember(schemas(1))
		stub(() => offline())
		expect(await fetchHostDiff('quillo', host, HOME)).toBe('newer')
	})

	test.each([
		['lacks the content type', {}],
		['is corrupt', '{nope'],
		['has the wrong shape', { [QUILLO]: { docSchema: 'x' } }]
	])('a remembered answer that %s counts for nothing', async (_, value) => {
		remember(value)
		stub(() => offline())
		expect(await fetchHostDiff('quillo', host, HOME)).toBe('unknown')
	})

	test('a cached failure is kept for lists, but asked again before opening', async () => {
		stub(() => json({}, 500))
		await fetchHostDocSchemas(host)
		await fetchHostDocSchemas(host)
		expect(calls).toHaveLength(1)

		stub(() => ok(-1))
		expect(await fetchHostDiff('quillo', host, HOME)).toBe('older')
	})
})

describe('schema choice', () => {
	beforeEach(() => applySchemaChoices([]))

	/** A home client whose settings calls are recorded, or fail */
	function fakeApi(fail = false) {
		const call = async (..._args: unknown[]) => {
			if (fail) throw new Error('offline')
			return {}
		}
		const settings = { update: jest.fn(call), delete: jest.fn(call) }
		return { settings, api: { settings } as unknown as ApiClient }
	}

	test('is read from the settings list, which replaces the previous one', () => {
		applySchemaChoices([
			{ key: 'ui.doc_version.bob.org', value: 'host' },
			{ key: 'ui.doc_version.eve.org', value: 'read' },
			{ key: 'ui.doc_version.joe.org', value: 'home' },
			{ key: 'ui.theme', value: 'host' }
		])
		expect(getDefaultStore().get(schemaChoicesAtom)).toEqual({
			'bob.org': 'host',
			'eve.org': 'read'
		})
		expect(getSchemaChoice('bob.org')).toBe('host')
		expect(getSchemaChoice('joe.org')).toBeUndefined()

		applySchemaChoices([])
		expect(getSchemaChoice('bob.org')).toBeUndefined()
	})

	test('is saved as one row per host, and "ask" deletes the row', async () => {
		const { api, settings } = fakeApi()
		const saving = saveSchemaChoice(api, 'bob.org', 'host')
		expect(getSchemaChoice('bob.org')).toBe('host')
		await saving
		expect(settings.update).toHaveBeenCalledWith(
			'ui.doc_version.bob.org',
			{ value: 'host' },
			{ level: 'tenant' }
		)

		await saveSchemaChoice(api, 'bob.org', undefined)
		expect(settings.delete).toHaveBeenCalledWith('ui.doc_version.bob.org', { level: 'tenant' })
		expect(getSchemaChoice('bob.org')).toBeUndefined()
	})

	test('goes back to the old value of that host when saving fails', async () => {
		applySchemaChoices([{ key: 'ui.doc_version.bob.org', value: 'read' }])
		const { api } = fakeApi(true)
		await expect(saveSchemaChoice(api, 'bob.org', 'host')).rejects.toThrow('offline')
		expect(getSchemaChoice('bob.org')).toBe('read')
		await expect(saveSchemaChoice(api, 'bob.org', undefined)).rejects.toThrow('offline')
		expect(getSchemaChoice('bob.org')).toBe('read')
		await expect(saveSchemaChoice(api, 'eve.org', 'host')).rejects.toThrow('offline')
		expect(getSchemaChoice('eve.org')).toBeUndefined()
	})

	test('quick saves are sent in order, and a failed one does not undo the next', async () => {
		const { api, settings } = fakeApi()
		let fail: (err: Error) => void = () => {}
		settings.update.mockReturnValueOnce(new Promise((_, reject) => (fail = reject)))
		const first = saveSchemaChoice(api, 'bob.org', 'host')
		const second = saveSchemaChoice(api, 'bob.org', 'read')
		await Promise.resolve()
		expect(settings.update.mock.calls.map((c) => c[1])).toEqual([{ value: 'host' }])

		fail(new Error('offline'))
		await expect(first).rejects.toThrow('offline')
		await second
		expect(settings.update.mock.calls.map((c) => c[1])).toEqual([
			{ value: 'host' },
			{ value: 'read' }
		])
		expect(getSchemaChoice('bob.org')).toBe('read')
	})

	test('is not loaded at first and after a sign-out, and one save does not load it', async () => {
		applySchemaChoices([{ key: 'ui.app_trust.bob.org:quillo', value: true }])
		clearSchemaChoices()
		expect(getDefaultStore().get(schemaChoicesAtom)).toBeUndefined()
		expect(isHostAppTrusted('bob.org', 'quillo')).toBe(false)
		await saveSchemaChoice(fakeApi().api, 'bob.org', 'host')
		expect(getDefaultStore().get(schemaChoicesAtom)).toBeUndefined()
	})

	describe('after a failed settings read', () => {
		const rows = [{ key: 'ui.doc_version.bob.org', value: 'host' }]
		const loaded = () => getDefaultStore().get(schemaChoicesAtom)

		beforeEach(() => {
			jest.useFakeTimers()
			jest.spyOn(console, 'warn').mockImplementation(() => {})
			clearSchemaChoices()
		})
		afterEach(() => {
			jest.useRealTimers()
			jest.restoreAllMocks()
		})

		/** A home client whose first `failures` settings reads fail */
		function listApi(failures: number) {
			const list = jest.fn(async () => {
				if (list.mock.calls.length <= failures) throw new Error('offline')
				return rows
			})
			return { list, api: { settings: { list } } as unknown as ApiClient }
		}

		test('applies the saved rows when the second try succeeds', async () => {
			const { api, list } = listApi(1)
			const retrying = retrySchemaChoices(api)
			await jest.advanceTimersByTimeAsync(1000)
			expect(list).toHaveBeenCalledTimes(1)
			expect(loaded()).toBeUndefined()
			await jest.advanceTimersByTimeAsync(3000)
			await retrying
			expect(loaded()).toEqual({ 'bob.org': 'host' })
		})

		test('counts as nothing chosen after the last failure', async () => {
			const { api, list } = listApi(2)
			const retrying = retrySchemaChoices(api)
			await jest.advanceTimersByTimeAsync(4000)
			await retrying
			expect(list).toHaveBeenCalledTimes(2)
			expect(loaded()).toEqual({})
		})

		test('applies nothing after a sign-out during the wait or the read', async () => {
			const { api, list } = listApi(0)
			const waiting = retrySchemaChoices(api)
			clearSchemaChoices()
			await jest.advanceTimersByTimeAsync(4000)
			await waiting
			expect(list).not.toHaveBeenCalled()

			list.mockImplementation(async () => {
				clearSchemaChoices()
				return rows
			})
			const reading = retrySchemaChoices(api)
			await jest.advanceTimersByTimeAsync(4000)
			await reading
			expect(list).toHaveBeenCalledTimes(1)
			expect(loaded()).toBeUndefined()
		})
	})

	test('an app that cannot run untrusted is undecided until it is trusted on that host', () => {
		expect(usableChoice('pagillo', 'bob.org', 'host')).toBeUndefined()
		expect(usableChoice('pagillo', 'bob.org', 'read')).toBe('read')
		expect(usableChoice('quillo', 'bob.org', 'host')).toBe('host')
		expect(usableChoice('quillo', 'bob.org', 'read')).toBe('read')

		applySchemaChoices([{ key: 'ui.app_trust.bob.org:pagillo', value: true }])
		expect(usableChoice('pagillo', 'bob.org', 'host')).toBe('host')
		expect(usableChoice('pagillo', 'eve.org', 'host')).toBeUndefined()
	})

	describe('trust in a host version', () => {
		test('is read per app and host, and only from the value true', () => {
			applySchemaChoices([
				{ key: 'ui.app_trust.bob.org:quillo', value: true },
				{ key: 'ui.app_trust.bob.org:pagillo', value: 'true' },
				{ key: 'ui.app_trust.eve.org:quillo', value: 1 }
			])
			expect(isHostAppTrusted('bob.org', 'quillo')).toBe(true)
			expect(isHostAppTrusted('bob.org', 'pagillo')).toBe(false)
			expect(isHostAppTrusted('eve.org', 'quillo')).toBe(false)
		})

		test('makes appTrust trust that bundle name, never one of an untrusted app', () => {
			applySchemaChoices([
				{ key: 'ui.app_trust.bob.org:quillo', value: true },
				{ key: 'ui.app_trust.bob.org:viewillo', value: true },
				{ key: 'ui.app_trust.bob.org:nosuchapp', value: true }
			])
			expect(appTrust('quillo@bob.org')).toBe('trusted')
			expect(appTrust('quillo@eve.org')).toBe('untrusted')
			expect(appTrust('pagillo@bob.org')).toBe('untrusted')
			expect(appTrust('viewillo@bob.org')).toBe('untrusted')
			expect(appTrust('nosuchapp@bob.org')).toBe('untrusted')
		})

		test('is applied at once, and revoked by deleting the row', async () => {
			const { api, settings } = fakeApi()
			const saving = saveHostAppTrust(api, 'bob.org', 'quillo', true)
			expect(isHostAppTrusted('bob.org', 'quillo')).toBe(true)
			await saving
			const key = 'ui.app_trust.bob.org:quillo'
			expect(settings.update).toHaveBeenCalledWith(key, { value: true }, { level: 'tenant' })

			await saveHostAppTrust(api, 'bob.org', 'quillo', false)
			expect(settings.delete).toHaveBeenCalledWith(key, { level: 'tenant' })
			expect(isHostAppTrusted('bob.org', 'quillo')).toBe(false)
		})

		test('goes back when saving fails', async () => {
			const { api } = fakeApi(true)
			await expect(saveHostAppTrust(api, 'bob.org', 'quillo', true)).rejects.toThrow()
			expect(isHostAppTrusted('bob.org', 'quillo')).toBe(false)
			applySchemaChoices([{ key: 'ui.app_trust.bob.org:quillo', value: true }])
			await expect(saveHostAppTrust(api, 'bob.org', 'quillo', false)).rejects.toThrow()
			expect(isHostAppTrusted('bob.org', 'quillo')).toBe(true)
		})
	})
})

// vim: ts=4
