// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient } from '@cloudillo/core'
import { useAuth } from '@cloudillo/react'
import { useSetAtom } from 'jotai'
import * as React from 'react'

import { communitiesAtom, loadCommunityNotificationCounts } from './atoms.js'
import { useApiContext } from './hooks.js'
import type { CommunityRef } from './types'

/** The count client for `idTag`, or null: `/notifications/count` and `/seen` are leader-only. */
export async function leaderCountClient(
	idTag: string,
	getTokenFor: (idTag: string) => Promise<{ token: string; roles: string[] } | null>,
	getClientFor: (idTag: string, opts: { token: string }) => ApiClient | null
): Promise<ApiClient | null> {
	const tok = await getTokenFor(idTag)
	return tok?.roles.includes('leader') ? getClientFor(idTag, { token: tok.token }) : null
}

/**
 * Chip counts: each led community's `pending + unseen` from its own node, fetched when the
 * community set changes; entering one marks it seen first. A passive token read, so the
 * trust gate applies: only consented communities (and the active one) show counts.
 * No polling: add it if live chip counts matter.
 */
export function useCommunityNotificationCounts(
	communities: CommunityRef[],
	activeIdTag: string | undefined
) {
	const [auth] = useAuth()
	const setCommunities = useSetAtom(communitiesAtom)
	const { getTokenFor, getClientFor } = useApiContext()
	const countClient = React.useCallback(
		(idTag: string) => leaderCountClient(idTag, getTokenFor, getClientFor),
		[getTokenFor, getClientFor]
	)
	// Keyed on the idTag set, not the array: the loader's own write re-creates `communities`.
	const countKey = communities
		.filter((c) => !c.isPending)
		.map((c) => c.idTag)
		.join(',')
	const authIdTag = auth?.idTag
	React.useEffect(() => {
		if (!authIdTag || !countKey) return
		loadCommunityNotificationCounts(countKey.split(','), countClient, setCommunities)
	}, [authIdTag, countKey, countClient, setCommunities])
	// Mark seen once per entry, not again when the community set changes.
	const markedSeenRef = React.useRef<string | undefined>(undefined)
	React.useEffect(() => {
		// Leaving (to home or a non-counted context) re-arms it for the next entry.
		if (!activeIdTag || !countKey.split(',').includes(activeIdTag)) {
			markedSeenRef.current = undefined
			return
		}
		if (activeIdTag === markedSeenRef.current) return
		markedSeenRef.current = activeIdTag
		loadCommunityNotificationCounts([activeIdTag], countClient, setCommunities, {
			markSeen: true
		})
	}, [activeIdTag, countKey, countClient, setCommunities])
}

// vim: ts=4
