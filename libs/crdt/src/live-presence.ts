// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { Awareness } from 'y-protocols/awareness'

export interface LivePresence {
	/** Set fields of the local state: at once when idle, else merged into the next send */
	publish(patch: Record<string, unknown>): void
	/** Remove fields at once, along with their waiting values */
	clear(...fields: string[]): void
	/** Drop what is waiting and stop the timer; does not clear what was already sent */
	dispose(): void
}

/**
 * Throttled live previews (cursor, drag ghosts) over awareness. All fields share one timer, because
 * awareness sends the whole state on every change.
 */
export function createLivePresence(awareness: Awareness, ms = 50): LivePresence {
	let waiting: Record<string, unknown> = {}
	let timer: ReturnType<typeof setTimeout> | undefined

	const send = (patch: Record<string, unknown>) => {
		const current = awareness.getLocalState()
		// null: we went offline or were destroyed, and a late send must not bring us back
		if (current) awareness.setLocalState({ ...current, ...patch })
	}

	const sendAndWait = (patch: Record<string, unknown>) => {
		timer = setTimeout(() => {
			timer = undefined
			if (Object.keys(waiting).length === 0) return
			const next = waiting
			waiting = {}
			sendAndWait(next)
		}, ms)
		send(patch)
	}

	return {
		publish(patch) {
			if (timer === undefined) sendAndWait(patch)
			else Object.assign(waiting, patch)
		},
		clear(...fields) {
			for (const field of fields) delete waiting[field]
			const current = awareness.getLocalState()
			if (!current || fields.every((field) => current[field] === undefined)) return
			send(Object.fromEntries(fields.map((field) => [field, undefined])))
		},
		dispose() {
			clearTimeout(timer)
			timer = undefined
			waiting = {}
		}
	}
}

// vim: ts=4
