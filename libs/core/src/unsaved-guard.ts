// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppMessageBus } from './message-bus/app-bus.js'
import type { SyncSource } from './sync-state.js'

/** How long an edit may be at risk before the tab is flagged, or every save would flash the flag */
const UNSAVED_AFTER_MS = 2000

/**
 * Tells the shell (or the host of an embed) while edits of a document exist in this tab only, so
 * that it asks before the tab closes. Start it where the document is opened, not in a view: a view
 * can be missing. Returns the function that stops it and clears the flag.
 */
export function guardUnsaved(
	bus: Pick<AppMessageBus, 'setUnsaved'>,
	source: SyncSource
): () => void {
	const key = {}
	let timer: ReturnType<typeof setTimeout> | undefined
	/** When edits of unknown age were first seen at risk */
	let seen: number | undefined

	const check = () => {
		clearTimeout(timer)
		const { connected, pending, pendingSince, safeOnDevice } = source.getSyncState()
		const atRisk = pending && !safeOnDevice
		seen = atRisk && pendingSince === undefined ? (seen ?? Date.now()) : undefined
		// A dead socket still looks connected: there the age of the oldest edit decides
		const left = (pendingSince ?? seen ?? 0) + UNSAVED_AFTER_MS - Date.now()
		const unsaved = atRisk && (!connected || navigator.onLine === false || left <= 0)
		bus.setUnsaved(key, unsaved)
		if (atRisk && !unsaved) timer = setTimeout(check, left)
	}

	const unsubscribe = source.onSyncChange(check)
	window.addEventListener('online', check)
	window.addEventListener('offline', check)
	check()

	return () => {
		clearTimeout(timer)
		unsubscribe()
		window.removeEventListener('online', check)
		window.removeEventListener('offline', check)
		bus.setUnsaved(key, false)
	}
}

// vim: ts=4
