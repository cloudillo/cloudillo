// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** When the cache counts as holding unsynced edits: losing that flag loses the edits at logout. */

import type { AppMessageBus } from '@cloudillo/core'
import * as Y from 'yjs'

import { CrdtPersistence } from '../crdt-persistence.js'

/** An open document, and the flags its cache calls carried */
function open(canWrite: boolean) {
	/** `clearDirty` of each compact */
	const cleared: boolean[] = []
	/** `offline` of each appended update */
	const offline: boolean[] = []
	const bus = {
		crdtCacheRead: async () => [],
		crdtCacheCompact: async (_id: string, _state: Uint8Array, clearDirty?: boolean) => {
			cleared.push(!!clearDirty)
		},
		crdtCacheAppend: async (...args: unknown[]) => {
			offline.push(!!args[4])
		}
	} as unknown as AppMessageBus
	const yDoc = new Y.Doc()
	const persistence = new CrdtPersistence(bus, 'host.example:f1', yDoc, canWrite)
	const update = () => yDoc.getMap('m').set('a', 1)
	return { persistence, update, cleared, offline }
}

it.each([true, false])('a sync clears the flag only for a writer (%s)', (canWrite) => {
	const { persistence, cleared } = open(canWrite)
	persistence.markSynced()
	expect(cleared).toEqual([canWrite])
})

it.each([true, false])(
	'an update while disconnected is unsynced only for a writer (%s)',
	(canWrite) => {
		const { persistence, update, offline } = open(canWrite)
		persistence.markSynced()
		persistence.startPersisting()
		update()
		persistence.markDisconnected()
		update()
		expect(offline).toEqual([false, canWrite])
	}
)

it('starting offline keeps the flag until the sync', () => {
	const { persistence, cleared } = open(true)
	persistence.startPersisting()
	expect(cleared).toEqual([false])
	persistence.markSynced()
	expect(cleared).toEqual([false, true])
})

// vim: ts=4
