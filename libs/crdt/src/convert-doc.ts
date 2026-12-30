// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Conversion by swap: the converted document is built in memory from what the server has, and
 * takes the place of the old one in a single request. The server keeps the original.
 */

import {
	CLOSE_DENIED,
	CLOSE_IN_USE,
	CLOSE_LOCK_BUSY,
	errorMessage,
	randomId
} from '@cloudillo/core'
import { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

import { docEvents } from './crdt.js'

/**
 * `in-use`: other people have the document open, `force` disconnects them. `busy`: it is being
 * converted right now. `denied`: the user may not convert it, though they may be able to write it.
 * `check`: `check` found problems, listed in `details`. `failed`: any other failure that left the
 * document unchanged. `unknown`: it may have been converted; the page's provider reconnects, and
 * the document reopens by itself if it was.
 */
export type ConvertErrorReason = 'in-use' | 'busy' | 'denied' | 'check' | 'failed' | 'unknown'

export class ConvertError extends Error {
	override name = 'ConvertError'
	constructor(
		public reason: ConvertErrorReason,
		message: string,
		public details?: string[]
	) {
		super(message)
	}
}

export interface ConvertOptions {
	/** The page's connection from `openYDoc`; it is down during the conversion */
	provider: WebsocketProvider
	/** Fill the empty `target` from `src` and stamp its new schema; must not write to `src` */
	convert: (src: Y.Doc, target: Y.Doc) => { warnings: string[] }
	/** Compare the two; any returned line stops the conversion */
	check?: (src: Y.Doc, target: Y.Doc) => string[]
	/** Convert although other people have the document open */
	force?: boolean
}

/** HTTP statuses that settle the outcome; after any other one the document may be converted */
const POST_REASONS: Record<number, ConvertErrorReason> = {
	400: 'failed',
	401: 'failed',
	403: 'denied',
	404: 'failed',
	// The conversion lock was lost, or the document was already converted: by another request
	409: 'failed',
	411: 'failed',
	413: 'failed',
	429: 'busy',
	503: 'failed'
}

/** Why the lock connection was closed; `null` is a local close (y-websocket's watchdog) */
function closeError(event: CloseEvent | null): ConvertError {
	const text = event ? `${event.code} ${event.reason}`.trim() : 'no answer'
	const message = `Conversion lock closed: ${text}`
	if (event?.code === CLOSE_IN_USE) return new ConvertError('in-use', message)
	if (event?.code === CLOSE_LOCK_BUSY) return new ConvertError('busy', message)
	if (event?.code === CLOSE_DENIED) return new ConvertError('denied', message)
	return new ConvertError('failed', message)
}

/** Send the converted document; resolves once the server has exchanged it */
async function postConverted(
	provider: WebsocketProvider,
	nonce: string,
	state: Uint8Array
): Promise<void> {
	// `wss://<host>/ws/crdt` and `https://<host>/api` are the same instance
	const url = new URL(
		`/api/files/${provider.roomname}/convert`,
		provider.serverUrl.replace(/^ws/, 'http')
	)
	url.search = new URLSearchParams({ mode: 'write', convert: nonce }).toString()
	let res: Response
	try {
		res = await fetch(url, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/octet-stream',
				Authorization: `Bearer ${provider.params.token}`
			},
			body: state as BodyInit
		})
	} catch (err) {
		throw new ConvertError('unknown', errorMessage(err))
	}
	if (!res.ok) {
		const reason = POST_REASONS[res.status] ?? 'unknown'
		throw new ConvertError(reason, `Convert request failed: HTTP ${res.status}`)
	}
}

/** Lock the document, convert what the server has, and send the result */
async function convertLocked(opts: ConvertOptions): Promise<string[]> {
	const { provider, convert, check, force } = opts
	const nonce = randomId(16)
	const src = new Y.Doc()
	const target = new Y.Doc()
	// Its awareness state stays set, unlike in `waitStoredOnServer`: y-websocket drops a
	// connection that looks silent, and with it the lock
	const lock = new WebsocketProvider(provider.serverUrl, provider.roomname, src, {
		params: {
			...provider.params,
			epoch: 'new',
			convert: nonce,
			...(force ? { force: '1' } : {})
		},
		disableBc: true
	})
	let closed: ConvertError | undefined
	try {
		await new Promise<void>((resolve, reject) => {
			lock.on('sync', (synced: boolean) => {
				if (synced) resolve()
			})
			lock.on('connection-close', (event: CloseEvent | null) => {
				// Never reconnect: a lock taken again would hide edits made in between
				lock.shouldConnect = false
				closed ??= closeError(event)
				reject(closed)
			})
		})
		const { warnings } = convert(src, target)
		target.getMap('m').set('epoch', randomId())
		const details = check?.(src, target) ?? []
		if (details.length) {
			throw new ConvertError('check', 'The converted document failed its check', details)
		}
		const state = Y.encodeStateAsUpdate(target)
		if (closed) throw closed
		// From here on only the HTTP result counts: the server closes the lock connection once the
		// document is replaced, maybe before its answer arrives
		await postConverted(provider, nonce, state)
		return warnings
	} catch (err) {
		throw err instanceof ConvertError ? err : new ConvertError('failed', errorMessage(err))
	} finally {
		lock.destroy()
		src.destroy()
		target.destroy()
	}
}

/**
 * Convert the document by swap. Works on what the server has, so edits not yet sent are lost.
 *
 * On success the local copy is dropped and the shell is told to reopen the document (4410), except
 * in a headless migration, where the caller answers with `bus.answerMigrate`. On failure it
 * rejects with a `ConvertError` and the page's provider reconnects.
 */
export async function convertDocument(opts: ConvertOptions): Promise<{ warnings: string[] }> {
	const { provider } = opts
	// Before the params are read: this also refreshes their token
	provider.disconnect()
	let warnings: string[]
	try {
		warnings = await convertLocked(opts)
	} catch (err) {
		provider.connect()
		throw err
	}

	// The same teardown as a 4410; a token refresh may have reconnected the provider meanwhile
	await docEvents(provider).markReplaced('document replaced')
	return { warnings }
}

// vim: ts=4
