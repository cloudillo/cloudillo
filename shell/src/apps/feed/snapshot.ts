// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ActionView } from '@cloudillo/types'

/**
 * The feed list as it was when FeedApp last unmounted, so Back from a document restores
 * the same posts and scroll position. One slot, and posts that arrived while away
 * show only after a refresh or via the "new posts" banner — a multi-key cache if needed.
 */
export interface FeedSnapshot {
	key: string
	posts: ActionView[]
	cursor: string | null
	hasMore: boolean
	scrollTop: number
	at: number
}

export const FEED_SNAPSHOT_TTL_MS = 15 * 60_000

let feedSnapshot: FeedSnapshot | undefined
let epoch = 0

export function getFeedSnapshot(): FeedSnapshot | undefined {
	return feedSnapshot
}

export function setFeedSnapshot(snap: FeedSnapshot | undefined) {
	feedSnapshot = snap
}

/**
 * Drops the kept feed list, so a later login never sees the previous user's posts. Also voids
 * the snapshots of already-mounted feeds: they compare `feedSnapshotEpoch()` before storing.
 */
export function clearFeedSnapshot() {
	feedSnapshot = undefined
	epoch++
}

export const feedSnapshotEpoch = () => epoch

/** The snapshot if it was taken for exactly this feed query and is still fresh. */
export function pickSnapshot(
	snap: FeedSnapshot | undefined,
	key: string,
	now: number
): FeedSnapshot | undefined {
	return snap?.key === key && now - snap.at < FEED_SNAPSHOT_TTL_MS ? snap : undefined
}

// vim: ts=4
