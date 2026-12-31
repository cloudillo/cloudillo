// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** "Saved" must be true: an edit is pending until the server's echo, probe answer or 2xx */

import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as sync from 'y-protocols/sync'
import type { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

import { skipKnownUpdates } from '../skip-known-updates.js'
import { PROBE_AFTER_MS, SyncTracker } from '../sync-tracker.js'

// No `@jest/globals` here: this package does not depend on it, and ESM has no `jest` global
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

type Listener = (arg: unknown) => void

function setup({ canWrite = true, loadedDirty = false, token = true, saves = true } = {}) {
	const doc = new Y.Doc()
	const listeners: [string, Listener][] = []
	const emit = (type: string, arg: unknown) => {
		for (const [t, cb] of listeners) if (t === type) cb(arg)
	}
	const probes = jest.fn()
	const provider = {
		doc,
		wsconnected: false,
		ws: { readyState: 1, OPEN: 1, send: probes },
		messageHandlers: [() => {}],
		on: (type: string, cb: Listener) => listeners.push([type, cb])
	}
	const persistence = {
		loadedDirty,
		markConfirmed: jest.fn(async () => {}),
		saveUnconfirmed: jest.fn(async (_updates: Uint8Array[]) => saves)
	}
	const updates: Uint8Array[] = []
	doc.on('update', (update: Uint8Array) => updates.push(update))
	const tracker = new SyncTracker(provider as unknown as WebsocketProvider, {
		canWrite,
		storesEdits: () => token,
		persistence
	})
	skipKnownUpdates(provider as unknown as WebsocketProvider, tracker)
	const receive = (write: (encoder: encoding.Encoder) => void) => {
		const message = encoding.createEncoder()
		write(message)
		const decoder = decoding.createDecoder(encoding.toUint8Array(message))
		const handler = provider.messageHandlers[0] as unknown as (...args: unknown[]) => void
		handler(encoding.createEncoder(), decoder, provider, true, 0)
	}
	return {
		doc,
		tracker,
		persistence,
		probes,
		updates,
		/** The server sends the update back */
		echo: (update: Uint8Array) => receive((e) => sync.writeUpdate(e, update)),
		/** The answer to a SyncStep1 */
		answer: () => receive((e) => sync.writeSyncStep2(e, new Y.Doc())),
		setReadyState: (state: number) => {
			provider.ws.readyState = state
		},
		edit: (key: string) => doc.getMap('m').set(key, 1),
		open: () => {
			provider.wsconnected = true
			emit('status', { status: 'connected' })
		},
		synced: () => emit('sync', true),
		drop: () => {
			provider.wsconnected = false
			emit('sync', false)
			emit('status', { status: 'disconnected' })
		},
		pending: () => tracker.getSyncState().pending
	}
}

function online(opts?: Parameters<typeof setup>[0]) {
	const t = setup(opts)
	t.open()
	t.answer()
	t.synced()
	return t
}

beforeEach(() => jest.useFakeTimers())
afterEach(() => jest.useRealTimers())

it('an echo confirms the edit and those before it, but not later ones', () => {
	const t = online()
	for (const key of ['a', 'b', 'c']) t.edit(key)
	expect(t.pending()).toBe(true)
	t.echo(t.updates[1])
	expect(t.pending()).toBe(true)
	t.echo(t.updates[2])
	expect(t.pending()).toBe(false)
	expect(t.persistence.markConfirmed).toHaveBeenCalled()
	jest.advanceTimersByTime(2 * PROBE_AFTER_MS)
	expect(t.probes).not.toHaveBeenCalled()
})

it('the update of someone else confirms nothing', () => {
	const t = online()
	t.edit('a')
	const peer = new Y.Doc()
	peer.getMap('m').set('b', 1)
	t.echo(Y.encodeStateAsUpdate(peer))
	expect(t.pending()).toBe(true)
})

it('a deletion, which a peer can make too, confirms only itself', () => {
	const t = online()
	t.edit('old')
	t.echo(t.updates[0])
	t.edit('a')
	t.doc.getMap('m').delete('old')
	t.echo(t.updates[2])
	expect(t.pending()).toBe(true)
	t.echo(t.updates[1])
	expect(t.pending()).toBe(false)
})

it('an edit without an echo needs a probe, whose answer does not cover later edits', () => {
	const t = online()
	t.edit('a')
	jest.advanceTimersByTime(PROBE_AFTER_MS - 1)
	t.answer()
	expect(t.pending()).toBe(true)
	jest.advanceTimersByTime(1)
	expect(t.probes).toHaveBeenCalledTimes(1)
	t.edit('b')
	t.answer()
	expect(t.pending()).toBe(true)
	jest.advanceTimersByTime(PROBE_AFTER_MS)
	expect(t.probes).toHaveBeenCalledTimes(2)
	t.answer()
	expect(t.pending()).toBe(false)
})

it('does not take the handshake for the answer to a probe', () => {
	const t = setup()
	t.open()
	t.edit('a')
	jest.advanceTimersByTime(2 * PROBE_AFTER_MS)
	t.answer()
	expect(t.pending()).toBe(true)
	t.synced()
	jest.advanceTimersByTime(PROBE_AFTER_MS)
	t.answer()
	expect(t.pending()).toBe(false)
})

it('a drop saves what the cache does not have; only the probe after the sync confirms the edits', async () => {
	const t = online()
	t.edit('a')
	t.edit('b')
	t.tracker.markSafe(t.updates[0])
	expect(t.tracker.getSyncState().safeOnDevice).toBe(false)
	t.drop()
	// The first one is in the cache, with its mark
	expect(t.persistence.saveUnconfirmed.mock.calls).toEqual([[[t.updates[1]]]])
	await jest.advanceTimersByTimeAsync(0)
	expect(t.tracker.getSyncState()).toMatchObject({
		connected: false,
		pending: true,
		safeOnDevice: true
	})
	t.persistence.markConfirmed.mockClear()

	t.open()
	t.edit('c')
	t.answer()
	t.synced()
	// The server has this one, but the echo says nothing of the edits in the handshake
	t.echo(t.updates[2])
	expect(t.pending()).toBe(true)
	expect(t.persistence.markConfirmed).not.toHaveBeenCalled()
	expect(t.probes).toHaveBeenCalledTimes(1)
	t.answer()
	expect(t.pending()).toBe(false)
	expect(t.persistence.markConfirmed).toHaveBeenCalled()
})

it('an edit on a closing socket stays pending after the drop, though the cache has it', () => {
	const t = online()
	t.setReadyState(2)
	t.edit('a')
	t.tracker.markSafe(t.updates[0])
	t.drop()
	expect(t.persistence.saveUnconfirmed).not.toHaveBeenCalled()
	expect(t.pending()).toBe(true)
})

it('cached updates that nobody sent are confirmed only after the next handshake', () => {
	const t = online()
	expect(t.tracker.confirmed).toBe(true)
	t.tracker.markUnsent()
	expect(t.tracker.confirmed).toBe(false)
	t.edit('a')
	t.echo(t.updates[0])
	expect(t.tracker.confirmed).toBe(false)
	expect(t.persistence.markConfirmed).toHaveBeenCalledTimes(1)
	t.drop()
	t.open()
	t.answer()
	t.synced()
	expect(t.tracker.confirmed).toBe(false)
	t.answer()
	expect(t.tracker.confirmed).toBe(true)

	// Without a connection the next handshake is still to come
	t.drop()
	t.tracker.markUnsent()
	t.open()
	t.answer()
	t.synced()
	expect(t.tracker.confirmed).toBe(false)
	t.answer()
	expect(t.tracker.confirmed).toBe(true)
})

it('is not safe when the cache did not take the edits', async () => {
	const t = online({ saves: false })
	t.edit('a')
	t.drop()
	t.edit('b')
	t.tracker.markSafe(t.updates[1])
	await jest.advanceTimersByTimeAsync(0)
	expect(t.tracker.getSyncState()).toMatchObject({ pending: true, safeOnDevice: false })
})

it('edits of a dirty cache are pending and safe until a probe is answered', () => {
	const t = setup({ loadedDirty: true })
	expect(t.tracker.getSyncState()).toEqual({
		connected: false,
		pending: true,
		safeOnDevice: true,
		lastSyncedAt: undefined
	})
	t.open()
	t.answer()
	t.synced()
	expect(t.pending()).toBe(true)
	t.answer()
	expect(t.pending()).toBe(false)
})

it('a connection without a token, which the server opens read-only, confirms nothing', () => {
	const t = online({ loadedDirty: true, token: false })
	t.edit('a')
	jest.advanceTimersByTime(2 * PROBE_AFTER_MS)
	t.answer()
	expect(t.probes).not.toHaveBeenCalled()
	expect(t.pending()).toBe(true)
})

it('a reader never has pending edits', () => {
	const t = setup({ canWrite: false, loadedDirty: true })
	t.edit('a')
	expect(t.pending()).toBe(false)
	t.open()
	t.synced()
	t.edit('b')
	t.drop()
	expect(t.pending()).toBe(false)
	expect(t.persistence.saveUnconfirmed).not.toHaveBeenCalled()
})

describe('a large update sent as a POST', () => {
	it('stays pending until the 2xx, whatever the socket says', () => {
		const t = online()
		// As y-websocket does: the POST starts before the tracker sees the update
		t.tracker.onPost(1)
		t.edit('big')
		t.edit('small')
		t.echo(t.updates[1])
		jest.advanceTimersByTime(2 * PROBE_AFTER_MS)
		t.answer()
		expect(t.probes).not.toHaveBeenCalled()
		expect(t.pending()).toBe(true)
		t.tracker.onPost(0)
		t.answer()
		expect(t.pending()).toBe(false)
	})

	it('is cached again when the connection drops first', () => {
		const t = online()
		t.tracker.onPost(1)
		t.edit('big')
		t.edit('small')
		t.echo(t.updates[1])
		t.drop()
		expect(t.persistence.saveUnconfirmed).toHaveBeenCalledWith([t.updates[0]])
		expect(t.pending()).toBe(true)
	})

	it('stays pending after a drop though it was the handshake', () => {
		const t = online()
		t.tracker.onPost(1)
		t.drop()
		expect(t.pending()).toBe(true)
	})
})

it('tells when the oldest unconfirmed edit was made, unless that is not known', () => {
	const t = online()
	const since = () => t.tracker.getSyncState().pendingSince
	expect(since()).toBeUndefined()
	const start = Date.now()
	t.edit('a')
	jest.advanceTimersByTime(1000)
	t.edit('b')
	expect(since()).toBe(start)
	t.echo(t.updates[0])
	expect(since()).toBe(start + 1000)
	t.tracker.onPost(1)
	expect(since()).toBeUndefined()
	t.tracker.onPost(0)
	expect(since()).toBe(start + 1000)
	t.drop()
	expect(t.pending()).toBe(true)
	expect(since()).toBeUndefined()
})

it('gives the same state object until something changes, and then tells', () => {
	const t = online()
	const changed = jest.fn()
	const off = t.tracker.onSyncChange(changed)
	const saved = t.tracker.getSyncState()
	expect(saved.lastSyncedAt).toBe(Date.now())
	t.echo(Y.encodeStateAsUpdate(new Y.Doc()))
	expect(t.tracker.getSyncState()).toBe(saved)
	t.edit('a')
	const pending = t.tracker.getSyncState()
	t.edit('b')
	expect(t.tracker.getSyncState()).toBe(pending)
	expect(changed).toHaveBeenCalledTimes(1)
	off()
	t.echo(t.updates[1])
	expect(changed).toHaveBeenCalledTimes(1)
})

// vim: ts=4
