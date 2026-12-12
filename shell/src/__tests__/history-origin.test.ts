// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** A document's Close target (`originBefore`) and the feed's Back snapshot (`pickSnapshot`). */

import {
	clearFeedSnapshot,
	FEED_SNAPSHOT_TTL_MS,
	type FeedSnapshot,
	feedSnapshotEpoch,
	getFeedSnapshot,
	pickSnapshot,
	setFeedSnapshot
} from '../apps/feed/snapshot.js'
import { originBefore } from '../routes.js'

describe('originBefore', () => {
	it('is undefined with nothing before the current entry', () => {
		expect(originBefore(new Map(), 3)).toBeUndefined()
		expect(originBefore(new Map([[3, '/~/files']]), 3)).toBeUndefined()
	})

	it('Files → doc → Settings → Back: Close still returns to Files', () => {
		// idx 0 Files, 1 doc (not recorded), 2 Settings; Back lands on the doc at idx 1
		const origins = new Map([
			[0, '/~/files'],
			[2, '/~/settings']
		])
		expect(originBefore(origins, 1)).toEqual({ idx: 0, href: '/~/files' })
	})

	it('picks the closest earlier entry', () => {
		const origins = new Map([
			[0, '/~/files'],
			[4, '/~/feed'],
			[2, '/~/settings']
		])
		expect(originBefore(origins, 5)).toEqual({ idx: 4, href: '/~/feed' })
	})
})

describe('pickSnapshot', () => {
	const snap: FeedSnapshot = {
		key: 'alice.test|feed:alice.test|all',
		posts: [],
		cursor: null,
		hasMore: false,
		scrollTop: 0,
		at: 1000
	}

	it('returns a fresh snapshot for the same key', () => {
		expect(pickSnapshot(snap, snap.key, 1000 + FEED_SNAPSHOT_TTL_MS - 1)).toBe(snap)
	})

	it('refuses another query', () => {
		expect(pickSnapshot(snap, 'alice.test|feed:alice.test|public', 1000)).toBeUndefined()
	})

	it('refuses another user', () => {
		expect(pickSnapshot(snap, 'bob.test|feed:alice.test|all', 1000)).toBeUndefined()
	})

	it('refuses an expired snapshot', () => {
		expect(pickSnapshot(snap, snap.key, 1000 + FEED_SNAPSHOT_TTL_MS)).toBeUndefined()
	})

	it('clearFeedSnapshot drops the kept list', () => {
		setFeedSnapshot(snap)
		clearFeedSnapshot()
		expect(getFeedSnapshot()).toBeUndefined()
	})

	it('clearFeedSnapshot bumps the epoch, voiding mounted feeds', () => {
		const before = feedSnapshotEpoch()
		clearFeedSnapshot()
		expect(feedSnapshotEpoch()).not.toBe(before)
	})
})

// vim: ts=4
