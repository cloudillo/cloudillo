// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as decoding from 'lib0/decoding'
import { messageYjsSyncStep2, messageYjsUpdate } from 'y-protocols/sync'
import type { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

/** y-websocket's message type for the sync protocol */
export const MESSAGE_SYNC = 0

/** Is told of the sync messages from the server before they are handled */
export interface SyncObserver {
	/** `update`: as sent, with the parts the document already has */
	onUpdate(update: Uint8Array): void
	onSyncStep2(): void
}

/**
 * Drop what the document already has from incoming updates. The server echoes each update to its
 * sender, and Yjs (13.6.33) splits stored items at an echoed item's origin before it sees that the
 * item is known. Split items that were redone never merge again, and a later undo then restores
 * only the first piece of the text.
 */
export function skipKnownUpdates(provider: WebsocketProvider, observer?: SyncObserver): void {
	// The array is the provider's own copy
	const original = provider.messageHandlers[MESSAGE_SYNC]
	provider.messageHandlers[MESSAGE_SYNC] = (encoder, decoder, ...rest) => {
		const start = decoder.pos
		const type = decoding.readVarUint(decoder)
		if (type !== messageYjsUpdate) {
			decoder.pos = start
			// Before the handler, which emits `sync` for the first one
			if (type === messageYjsSyncStep2) observer?.onSyncStep2()
			original(encoder, decoder, ...rest)
			return
		}
		try {
			const update = decoding.readVarUint8Array(decoder)
			observer?.onUpdate(update)
			const { doc } = provider
			// The provider as origin: otherwise y-websocket would send the update back
			Y.applyUpdate(doc, Y.diffUpdate(update, Y.encodeStateVector(doc)), provider)
		} catch (error) {
			// As y-protocols does: this also catches what the document's event handlers throw
			console.error('Caught error while handling a Yjs update', error)
		}
	}
}

// vim: ts=4
