// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The rule the cache, the sync indicator and the leave guard stand on: an edit that the server does
 * not have is in the shell's cache under a mark, or its tab says that it would be lost. Checked
 * after every step of random runs with real documents, on the real `openYDoc`.
 *
 * Not covered: a client id that the shell gives to a later tab again. Here each tab has its own.
 */

import type { CrdtCacheData } from '@cloudillo/core'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as sync from 'y-protocols/sync'
import type { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

import { PROBE_AFTER_MS } from '../sync-tracker.js'

// No `@jest/globals` here: this package does not depend on it, and ESM has no `jest` global
const { jest } = import.meta as unknown as {
	jest: typeof globalThis.jest & {
		unstable_mockModule: (name: string, factory: () => unknown) => void
	}
}

const SEEDS = 500
const STEPS = 60

type Listener = (...args: unknown[]) => void

/** What y-websocket does with the document, over a link that a test moves message by message */
class FakeProvider {
	wsconnected = false
	synced = false
	shouldConnect = true
	/** Messages on their way */
	up: Uint8Array[] = []
	down: Uint8Array[] = []
	/** The socket looks open, but nothing gets through */
	dead = false
	ws = { readyState: 1, OPEN: 1, onclose: null, send: (data: Uint8Array) => this.send(data) }
	private listeners: [string, Listener][] = []

	constructor(
		public serverUrl: string,
		public roomname: string,
		public doc: Y.Doc,
		public opts: { params: Record<string, string> }
	) {
		doc.on('update', this.onDocUpdate)
	}

	private onDocUpdate = (update: Uint8Array, origin: unknown) => {
		if (origin !== this) this.send(frame((e) => sync.writeUpdate(e, update)))
	}

	private send(data: Uint8Array) {
		if (this.wsconnected && !this.dead) this.up.push(data)
	}

	on(type: string, cb: Listener) {
		this.listeners.push([type, cb])
	}

	once(type: string, cb: Listener) {
		const entry: [string, Listener] = [
			type,
			(...args) => {
				this.listeners = this.listeners.filter((l) => l !== entry)
				cb(...args)
			}
		]
		this.listeners.push(entry)
	}

	emit(type: string, args: unknown[]) {
		for (const [t, cb] of [...this.listeners]) if (t === type) cb(...args)
	}

	messageHandlers = [
		(encoder: encoding.Encoder, decoder: decoding.Decoder) => {
			encoding.writeVarUint(encoder, 0)
			const type = sync.readSyncMessage(decoder, encoder, this.doc, this)
			if (type === sync.messageYjsSyncStep2 && !this.synced) {
				this.synced = true
				this.emit('sync', [true])
			}
		}
	]

	receive(data: Uint8Array) {
		const decoder = decoding.createDecoder(data)
		const encoder = encoding.createEncoder()
		this.messageHandlers[decoding.readVarUint(decoder)](encoder, decoder)
		if (encoding.length(encoder) > 1) this.send(encoding.toUint8Array(encoder))
	}

	connect() {
		if (this.wsconnected || !this.shouldConnect) return
		this.wsconnected = true
		// The server greets first
		this.down.push(frame((e) => sync.writeSyncStep1(e, server)))
		this.emit('status', [{ status: 'connected' }])
		this.send(frame((e) => sync.writeSyncStep1(e, this.doc)))
	}

	disconnect() {
		if (!this.wsconnected) return
		this.wsconnected = false
		this.dead = false
		this.up = []
		this.down = []
		this.synced = false
		this.emit('sync', [false])
		this.emit('status', [{ status: 'disconnected' }])
	}

	destroy() {
		this.disconnect()
		this.doc.off('update', this.onDocUpdate)
	}
}

function frame(write: (encoder: encoding.Encoder) => void): Uint8Array {
	const encoder = encoding.createEncoder()
	encoding.writeVarUint(encoder, 0)
	write(encoder)
	return encoding.toUint8Array(encoder)
}

/** The keys that `update` sets, also those that wait for missing updates */
function keysIn(update: Uint8Array): string[] {
	return Y.decodeUpdate(update).structs.flatMap((s) =>
		s instanceof Y.Item && s.parentSub ? [s.parentSub] : []
	)
}

let server: Y.Doc

function serverReceive(from: Tab, data: Uint8Array) {
	const decoder = decoding.createDecoder(data)
	decoding.readVarUint(decoder)
	if (decoding.readVarUint(decoder) === sync.messageYjsSyncStep1) {
		const sv = decoding.readVarUint8Array(decoder)
		from.provider.down.push(frame((e) => sync.writeSyncStep2(e, server, sv)))
		return
	}
	const update = decoding.readVarUint8Array(decoder)
	let changed = false
	const onUpdate = () => {
		changed = true
	}
	server.on('update', onUpdate)
	Y.applyUpdate(server, update)
	server.off('update', onUpdate)
	// With the same bytes, and to its sender too; nothing for a no-op
	if (!changed) return
	for (const { provider } of tabs) {
		if (provider.wsconnected && !provider.dead) {
			provider.down.push(frame((e) => sync.writeUpdate(e, update)))
		}
	}
}

// ---- The shell's cache, by the rules of `shell/src/message-bus/handlers/crdt.ts` ----

let log: Map<number, Uint8Array>
/** Mark → the keys of the edit it stands for */
let marks: Map<string, string[]>
/** Requests on their way, handled in the order sent */
let requests: (() => void)[]
let nextRow: number
let failNext: boolean

function openBus() {
	const known = new Set<number>()
	const bus = {
		alive: true,
		accessToken: 't' as string | undefined,
		access: 'write',
		embedMode: undefined,
		setUnsaved: () => {},
		notifyError: () => {},
		requestClientId: async () => undefined,
		crdtCacheRead: () =>
			request((): CrdtCacheData => {
				for (const row of log.keys()) known.add(row)
				return Object.assign([...log.values()], {
					dirty: marks.size > 0,
					marks: [...marks.keys()]
				})
			}),
		crdtCacheAppend: (
			_id: string,
			update: Uint8Array,
			_clientId: number,
			_clock: number,
			_offline: boolean,
			_epoch: string,
			mark?: string
		) =>
			request(() => {
				known.add(++nextRow)
				log.set(nextRow, update)
				if (mark) marks.set(mark, keysIn(update))
				return true
			}),
		crdtCacheCompact: (_id: string, update: Uint8Array) =>
			request(() => {
				for (const row of known) log.delete(row)
				known.clear()
				known.add(++nextRow)
				log.set(nextRow, update)
			}),
		crdtCacheConfirm: (_id: string, confirmed: string[]) =>
			request(() => {
				for (const mark of confirmed) marks.delete(mark)
			})
	}
	/** What a closed tab has posted is still handled, but it hears of nothing and posts no more */
	function request<T>(run: () => T): Promise<T> {
		return new Promise((resolve, reject) => {
			if (!bus.alive) return
			requests.push(() => {
				const fails = failNext
				failNext = false
				const result = fails ? undefined : run()
				if (!bus.alive) return
				if (fails) reject(new Error('refused'))
				else resolve(result as T)
			})
		})
	}
	return bus
}

let currentBus: ReturnType<typeof openBus>
jest.unstable_mockModule('y-websocket', () => ({ WebsocketProvider: FakeProvider }))
const core = await import('@cloudillo/core')
jest.unstable_mockModule('@cloudillo/core', () => ({ ...core, getAppBus: () => currentBus }))
const { docSync, openYDoc } = await import('../crdt.js')

interface Tab {
	bus: ReturnType<typeof openBus>
	doc: Y.Doc
	provider: FakeProvider
	persistence: { compact(): Promise<void>; destroy(): Promise<void> }
	/** Its app lets the user edit: the document is complete */
	ready: boolean
	/** The document is closed, but the frame is not gone yet */
	closed: boolean
}
let tabs: Tab[]
let nextClient: number

async function openTab(offline: boolean): Promise<void> {
	const bus = openBus()
	currentBus = bus
	// Without its first read a document does not open at all
	failNext = false
	if (offline) bus.accessToken = undefined
	const doc = new Y.Doc()
	doc.clientID = ++nextClient
	const opening = openYDoc(doc, 'host.example:f1')
	// The client id, the read, and the pause after it
	for (let i = 0; i < 3; i++) await settleRequests()
	const opened = await opening
	const provider = opened.provider as unknown as FakeProvider
	const tab: Tab = {
		bus,
		doc,
		provider,
		persistence: opened.persistence as unknown as Tab['persistence'],
		ready: opened.offlineCached,
		closed: false
	}
	provider.once('sync', () => {
		tab.ready = true
	})
	tabs.push(tab)
	// The token comes with the connection
	bus.accessToken = provider.opts.params.token = 't'
	if (!opened.offlineCached) provider.connect()
}

const tick = () => jest.advanceTimersByTimeAsync(1)

async function settleRequests() {
	await tick()
	while (requests.length) {
		requests.shift()?.()
		await tick()
	}
}

const syncState = (tab: Tab) => docSync(tab.provider as unknown as WebsocketProvider).getSyncState()

const atRisk = (tab: Tab) => syncState(tab).pending && !syncState(tab).safeOnDevice

/** The tab is gone, with its memory */
function kill(tab: Tab) {
	tab.bus.alive = false
	// What it has sent may still arrive
	const sent = tab.provider.up
	tabs = tabs.filter((t) => t !== tab)
	tab.provider.wsconnected = false
	return sent
}

/** Every edit made, without those lost with a tab that had warned */
let edits: Set<string>

/** The edits that break the rule */
function unaccounted(): string[] {
	const stored = server.getMap('m')
	const cached = new Set([...log.values()].flatMap(keysIn))
	const marked = new Set([...marks.values()].flat())
	const warned = new Set(
		tabs
			.filter((t) => !t.closed && atRisk(t))
			.flatMap((t) => keysIn(Y.encodeStateAsUpdate(t.doc)))
	)
	return [...edits].filter(
		(key) => !stored.has(key) && !(cached.has(key) && marked.has(key)) && !warned.has(key)
	)
}

/** Run `end`, which closes `tab`. If edits were at risk, the user was asked and left anyway. */
function leave(tab: Tab, end: () => void) {
	const asked = !tab.closed && atRisk(tab)
	const held = keysIn(Y.encodeStateAsUpdate(tab.doc))
	end()
	if (!asked) return
	for (const key of unaccounted()) if (held.includes(key)) edits.delete(key)
}

/** Same numbers for the same seed (mulberry32) */
function random(seed: number): (below: number) => number {
	let a = seed
	return (below) => {
		a = (a + 0x6d2b79f5) | 0
		let t = Math.imul(a ^ (a >>> 15), 1 | a)
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
		return ((t ^ (t >>> 14)) >>> 0) % below
	}
}

beforeAll(() => {
	jest.useFakeTimers()
	jest.spyOn(console, 'log').mockImplementation(() => {})
	// The refused requests
	jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterAll(() => {
	jest.restoreAllMocks()
	jest.useRealTimers()
})

/** One random run; returns the steps taken, and what broke the rule */
async function run(seed: number): Promise<{ steps: string[]; broken: string[]; waiting: boolean }> {
	const rnd = random(seed)
	const steps: string[] = []
	server = new Y.Doc()
	log = new Map()
	marks = new Map()
	requests = []
	nextRow = 0
	nextClient = 0
	failNext = false
	tabs = []
	edits = new Set()
	jest.clearAllTimers()

	const actions: [name: string, weight: number, act: (tab: Tab) => unknown][] = [
		[
			'edit',
			8,
			(tab) => {
				if (!tab.ready) return
				const key = `k${edits.size + 1}-${tab.doc.clientID}`
				edits.add(key)
				tab.doc.getMap('m').set(key, 1)
			}
		],
		[
			'send',
			8,
			(tab) => {
				const data = tab.provider.up.shift()
				if (data) serverReceive(tab, data)
			}
		],
		[
			'receive',
			10,
			(tab) => {
				const data = tab.provider.dead ? undefined : tab.provider.down.shift()
				if (data) tab.provider.receive(data)
			}
		],
		['cache', 10, () => requests.shift()?.()],
		['drop', 2, (tab) => tab.provider.disconnect()],
		[
			'dead link',
			1,
			(tab) => {
				tab.provider.dead = tab.provider.wsconnected
				tab.provider.up = []
			}
		],
		['connect', 4, (tab) => tab.provider.connect()],
		['compact', 2, (tab) => void tab.persistence.compact()],
		['wait', 2, () => jest.advanceTimersByTimeAsync(PROBE_AFTER_MS)],
		[
			'refused request',
			1,
			() => {
				failNext = true
			}
		],
		[
			'close',
			1,
			(tab) =>
				leave(tab, () => {
					// As `useCloudilloEditor` does
					void tab.persistence.destroy()
					tab.provider.destroy()
					tab.ready = false
					tab.closed = true
					tab.provider.shouldConnect = false
				})
		],
		[
			'kill',
			1,
			(tab) =>
				leave(tab, () => {
					const sent = kill(tab)
					if (rnd(2)) for (const data of sent) serverReceive(tab, data)
				})
		]
	]
	const total = actions.reduce((sum, [, weight]) => sum + weight, 0)

	for (let i = 0; i < STEPS; i++) {
		if (tabs.length < 2) {
			const offline = rnd(3) === 0
			steps.push(offline ? 'open offline' : 'open')
			await openTab(offline)
		}
		const which = rnd(tabs.length)
		let pick = rnd(total)
		const [name, , act] = actions.find(([, weight]) => {
			pick -= weight
			return pick < 0
		}) as (typeof actions)[number]
		steps.push(`${name} ${tabs[which].doc.clientID}`)
		await act(tabs[which])
		await tick()
		const broken = unaccounted()
		if (broken.length) return { steps, broken, waiting: false }
	}

	// Everything works again, and somebody opens the document
	failNext = false
	steps.push('all work again')
	for (const { provider } of tabs) provider.disconnect()
	await settleRequests()
	await openTab(false)
	for (let round = 0; round < 6; round++) {
		for (const tab of tabs) tab.provider.connect()
		for (let busy = true; busy; ) {
			busy = requests.length > 0
			await settleRequests()
			for (const tab of [...tabs]) {
				const { up, down } = tab.provider
				busy ||= up.length + down.length > 0
				for (const data of up.splice(0)) serverReceive(tab, data)
				for (const data of down.splice(0)) tab.provider.receive(data)
			}
		}
		await jest.advanceTimersByTimeAsync(PROBE_AFTER_MS)
	}
	const missing = [...edits].filter((key) => !server.getMap('m').has(key))
	// An edit made after a lost one of the same tab: it can never be shown, so its mark stays
	const waiting = tabs.some(({ doc }) => !!doc.store.pendingStructs)
	const broken = waiting ? [] : [...missing, ...marks.keys()]
	return { steps, broken, waiting }
}

it(`no edit is lost unnoticed, and no mark stays (${SEEDS} random runs)`, async () => {
	let complete = 0
	for (let seed = 1; seed <= SEEDS; seed++) {
		const { steps, broken, waiting } = await run(seed)
		if (broken.length) {
			throw new Error(`seed ${seed}: ${broken.join(', ')}\n${steps.join('\n')}`)
		}
		if (!waiting && edits.size) complete++
	}
	// Else the check at the end of a run proves little
	expect(complete).toBeGreaterThan(SEEDS * 0.7)
}, 120_000)

// vim: ts=4
