// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The server's echo of our own typing must not break undo */

import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as sync from 'y-protocols/sync'
import type { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

import { skipKnownUpdates } from '../skip-known-updates.js'

// No `@jest/globals` here: this package does not depend on it, and ESM has no `jest` global
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

/** What `skipKnownUpdates` needs of a provider; `receive` delivers one sync message */
function setup(doc: Y.Doc) {
	const original = jest.fn()
	const provider = { doc, messageHandlers: [original] } as unknown as WebsocketProvider
	skipKnownUpdates(provider)
	const receive = (write: (encoder: encoding.Encoder) => void) => {
		const message = encoding.createEncoder()
		write(message)
		const reply = encoding.createEncoder()
		const decoder = decoding.createDecoder(encoding.toUint8Array(message))
		provider.messageHandlers[0](reply, decoder, provider, true, 0)
		return { reply, decoder }
	}
	return { provider, original, receive }
}

/** Type, undo, redo, get the echoes, delete the text's entry, undo; returns the restored text */
function undoAfterEcho(deliver: (doc: Y.Doc, updates: Uint8Array[]) => void) {
	const doc = new Y.Doc()
	const map = doc.getMap<Y.Text>('rt')
	map.set('t', new Y.Text())
	const undo = new Y.UndoManager(map)
	const updates: Uint8Array[] = []
	doc.on('update', (update: Uint8Array) => updates.push(update))

	for (const [i, letter] of [...'Hello world'].entries()) map.get('t')?.insert(i, letter)
	undo.undo()
	undo.redo()
	expect(map.get('t')?.toString()).toBe('Hello world')
	deliver(doc, [...updates])
	undo.stopCapturing()
	map.delete('t')
	undo.undo()
	return map.get('t')?.toString()
}

describe('undo after the echo of redone text', () => {
	it('brings back the whole text', () => {
		const restored = undoAfterEcho((doc, updates) => {
			const { receive } = setup(doc)
			for (const update of updates) receive((e) => sync.writeUpdate(e, update))
		})
		expect(restored).toBe('Hello world')
	})

	// Fails when Yjs fixes this: `skipKnownUpdates` can go then
	it('loses text in plain Yjs', () => {
		const restored = undoAfterEcho((doc, updates) => {
			for (const update of updates) Y.applyUpdate(doc, update)
		})
		expect(restored).not.toBe('Hello world')
	})
})

it('applies new items and deletes, with the provider as origin and no reply', () => {
	const doc = new Y.Doc()
	doc.getText('t').insert(0, 'old')
	const peer = new Y.Doc()
	Y.applyUpdate(peer, Y.encodeStateAsUpdate(doc))
	peer.getText('t').delete(0, 3)
	peer.getText('t').insert(0, 'new')

	const { provider, original, receive } = setup(doc)
	const origins: unknown[] = []
	doc.on('update', (_update: Uint8Array, origin: unknown) => origins.push(origin))
	const { reply } = receive((e) => sync.writeUpdate(e, Y.encodeStateAsUpdate(peer)))
	expect(doc.getText('t').toString()).toBe('new')
	expect(origins).toEqual([provider])
	expect(encoding.length(reply)).toBe(0)
	expect(original).not.toHaveBeenCalled()
})

it('reports a broken update and goes on', () => {
	const error = jest.spyOn(console, 'error').mockImplementation(() => {})
	const { receive } = setup(new Y.Doc())
	receive((e) => sync.writeUpdate(e, new Uint8Array([9, 9, 9])))
	expect(error).toHaveBeenCalledTimes(1)
	error.mockRestore()
})

it.each<[string, (e: encoding.Encoder, doc: Y.Doc) => void]>([
	['1', sync.writeSyncStep1],
	['2', sync.writeSyncStep2]
])('leaves sync step %s to the original handler', (_name, write) => {
	const doc = new Y.Doc()
	const { provider, original, receive } = setup(doc)
	const { reply, decoder } = receive((e) => write(e, doc))
	expect(original).toHaveBeenCalledWith(reply, decoder, provider, true, 0)
	expect(decoder.pos).toBe(0)
})

// vim: ts=4
