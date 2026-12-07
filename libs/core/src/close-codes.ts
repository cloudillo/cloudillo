// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Close codes a CRDT connection stops on, reported to the shell via `notifyError`.
 * 4401/4403/4404 come from the server; 4422, 4413 and 4429 are raised by the client. Those
 * three are a public contract: `@cloudillo/react` `CloseCodeError` renders them via
 * `closeCodeError`, so do not renumber them.
 */

/** The server, or the large-update POST, refused the update as malformed. */
export const CLOSE_UPDATE_REFUSED = 4422
/** Token rejected and could not be refreshed. */
export const CLOSE_UNAUTHORIZED = 4401
/** Access denied. */
export const CLOSE_DENIED = 4403
/** Document not found. */
export const CLOSE_NOT_FOUND = 4404
/** An update the server refused as too large. */
export const CLOSE_TOO_LARGE = 4413
/** The large-update POST kept failing transiently; a reload resyncs and resends. */
export const CLOSE_UPDATE_UNSENT = 4429

/** English title (an i18n key) for a stopped CRDT connection, and whether a reload can help. */
export function closeCodeError(
	code: number | undefined,
	fallback = 'Connection error'
): { title: string; retry: boolean } {
	switch (code) {
		case CLOSE_UNAUTHORIZED:
		case CLOSE_DENIED:
			return { title: 'You no longer have access', retry: true }
		case CLOSE_NOT_FOUND:
			return { title: 'Document not found', retry: true }
		case CLOSE_TOO_LARGE:
			return { title: 'Document too large to sync', retry: false }
		// A reload resends the same refused update
		case CLOSE_UPDATE_REFUSED:
			return { title: "Couldn't save your changes", retry: false }
		case CLOSE_UPDATE_UNSENT:
			return { title: "Couldn't save your changes", retry: true }
		default:
			return { title: fallback, retry: true }
	}
}

// vim: ts=4
