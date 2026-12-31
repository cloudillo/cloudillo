// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Close codes that end a CRDT or an RTDB connection. CRDT apps report theirs to the shell via
 * `notifyError`; those of RTDB ones reach the document bar through `SyncState.closeCode`.
 * 4401/4403/4404/4410/4414/4423-4425/4503 come from the server; 4422, 4413 and 4429 are raised by
 * the client. Those three are a public contract (`@cloudillo/react` `CloseCodeError` renders them
 * via `closeCodeError`), so do not renumber them.
 * 4423-4425 and 4503 never reach `notifyError`: the conversion and the provider handle them.
 * 4425 (conversion lock lost, it was held for too long) has no constant: like any code without a
 * case of its own, it ends the conversion as `failed`.
 */

/** The server, or the large-update POST, refused the update as malformed. */
export const CLOSE_UPDATE_REFUSED = 4422
/** Token rejected and could not be refreshed. */
export const CLOSE_UNAUTHORIZED = 4401
/** Access denied. */
export const CLOSE_DENIED = 4403
/** Document not found. */
export const CLOSE_NOT_FOUND = 4404
/** The document's content was replaced (converted or restored); the local copy is obsolete. */
export const CLOSE_REPLACED = 4410
/** An update the server refused as too large. */
export const CLOSE_TOO_LARGE = 4413
/** The storage quota is full, so the server creates no new app store. */
export const CLOSE_QUOTA = 4414
/** Conversion lock refused: other people have the document open; `force` overrides it. */
export const CLOSE_IN_USE = 4423
/** Conversion lock refused: another conversion holds it; `force` does not help. */
export const CLOSE_LOCK_BUSY = 4424
/** The large-update POST kept failing transiently; a reload resyncs and resends. */
export const CLOSE_UPDATE_UNSENT = 4429
/** The document is being converted; reconnect until it is done. */
export const CLOSE_CONVERTING = 4503

/** A document replaced again this soon after its frame or embed was reloaded for that shows the
 *  error instead, so a reload can never loop. */
export const REPLACED_RELOAD_GUARD_MS = 30000

/** Whether a frame or embed may reload for a replaced document now. Each `true` counts as a reload,
 *  so ask last. Keep one guard per component. */
export function createReloadGuard(): () => boolean {
	let last = Number.NEGATIVE_INFINITY
	return () => {
		const now = Date.now()
		if (now - last < REPLACED_RELOAD_GUARD_MS) return false
		last = now
		return true
	}
}

/** English title (an i18n key) for a stopped connection, and whether a reload can help. */
export function closeCodeError(
	code: number | undefined,
	fallback = 'Connection error'
): { title: string; retry: boolean } {
	switch (code) {
		case CLOSE_UNAUTHORIZED:
			return { title: 'Your session has expired', retry: true }
		case CLOSE_DENIED:
			return { title: 'You no longer have access', retry: true }
		case CLOSE_NOT_FOUND:
			return { title: 'Document not found', retry: true }
		case CLOSE_TOO_LARGE:
			return { title: 'Document too large to sync', retry: false }
		case CLOSE_QUOTA:
			return { title: 'Storage is full', retry: true }
		// A reload resends the same refused update
		case CLOSE_UPDATE_REFUSED:
			return { title: "Couldn't save your changes", retry: false }
		case CLOSE_UPDATE_UNSENT:
			return { title: "Couldn't save your changes", retry: true }
		case CLOSE_REPLACED:
			return { title: 'Document was replaced', retry: true }
		default:
			return { title: fallback, retry: true }
	}
}

// vim: ts=4
