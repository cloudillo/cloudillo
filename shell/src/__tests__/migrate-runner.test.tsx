// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The mass upgrade: which bundle opens each document, how a run ends, and what it leaves behind. */

import type { ApiClient } from '@cloudillo/core'
import { jest } from '@jest/globals'

type Reply = {
	ok: boolean
	error?: string
	inUse?: boolean
	replaced?: boolean
	warnings?: string[]
}
type Handler = (msg: { payload: Reply }, source: unknown) => void

/** Registrations made, by key; a consumed or released one stays in `registered` */
let registered: Map<string, Record<string, unknown>>
let pending: Set<string>
let handler: Handler | undefined
const unregisterApp = jest.fn()

jest.unstable_mockModule('../message-bus/shell-bus.js', () => ({
	getShellBus: () => ({
		on: (_type: string, fn: Handler) => {
			handler = fn
		},
		off: () => {
			handler = undefined
		},
		setPendingRegistration: (key: string, reg: Record<string, unknown>) => {
			registered.set(key, reg)
			pending.add(key)
		},
		getAppTracker: () => ({
			consumePendingRegistration: (key: string) => pending.delete(key)
		}),
		unregisterApp
	})
}))

jest.unstable_mockModule('../../package.json', () => ({ version: '1', default: {} }))

const { applySchemaChoices } = await import('../doc-schema/choice.js')
const { homeDocSchema } = await import('../doc-schema/index.js')
const { runMigrations } = await import('../doc-schema/migrate-runner.js')

const HOME = 'home.example'
const HOST = 'host.example'

const file = (id: string, app = 'quillo', extra = {}) => ({
	fileId: id,
	id,
	fileName: `${id}.doc`,
	contentId: `c-${id}`,
	contentType: `cloudillo/${app}`,
	accessLevel: 'write',
	...extra
})

/** The node writes our schema + `offset` */
const schemas = (offset: number) =>
	Object.fromEntries(
		['quillo', 'pagillo', 'calcillo'].map((app) => [
			`cloudillo/${app}`,
			{ docSchema: (homeDocSchema(app, `cloudillo/${app}`) ?? Number.NaN) + offset }
		])
	)

type Page = { data: unknown[]; next?: string } | Error

/** Runs over `pages`; every opened document is answered by `reply` (nothing = silent) */
function run(
	pages: Page[],
	{
		host = HOST,
		home = HOME,
		offset = 0,
		reply = (): Reply | undefined => ({ ok: true }),
		signal = new AbortController().signal,
		onProgress = () => {},
		force = undefined as boolean | undefined,
		only = undefined as Set<string> | undefined
	} = {}
) {
	const queue = [...pages]
	const listPaginated = jest.fn(async () => {
		const page = queue.shift() ?? { data: [] }
		if (page instanceof Error) throw page
		return { data: page.data, meta: { next: page.next } }
	})
	jest.spyOn(document.body, 'append').mockImplementation((...nodes) => {
		Element.prototype.append.apply(document.body, nodes)
		const iframe = nodes[0] as HTMLIFrameElement
		frames.push(iframe)
		const answer = reply()
		const win = iframe.contentWindow
		if (answer) setTimeout(() => handler?.({ payload: answer }, win), 0)
	})
	const done = runMigrations({
		api: { files: { listPaginated } } as unknown as ApiClient,
		contextIdTag: host,
		homeIdTag: home,
		hostSchemas: schemas(offset),
		authIdTag: 'me.example',
		scopeRoles: [],
		signal,
		onProgress,
		force,
		only
	})
	return { done, listPaginated }
}

let frames: HTMLIFrameElement[]
/** What our own node reports, as an offset from our schema; `undefined` = it cannot be reached */
let homeOffset: number | undefined
let nr = 0
const realFetch = globalThis.fetch

beforeEach(() => {
	registered = new Map()
	pending = new Set()
	handler = undefined
	frames = []
	homeOffset = undefined
	globalThis.fetch = (async () => {
		if (homeOffset === undefined) throw new TypeError('Failed to fetch')
		const body = JSON.stringify({ data: schemas(homeOffset) })
		// jsdom has no `Response`
		return { ok: true, status: 200, text: async () => body }
	}) as unknown as typeof fetch
	unregisterApp.mockClear()
	applySchemaChoices([])
	jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
	jest.restoreAllMocks()
	jest.useRealTimers()
	globalThis.fetch = realFetch
	// Whatever the outcome, nothing may stay behind
	expect(document.querySelectorAll('iframe')).toHaveLength(0)
	expect(pending.size).toBe(0)
	expect(handler).toBeUndefined()
})

const regs = () => [...registered.values()]
const choose = (value: string) => ({ key: `ui.doc_version.${HOST}`, value })
const trust = (app: string) => ({ key: `ui.app_trust.${HOST}:${app}`, value: true })

describe('which bundle upgrades a document', () => {
	it('is ours, trusted, when the node uses our version', async () => {
		const res = await run([{ data: [file('f1')] }]).done
		expect(res).toMatchObject({ done: 1, failed: [], skipped: [], undecided: [] })
		expect(frames[0].src).toContain(`//cl-o.${HOME}/apps/quillo/`)
		expect(frames[0].getAttribute('sandbox')).toContain('allow-same-origin')
		expect(regs()[0]).toMatchObject({
			appName: 'quillo',
			resId: `${HOST}:c-f1`,
			access: 'write',
			mode: 'migrate',
			origin: `https://cl-o.${HOME}`
		})
		expect(unregisterApp).toHaveBeenCalledTimes(1)
	})

	it('is none for a document that cannot be written, judged or opened here', async () => {
		const res = await run([
			{
				data: [
					file('read', 'quillo', { accessLevel: 'read' }),
					file('type', 'nosuch'),
					file('empty', 'quillo', { contentId: null }),
					file('remote', 'quillo', { upstream: { idTag: 'other.example' } })
				]
			}
		]).done
		expect(res.skipped).toEqual(['read', 'type', 'empty', 'remote'])
		expect(frames).toHaveLength(0)
	})

	it("is none for another user's document that is converted by swap", async () => {
		const old = (id: string, idTag: string) =>
			file(id, 'calcillo', { docSchema: 1, owner: { idTag } })
		const data = [old('theirs', 'other.example'), old('mine', 'me.example')]
		const res = await run([{ data }]).done
		expect(res).toMatchObject({ done: 1, skipped: ['theirs'] })
		expect(regs()).toEqual([expect.objectContaining({ resId: `${HOST}:c-mine` })])
	})

	it('waits for a decision when the host differs', async () => {
		const pages = [{ data: [file('f1')] }]
		expect((await run(pages, { offset: 1 }).done).undecided).toEqual(['f1'])
		applySchemaChoices([choose('read')])
		expect((await run(pages, { offset: 1 }).done).skipped).toEqual(['f1'])
		expect(frames).toHaveLength(0)
	})

	it('compares with what our node reports now, not with this shell', async () => {
		homeOffset = 1
		const home = `home${++nr}.example` // answers are cached per node
		const res = await run([{ data: [file('f1')] }], { home }).done
		expect(res).toMatchObject({ done: 0, undecided: ['f1'] })
	})

	it("is the host's, untrusted, when that is chosen", async () => {
		applySchemaChoices([choose('host')])
		const res = await run([{ data: [file('f1')] }], { offset: 1 }).done
		expect(res.done).toBe(1)
		expect(frames[0].src).toContain(`//cl-o.${HOST}/apps/quillo/`)
		expect(frames[0].getAttribute('sandbox')).not.toContain('allow-same-origin')
		expect(regs()[0]).toMatchObject({ appName: `quillo@${HOST}`, origin: undefined })
	})

	it('needs trust for an app that requires it, and then runs trusted', async () => {
		const pages = [{ data: [file('f1', 'pagillo')] }]
		applySchemaChoices([choose('host')])
		expect(await run(pages, { offset: 1 }).done).toMatchObject({
			undecided: [],
			untrusted: ['f1']
		})

		applySchemaChoices([choose('host'), trust('pagillo')])
		expect((await run(pages, { offset: 1 }).done).done).toBe(1)
		expect(frames[0].getAttribute('sandbox')).toContain('allow-same-origin')
		expect(regs()[0]).toMatchObject({
			appName: `pagillo@${HOST}`,
			origin: `https://cl-o.${HOST}`
		})
	})
})

describe('a run', () => {
	it('records a failure reported by the app and goes on', async () => {
		let n = 0
		const res = await run([{ data: [file('f1'), file('f2')] }], {
			reply: () => (n++ ? { ok: true } : { ok: false, error: 'x' })
		}).done
		expect(res).toMatchObject({ done: 1, failed: ['f1'] })
	})

	it('gives up on a silent app after three minutes', async () => {
		jest.useFakeTimers()
		const { done } = run([{ data: [file('f1')] }], { reply: () => undefined })
		await jest.advanceTimersByTimeAsync(179_000)
		expect(document.querySelectorAll('iframe')).toHaveLength(1)
		await jest.advanceTimersByTimeAsync(2000)
		expect((await done).failed).toEqual(['f1'])
	})

	it('tells documents in use from failures, and lists the losses', async () => {
		const replies: Reply[] = [
			{ ok: false, inUse: true },
			{ ok: true, warnings: ['A chart was dropped'] },
			{ ok: false }
		]
		const res = await run([{ data: [file('f1'), file('f2'), file('f3')] }], {
			reply: () => replies.shift()
		}).done
		expect(res).toMatchObject({
			done: 1,
			inUse: ['f1'],
			failed: ['f3'],
			warnings: [{ file: 'f2.doc', lines: ['A chart was dropped'] }]
		})
		expect(regs()[0].migrateForce).toBeFalsy()
	})

	it('forces only when asked, and only the documents asked for', async () => {
		const res = await run([{ data: [file('f1'), file('f2')] }], {
			force: true,
			only: new Set(['f2'])
		}).done
		expect(res.done).toBe(1)
		expect(regs()).toEqual([
			expect.objectContaining({ resId: `${HOST}:c-f2`, migrateForce: true })
		])
	})

	it('retries a replaced document in a fresh frame', async () => {
		const replies: Reply[] = [{ ok: false, error: 'x', replaced: true }, { ok: true }]
		const onProgress = jest.fn()
		const res = await run([{ data: [file('f1')] }], {
			reply: () => replies.shift(),
			onProgress,
			force: true
		}).done
		expect(res).toMatchObject({ done: 1, failed: [] })
		expect(frames).toHaveLength(2)
		expect(frames[1]).not.toBe(frames[0])
		expect(registered.size).toBe(2)
		expect(regs()[1].migrateForce).toBe(true)
		expect(onProgress).toHaveBeenCalledTimes(1)
	})

	it('retries a replaced document only once', async () => {
		const res = await run([{ data: [file('f1')] }], {
			reply: () => ({ ok: false, error: 'x', replaced: true })
		}).done
		expect(res).toMatchObject({ done: 0, failed: ['f1'] })
		expect(frames).toHaveLength(2)
	})

	it('finishes the documents in flight when aborted, and starts no other', async () => {
		const abort = new AbortController()
		const data = ['f1', 'f2', 'f3', 'f4'].map((id) => file(id))
		const { done } = run([{ data }], {
			signal: abort.signal,
			onProgress: () => abort.abort()
		})
		expect((await done).done).toBe(2)
		expect(frames).toHaveLength(2)
	})

	it('handles a document listed twice once, following the cursor', async () => {
		const { done, listPaginated } = run([
			{ data: [file('f1'), file('f2')], next: 'c1' },
			{ data: [file('f2'), file('f3')] }
		])
		expect((await done).done).toBe(3)
		expect(listPaginated).toHaveBeenCalledTimes(2)
		expect(listPaginated).toHaveBeenLastCalledWith(expect.objectContaining({ cursor: 'c1' }))
	})

	it('returns what was done when a later page cannot be read', async () => {
		const err = new Error('offline')
		const res = await run([{ data: [file('f1'), file('f2')], next: 'c1' }, err]).done
		expect(res).toMatchObject({ done: 2, failed: [], listError: err })
	})

	it('reports an unreadable first page', async () => {
		const err = new Error('offline')
		expect(await run([err]).done).toMatchObject({ done: 0, listError: err })
	})
})

// vim: ts=4
