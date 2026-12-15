// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type ApiClient, FetchError } from '@cloudillo/core'
import type { ActionView } from '@cloudillo/types'

/**
 * List a profile's wall: through `remote` (the profile's node), else `own` (its copies).
 * `decideApi` is the client held posts may be decided through: the wall's own node only, and
 * only when authenticated there (`remoteAuthed`), so null for an anonymous remote listing or
 * when someone else's wall fell back to `own`.
 */
export async function loadWall(
	remote: ApiClient | null,
	own: ApiClient,
	idTag: string,
	remoteAuthed: boolean
): Promise<{ actions: ActionView[]; decideApi: ApiClient | null }> {
	const list = (c: ApiClient) => c.actions.list({ type: 'POST', audienceIdTag: idTag })
	if (remote) {
		try {
			return { actions: await list(remote), decideApi: remoteAuthed ? remote : null }
		} catch (err) {
			console.warn('[ProfileFeed] wall load failed', idTag, err)
		}
	}
	try {
		return { actions: await list(own), decideApi: remote ? null : own }
	} catch (err) {
		console.warn('[ProfileFeed] wall load failed', idTag, err)
		return { actions: [], decideApi: null }
	}
}

/** `.catch` handler: on a 401 (stale wall token) call `reload`, then rethrow. */
export function reloadOn401(reload: () => void) {
	return (e: unknown): never => {
		if (e instanceof FetchError && e.httpStatus === 401) reload()
		throw e
	}
}

// vim: ts=4
