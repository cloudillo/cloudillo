// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The Feed's pure query logic: URL filters → fetch params, live-arrival filtering, star overlay. */

import type { ApiClient } from '@cloudillo/core'
import { absChannel, actionContextTag } from '@cloudillo/react'
import type { ActionView } from '@cloudillo/types'

import type { SourceFilter } from './FeedSidebar.js'
import { parseLiveDocContent } from './live-doc.js'

/** A post's (or draft's) text. An LDOC post keeps its commentary in `content.text`. */
export function postText(action: ActionView): string | undefined {
	if (action.subType === 'LDOC') {
		const text = parseLiveDocContent(action.content)?.text
		if (text !== undefined) return text
	}
	return typeof action.content === 'string' ? action.content : undefined
}

// Status table: active/confirmation → listed; rejected/deleted → gone;
// pending/scheduled/confirmation → unpublished

/** Statuses the feed lists: live posts plus held ones (served to moderators only). */
export const FEED_STATUSES = ['active', 'confirmation'] as const
export function isFeedStatus(status?: ActionView['status']) {
	return !status || (FEED_STATUSES as readonly string[]).includes(status)
}
/** Decided away: a listed row with these is hidden (`useInfiniteScroll` has no remove). */
export function isGoneStatus(status?: ActionView['status']) {
	return status === 'rejected' || status === 'deleted'
}
/** Not (yet) published: own pending/scheduled posts, or held ones awaiting a moderator. */
export function isUnpublishedStatus(s?: ActionView['status']) {
	return s === 'pending' || s === 'scheduled' || s === 'confirmation'
}
/**
 * The status a WS push may set on an already-listed post, else undefined. Only a held
 * row is updated in place (decided by another moderator). A pending/scheduled post is
 * left alone: see the "intentionally NOT merging status" note in feed.tsx's WS handler.
 */
export function liveStatusUpdate(
	listed?: ActionView['status'],
	pushed?: ActionView['status']
): ActionView['status'] {
	return listed === 'confirmation' && (pushed === 'active' || isGoneStatus(pushed))
		? pushed
		: undefined
}

/** Patch a list after a held-post decision: accepted goes live, rejected is dropped. */
export function applyDecision<T extends { id: string; status?: ActionView['status'] }>(
	list: T[],
	id: string,
	accept: boolean
): T[] {
	return accept
		? list.map((p) => (p.id === id ? { ...p, status: 'active' } : p))
		: list.filter((p) => p.id !== id)
}

/**
 * Apply a WS push to the "N new posts" banner buffer. Undefined = not buffered; else the
 * new buffer (the same array when nothing changed). A gone push drops the entry.
 */
export function applyBufferedPush(
	buffer: ActionView[],
	pushed: ActionView
): ActionView[] | undefined {
	const entry = buffer.find((p) => p.id === pushed.id)
	if (!entry) return undefined
	if (isGoneStatus(pushed.status)) return buffer.filter((p) => p !== entry)
	const next = liveStatusUpdate(entry.status, pushed.status)
	return next ? buffer.map((p) => (p === entry ? { ...p, status: next } : p)) : buffer
}

/**
 * A held post the viewer may decide. The role check lives at the call sites. With
 * `moderatedIdTag`, only a post addressed there (or with no audience) qualifies.
 */
export function canDecidePost(action: ActionView, viewerIdTag?: string, moderatedIdTag?: string) {
	return (
		action.status === 'confirmation' &&
		action.issuer?.idTag !== viewerIdTag &&
		(!moderatedIdTag || (action.audience?.idTag ?? moderatedIdTag) === moderatedIdTag)
	)
}

/** URL `type` values */
export type FeedType = 'posts' | 'images' | 'videos' | 'docs' | 'reposts'
export const FEED_TYPES: FeedType[] = ['posts', 'images', 'videos', 'docs', 'reposts']
/** URL `access` values */
export type FeedAccess = 'public' | 'followers' | 'connected' | 'direct'
export const FEED_ACCESS: FeedAccess[] = ['public', 'followers', 'connected', 'direct']

/** URL `type` → `useFeedPosts` `subType`/`types` (absent = the hook's defaults) */
export function feedTypeQuery(type: FeedType | undefined): {
	subType?: string[]
	types?: string[]
} {
	switch (type) {
		case 'posts':
			return { types: ['POST'], subType: ['none'] }
		case 'images':
			return { subType: ['IMG'] }
		case 'videos':
			return { subType: ['VIDEO'] }
		case 'docs':
			return { subType: ['DOC', 'LDOC'] }
		case 'reposts':
			return { types: ['REPOST'] }
		default:
			return {}
	}
}

export interface AccessQuery {
	audienceType?: 'personal' | 'community'
	visibility?: string | string[]
}

/**
 * Access ∩ source: the source's `visibility` list narrowed to the Access choice. `direct` is
 * filtered client-side (personal audience + `visibility === 'direct'` rows), so it never goes
 * to the backend as `visibility`, and is empty against any community audience. `null` = the
 * intersection is empty: skip the fetch and show the empty state.
 */
export function accessToQuery(
	sourceQuery: AccessQuery,
	access: FeedAccess | undefined,
	effectiveAudience: string | undefined
): AccessQuery | null {
	const { audienceType, visibility } = sourceQuery
	if (!access) return { audienceType, visibility }
	if (visibility !== undefined && ![visibility].flat().includes(access)) return null
	if (access === 'direct') {
		return audienceType === 'community' || effectiveAudience
			? null
			: { audienceType: 'personal' }
	}
	return { audienceType, visibility: [access] }
}

/** Access=Direct is filtered client-side (see `accessToQuery`); other values pass through. */
export function filterByAccess<A extends ActionView>(posts: A[], access?: FeedAccess): A[] {
	return access === 'direct' ? posts.filter((p) => p.visibility === 'direct') : posts
}

/** Layer a star overlay (engaged action id → starred) onto an action and its subject. */
export function applyStarOverlay<A extends ActionView>(a: A, overlay: Record<string, boolean>): A {
	const own = overlay[a.id]
	const self = own === undefined ? a : { ...a, userData: { ...a.userData, starred: own } }
	const subj = self.subjectAction
	const subjStar = subj ? overlay[subj.id] : undefined
	if (!subj || subjStar === undefined) return self
	return {
		...self,
		subjectAction: { ...subj, userData: { ...subj.userData, starred: subjStar } }
	}
}

export interface LiveFilters {
	hiddenAudiences?: Set<string>
	channel?: string
	starred?: boolean
	types?: string[]
	subType?: string[]
	visibility?: string[]
	access?: FeedAccess
	issuer?: string
}

/** Whether a live (WS) arrival belongs in a feed with these filters. */
export function passesLiveFilters(action: ActionView, f: LiveFilters): boolean {
	// Home feed: drop arrivals addressed to a community the reader opted out of home
	// (matches the server-side `exclude_audiences` paginated filter).
	const aud = action.audience
	if (aud?.type === 'community' && aud.idTag && f.hiddenAudiences?.has(aud.idTag)) return false
	// A bare channel is a room of the audience (else the issuer); ours is absolute
	if (
		f.channel &&
		(!action.channel || absChannel(action.channel, actionContextTag(action)) !== f.channel)
	)
		return false
	// Live arrivals carry no userData, so a starred view takes none of them
	if (f.starred) return false
	if (f.types && !f.types.includes(action.type)) return false
	if (
		f.subType?.length &&
		!(action.subType ? f.subType.includes(action.subType) : f.subType.includes('none'))
	)
		return false
	if (f.access && action.visibility !== f.access) return false
	if (f.visibility?.length && !f.visibility.includes(action.visibility ?? '')) return false
	if (f.issuer && action.issuer?.idTag !== f.issuer) return false
	// tag/search/subscribed not checked client-side; live rows may slip past those until refetch
	return true
}

/**
 * A community node keeps no stars: merge the reader's from home. Pure boosts star their
 * subject, so ask for the subjects too. On failure the items come back unchanged: `setStarred`
 * PATCHes an absolute `{ starred }`, so an unknown star state costs at most one no-op click,
 * never a wrong toggle.
 */
export async function mergeHomeUserData(
	homeApi: ApiClient,
	items: ActionView[]
): Promise<ActionView[]> {
	if (!items.length) return items
	const ids = new Set<string>()
	for (const a of items) {
		ids.add(a.id)
		if (a.subjectAction) ids.add(a.subjectAction.id)
	}
	const userData = await homeApi.actions.getUserData([...ids]).catch((err) => {
		console.error('Failed to load star state', err)
		return undefined
	})
	if (!userData) return items
	return items.map((a) => ({
		...a,
		userData: userData[a.id] ?? { starred: false },
		...(a.subjectAction && {
			subjectAction: {
				...a.subjectAction,
				userData: userData[a.subjectAction.id] ?? { starred: false }
			}
		})
	}))
}

export interface SourceQueryParams {
	audienceType?: 'personal' | 'community'
	visibility?: string | string[]
	audience?: string
	issuer?: string
	subscribed?: boolean
}

/** Sidebar source → `useFeedPosts` params. */
export function sourceToQuery(
	source: SourceFilter,
	myIdTag: string | undefined,
	narrowToCommunity: string | undefined
): SourceQueryParams {
	switch (source) {
		case 'all':
			return {}
		case 'mine':
			// No audienceType filter — show issuer's posts across all audiences (personal + community).
			return myIdTag ? { issuer: myIdTag } : {}
		case 'people':
			// Broadcasts from individuals — Followers + Connected.
			return { audienceType: 'personal', visibility: ['followers', 'connected'] }
		case 'communities':
			return { audienceType: 'community', audience: narrowToCommunity }
		case 'following':
			return { subscribed: true }
	}
}

// vim: ts=4
