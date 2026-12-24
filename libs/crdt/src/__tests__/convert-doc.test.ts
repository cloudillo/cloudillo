// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The conversion runner: what it sends, and what each answer of the server means to the caller. */

import type { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

import type { ConvertError, ConvertOptions } from '../convert-doc.js'

// No `@jest/globals` here: this package does not depend on it, and ESM has no `jest` global
const { jest } = import.meta as unknown as {
	jest: typeof globalThis.jest & {
		unstable_mockModule: (name: string, factory: () => unknown) => void
	}
}

type Listener = (...args: unknown[]) => void

/** The lock connections opened */
let locks: FakeProvider[]

class FakeProvider {
	shouldConnect = true
	awareness = { setLocalState: jest.fn() }
	destroy = jest.fn()
	private listeners: [string, Listener][] = []
	constructor(
		public serverUrl: string,
		public roomname: string,
		public doc: Y.Doc,
		public opts: { params: Record<string, string>; disableBc?: boolean }
	) {
		locks.push(this)
	}
	on(type: string, cb: Listener) {
		this.listeners.push([type, cb])
	}
	private emit(type: string, arg: unknown) {
		for (const [t, cb] of this.listeners) if (t === type) cb(arg)
	}
	/** The server grants the lock and sends the document */
	grant() {
		Y.applyUpdate(this.doc, stored)
		this.emit('sync', true)
	}
	close(code?: number, reason = '') {
		this.emit('connection-close', code ? { code, reason } : null)
	}
}

/** What happens to the page, in order */
let log: string[]
jest.unstable_mockModule('y-websocket', () => ({ WebsocketProvider: FakeProvider }))

const { convertDocument } = await import('../convert-doc.js')

const page = {
	serverUrl: 'wss://cl-o.host.example/ws/crdt',
	roomname: 'f1~abc',
	params: { mode: 'write', access: 'write', epoch: 'none', token: 'old' },
	disconnect: () => {
		log.push('disconnect')
		page.params.token = 't'
	},
	connect: () => log.push('connect'),
	// `openYDoc`'s teardown, tested in open-ydoc.test.ts
	markReplaced: async (reason?: string) => {
		log.push(`replaced: ${reason}`)
	}
}

/** The old document, as the server has it */
let stored: Uint8Array
const post = jest.fn<Promise<Response>, [URL, RequestInit]>()
const answer = (status: number) => ({ ok: status === 200, status }) as Response
const realFetch = globalThis.fetch

const convert = jest.fn((src: Y.Doc, target: Y.Doc) => {
	target.getMap('m').set('schema', 2)
	target.getMap('new').set('a', src.getMap('old').get('a'))
	return { warnings: ['lost a colour'] }
})

const run = (opts: Partial<ConvertOptions> = {}) =>
	convertDocument({
		provider: page as unknown as WebsocketProvider,
		convert,
		...opts
	})

/** Run with a granted lock */
function runLocked(opts?: Partial<ConvertOptions>) {
	const done = run(opts)
	locks[0].grant()
	return done
}

const failure = (done: Promise<unknown>) =>
	done.then(
		() => {
			throw new Error('converted')
		},
		(err: ConvertError) => err
	)

beforeEach(() => {
	locks = []
	log = []
	page.params.token = 'old'
	const doc = new Y.Doc()
	doc.getMap('old').set('a', 1)
	stored = Y.encodeStateAsUpdate(doc)
	convert.mockClear()
	post.mockReset().mockResolvedValue(answer(200))
	globalThis.fetch = post as unknown as typeof fetch
})
afterAll(() => {
	globalThis.fetch = realFetch
})

describe('a conversion', () => {
	it('sends what it made of the server document, then reopens the page', async () => {
		const done = run()
		expect(log).toEqual(['disconnect'])
		const { params, disableBc } = locks[0].opts
		expect(params).toEqual({
			mode: 'write',
			access: 'write',
			token: 't',
			epoch: 'new',
			convert: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/)
		})
		expect(disableBc).toBe(true)
		// Silence would end the connection, and the lock with it
		expect(locks[0].awareness.setLocalState).not.toHaveBeenCalled()

		locks[0].grant()
		expect(await done).toEqual({ warnings: ['lost a colour'] })

		const [url, init] = post.mock.calls[0]
		expect(String(url)).toBe(
			`https://cl-o.host.example/api/files/f1~abc/convert?mode=write&convert=${params.convert}`
		)
		expect(init.headers).toMatchObject({ Authorization: 'Bearer t' })
		const sent = new Y.Doc()
		Y.applyUpdate(sent, init.body as Uint8Array)
		expect(sent.getMap('new').toJSON()).toEqual({ a: 1 })
		expect(sent.getMap('m').toJSON()).toEqual({
			schema: 2,
			epoch: expect.stringMatching(/^[A-Za-z0-9_-]{8,64}$/)
		})

		expect(locks[0].destroy).toHaveBeenCalled()
		expect(log.slice(1)).toEqual(['replaced: document replaced'])
	})

	it('takes a new nonce every time, and `force` only when asked', async () => {
		await runLocked()
		const second = run({ force: true })
		locks[1].grant()
		await second
		expect(locks[0].opts.params.force).toBeUndefined()
		expect(locks[1].opts.params.force).toBe('1')
		expect(locks[1].opts.params.convert).not.toBe(locks[0].opts.params.convert)
	})

	it('succeeds though the server closes the lock before its answer arrives', async () => {
		post.mockImplementation(async () => {
			locks[0].close(4503, 'being converted')
			return answer(200)
		})
		await expect(runLocked()).resolves.toBeDefined()
		expect(log).not.toContain('connect')
	})
})

describe('a failed conversion reconnects the page', () => {
	afterEach(() => {
		expect(log).toEqual(['disconnect', 'connect'])
		expect(locks).toHaveLength(1)
		expect(locks[0].destroy).toHaveBeenCalled()
	})

	it.each([
		[4423, 'in use', 'in-use'],
		[4424, 'being converted', 'busy'],
		[4425, 'conversion timed out', 'failed'],
		[4403, 'write denied', 'failed'],
		[4503, 'being converted', 'failed'],
		[1006, '', 'failed'],
		[undefined, '', 'failed']
	])('lock closed with %p %p: %s, nothing sent', async (code, reason, expected) => {
		const done = failure(run())
		locks[0].close(code, reason)
		expect(await done).toMatchObject({ name: 'ConvertError', reason: expected })
		expect(locks[0].shouldConnect).toBe(false)
		expect(convert).not.toHaveBeenCalled()
		expect(post).not.toHaveBeenCalled()
	})

	it('lock lost after the sync: nothing sent', async () => {
		const check = () => {
			locks[0].close(1006)
			return []
		}
		expect((await failure(runLocked({ check }))).reason).toBe('failed')
		expect(locks[0].shouldConnect).toBe(false)
		expect(post).not.toHaveBeenCalled()
	})

	it('failing check: nothing sent', async () => {
		const err = await failure(runLocked({ check: () => ['A1 is missing'] }))
		expect(err).toMatchObject({ reason: 'check', details: ['A1 is missing'] })
		expect(post).not.toHaveBeenCalled()
	})

	it('throwing converter: nothing sent', async () => {
		convert.mockImplementationOnce(() => {
			throw new Error('bad cell')
		})
		expect(await failure(runLocked())).toMatchObject({ reason: 'failed', message: 'bad cell' })
		expect(post).not.toHaveBeenCalled()
	})

	it.each([
		[400, 'failed'],
		[401, 'failed'],
		[403, 'failed'],
		[404, 'failed'],
		[409, 'failed'],
		[411, 'failed'],
		[413, 'failed'],
		[503, 'failed'],
		[429, 'busy'],
		[500, 'unknown'],
		[502, 'unknown']
	])('HTTP %p: %s', async (status, reason) => {
		post.mockResolvedValue(answer(status))
		expect((await failure(runLocked())).reason).toBe(reason)
	})

	it('network error: unknown', async () => {
		post.mockRejectedValue(new TypeError('Failed to fetch'))
		expect((await failure(runLocked())).reason).toBe('unknown')
	})
})

// vim: ts=4
