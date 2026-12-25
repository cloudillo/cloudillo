// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The layout worker's retry of a failed font download. Layout, adapter and spelling are fakes: the
// worker talks through `self`, and `loadParagraphFaces` only downloads one file

import * as typeset from '@cloudillo/typeset'
import { jest } from '@jest/globals'
import * as Y from 'yjs'

import type { MainToWorker, WorkerToMain } from '../worker/protocol'
import { retryDelay } from '../worker/protocol'

interface FakeParagraph {
	bid: string
}

/** What the fakes do and saw; reset by `start` */
const fake = {
	/** The downloads that fail before one succeeds */
	failures: 0,
	fetches: 0,
	layoutError: undefined as Error | undefined,
	/** Paragraphs of the publication, and those `drainFresh` has not given out */
	live: [] as FakeParagraph[],
	fresh: [] as FakeParagraph[],
	/** bids of each `loadParagraphFaces` call */
	loads: [] as string[][]
}

jest.unstable_mockModule('@cloudillo/typeset', () => ({
	...typeset,
	Engine: class {
		layout() {
			if (fake.layoutError) throw fake.layoutError
			return { rev: 1, changed: [], pageCount: 1, sections: [], overset: [], partial: false }
		}
	},
	initHarfBuzz: async () => {},
	loadParagraphFaces: async (
		paragraphs: FakeParagraph[],
		_styles: unknown,
		_registry: unknown,
		fetchBytes: (url: string) => Promise<ArrayBuffer>
	) => {
		fake.loads.push(paragraphs.map((p) => p.bid))
		await fetchBytes('/a.ttf')
	}
}))
jest.unstable_mockModule('@cloudillo/typeset/pdf', () => ({ writePdf: async () => {} }))
jest.unstable_mockModule('../worker/adapter', () => ({
	PublicationAdapter: class {
		styles = {}
		storyMap() {
			return new Map([['s', { paragraphs: fake.live }]])
		}
		drainFresh() {
			return fake.fresh.splice(0)
		}
	}
}))
jest.unstable_mockModule('../worker/spell', () => ({
	spellCheck: () => {},
	spellConfig: () => {},
	spellSuggest: async () => []
}))

const g = globalThis as unknown as { self?: unknown; fetch: unknown }
const real = { self: g.self, fetch: g.fetch }
let posted: WorkerToMain['type'][] = []
const scope = {
	onmessage: (_e: { data: MainToWorker }) => {},
	postMessage: (msg: WorkerToMain) => {
		posted.push(msg.type)
	}
}

const update = Y.encodeStateAsUpdate(new Y.Doc())
const flush = () => jest.advanceTimersByTimeAsync(0)

async function send(msg: MainToWorker) {
	scope.onmessage({ data: msg })
	await flush()
}

/** The messages posted since the last call */
const take = () => posted.splice(0)

/** A new worker (its state is module-level) that has got its document */
async function start(over: Partial<typeof fake> = {}) {
	const a = { bid: 'a' }
	Object.assign(fake, { failures: 0, fetches: 0, layoutError: undefined, loads: [] })
	Object.assign(fake, { live: [a], fresh: [a] }, over)
	posted = []
	jest.resetModules()
	await import('../worker/layout-worker')
	await send({ type: 'init', update, fontBase: '' })
}

beforeEach(() => {
	jest.useFakeTimers()
	g.self = scope
	g.fetch = async () => {
		fake.fetches++
		if (fake.failures > 0) {
			fake.failures--
			throw new Error('offline')
		}
		return { ok: true, arrayBuffer: async () => new ArrayBuffer(0) }
	}
})

afterEach(() => {
	jest.useRealTimers()
	Object.assign(g, real)
})

it('retries a failed download, waiting longer each time', async () => {
	await start({ failures: 9 })
	expect(take()).toEqual(['fontError'])

	await jest.advanceTimersByTimeAsync(retryDelay(0) - 1)
	expect(take()).toEqual([])
	await jest.advanceTimersByTimeAsync(1)
	expect(take()).toEqual(['fontError'])

	await jest.advanceTimersByTimeAsync(retryDelay(1) - 1)
	expect(take()).toEqual([])
	await jest.advanceTimersByTimeAsync(1)
	expect(take()).toEqual(['fontError'])
	expect(fake.loads).toEqual([['a'], ['a'], ['a']])
})

it('lays out after a retry that succeeds, and starts the waits over', async () => {
	await start({ failures: 2 })
	await jest.advanceTimersByTimeAsync(retryDelay(0) + retryDelay(1))
	expect(take()).toEqual(['fontError', 'fontError', 'layout'])

	fake.failures = 1
	await send({ type: 'update', u: update })
	expect(take()).toEqual(['fontError'])
	await jest.advanceTimersByTimeAsync(retryDelay(0) - 1)
	expect(take()).toEqual([])
	await jest.advanceTimersByTimeAsync(1)
	expect(take()).toEqual(['layout'])
})

it('retries at once on `retryFonts`, but only when a retry is scheduled', async () => {
	await start({ failures: 1 })
	expect(take()).toEqual(['fontError'])
	await send({ type: 'retryFonts' })
	expect(take()).toEqual(['layout'])
	expect(fake.fetches).toBe(2)

	await send({ type: 'retryFonts' })
	await jest.advanceTimersByTimeAsync(retryDelay(9))
	expect(take()).toEqual([])
	expect(fake.fetches).toBe(2)
})

it('retries at once on an edit, without the paragraphs it removed', async () => {
	await start({ failures: 1 })
	expect(take()).toEqual(['fontError'])
	const b = { bid: 'b' }
	fake.live = [b]
	fake.fresh = [b]
	await send({ type: 'update', u: update })
	expect(take()).toEqual(['layout'])
	expect(fake.loads).toEqual([['a'], ['b']])

	// the scheduled retry is gone too
	await jest.advanceTimersByTimeAsync(retryDelay(9))
	expect(fake.fetches).toBe(2)
})

it('reports any other error as fatal', async () => {
	await start({ layoutError: new Error('boom') })
	expect(take()).toEqual(['error'])
	await jest.advanceTimersByTimeAsync(retryDelay(9))
	expect(take()).toEqual([])
})

// vim: ts=4
