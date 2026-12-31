// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

import { type DirtyDocSummary, listDirtyDocs } from '../auth/wipe-local-data.js'
import { onDirtyDocsChange } from '../message-bus/handlers/crdt.js'
import { useWsBusState } from '../ws-bus.js'

export interface ShellSyncState {
	/** The shell's own server link; always `false` for a guest */
	connected: boolean
	/** Cached documents with edits the server has not received */
	dirtyDocs: DirtyDocSummary[]
}

// One list for every hook: reading it scans the whole cache
let dirtyDocs: DirtyDocSummary[] = []
let latest = 0
let queued = false
const subscribers = new Set<() => void>()
let detach = () => {}

/** Calls of the same tick share one read */
function refresh(): void {
	if (queued) return
	queued = true
	queueMicrotask(() => {
		queued = false
		void read()
	})
}

async function read(): Promise<void> {
	if (!subscribers.size) return
	const run = ++latest
	let docs: DirtyDocSummary[]
	try {
		docs = await listDirtyDocs()
	} catch (err) {
		console.warn('[Sync] Could not list the unsynced documents:', err)
		return
	}
	// A slower, older read must not win
	if (run !== latest) return
	if (!dirtyDocs.length && !docs.length) return
	dirtyDocs = docs
	for (const cb of [...subscribers]) cb()
}

function subscribe(cb: () => void): () => void {
	if (!subscribers.size) {
		// Another tab may have synced meanwhile, which this page is not told
		const onVisible = () => {
			if (document.visibilityState === 'visible') refresh()
		}
		const unsubscribe = onDirtyDocsChange(refresh)
		document.addEventListener('visibilitychange', onVisible)
		detach = () => {
			unsubscribe()
			document.removeEventListener('visibilitychange', onVisible)
		}
	}
	subscribers.add(cb)
	return () => {
		subscribers.delete(cb)
		if (subscribers.size) return
		detach()
		// Nothing may survive a sign-out, not even a read under way
		latest++
		dirtyDocs = []
	}
}

const getDirtyDocs = () => dirtyDocs

export function useShellSyncState(): ShellSyncState {
	const [{ connected }] = useWsBusState()
	const docs = React.useSyncExternalStore(subscribe, getDirtyDocs)

	// Again on connect: before login the cached file names cannot be read
	React.useEffect(refresh, [connected])

	return { connected, dirtyDocs: docs }
}

// vim: ts=4
