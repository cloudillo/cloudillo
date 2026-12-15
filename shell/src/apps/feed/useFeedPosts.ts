// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { useInfiniteScroll } from '@cloudillo/react'
import type { ActionView } from '@cloudillo/types'
import * as React from 'react'

import { createCachedActionFetchPage } from '../../cache/index.js'
import { useContextAwareApi, useCurrentContextIdTag } from '../../context/index.js'
import { useWsBus } from '../../ws-bus.js'
import {
	applyBufferedPush,
	FEED_STATUSES,
	type FeedAccess,
	isFeedStatus,
	isGoneStatus,
	type LiveFilters,
	liveStatusUpdate,
	mergeHomeUserData,
	passesLiveFilters
} from './feed-query.js'
import { useHomeApi } from './useHomeApi.js'

export interface UseFeedPostsOptions {
	audience?: string
	audienceType?: 'personal' | 'community'
	tag?: string
	search?: string
	visibility?: string | string[]
	issuer?: string
	subscribed?: boolean
	// 'received' orders by ingestion time (home feed, arrival order); undefined
	// keeps the default author-time ordering.
	sort?: 'created' | 'received'
	// Home feed only: idTags of communities the reader opted out of home
	// ("Show in Home" = off). Live WS arrivals addressed to these communities are
	// ignored here (paginated fetches are already filtered server-side via
	// `exclude_audiences`). Undefined/empty on community & profile feeds.
	hiddenAudiences?: Set<string>
	// Absolute room (`@tenant~name`); live arrivals from other rooms are dropped.
	channel?: string
	// Only posts the viewer starred; live arrivals are dropped (they carry no userData).
	// Stars live on the reader's home node, so a community context lists these from home.
	starred?: boolean
	// Sub-type filter, OR-ed; token `none` = no sub-type.
	subType?: string[]
	// Overrides the default type list `['POST', 'REPOST', 'PTNR']`.
	types?: string[]
	// Live filtering only: the fetch already carries Access via `visibility`/`audienceType`.
	access?: FeedAccess
	enabled?: boolean
	/** Seed list (a snapshot restored on Back) — see `useInfiniteScroll`'s `initial`. */
	initial?: { items: ActionView[]; cursor: string | null; hasMore: boolean }
}

const PAGE_SIZE = 15
const DEFAULT_TYPES = ['POST', 'REPOST', 'PTNR']

// Updater-side dedup: refs lag a render, so same-tick double deliveries pass the ref checks
function pushNew(prev: ActionView[], action: ActionView): ActionView[] {
	return prev.some((p) => p.id === action.id) ? prev : [action, ...prev]
}

export function useFeedPosts(options: UseFeedPostsOptions = {}) {
	const {
		audience,
		audienceType,
		tag,
		search,
		visibility,
		issuer,
		subscribed,
		sort,
		hiddenAudiences,
		channel,
		starred,
		subType,
		types,
		access,
		enabled = true,
		initial
	} = options
	const { api } = useContextAwareApi()
	const contextIdTag = useCurrentContextIdTag()
	const { isHome, homeApi } = useHomeApi()
	const [newPosts, setNewPosts] = React.useState<ActionView[]>([])
	const postsRef = React.useRef<ActionView[]>([])
	const newPostsRef = React.useRef<ActionView[]>([])

	const visibilityKey = Array.isArray(visibility) ? visibility.join(',') : visibility
	const subTypeKey = subType?.join(',')
	const typesKey = types?.join(',')

	// Raw network fetch function
	const rawFetchPage = React.useCallback(
		async (cursor: string | null, limit: number) => {
			// Starred in a community: home's federated copies addressed to it
			const listApi = starred && homeApi ? homeApi : api
			if (!listApi) return { items: [] as ActionView[] }

			const result = await listApi.actions.listPaginated({
				type: types ?? DEFAULT_TYPES,
				// Live + held (moderators only) — exclude soft-deleted/draft
				status: [...FEED_STATUSES],
				audienceIdTag: listApi === homeApi ? (audience ?? contextIdTag) : audience,
				audienceType,
				tag,
				q: search,
				visibility,
				issuerIdTag: issuer,
				subscribed,
				sort,
				channel,
				starred,
				subType,
				// Embed each REPOST's original in subjectAction so EmbeddedPostCard
				// renders without a second fetch.
				include: ['subject'],
				cursor: cursor ?? undefined,
				limit
			})

			const items =
				homeApi && listApi !== homeApi
					? await mergeHomeUserData(homeApi, result.data)
					: result.data

			return {
				items,
				next: result.meta.next
			}
		},
		// Arrays (visibility, subType, types) are keyed on their joined string for stable identity
		[
			api,
			homeApi,
			contextIdTag,
			audience,
			audienceType,
			tag,
			search,
			visibilityKey,
			issuer,
			subscribed,
			sort,
			channel,
			starred,
			subTypeKey,
			typesKey
		]
	)

	// Cache query params for offline fallback. Including the filter fields
	// here keys the offline lookup on the active Source tab so switching tabs
	// offline doesn't show a cached set from a different filter.
	const cacheQueryParams = React.useMemo(
		() => ({
			// `types` set → skipCache bypasses the cache, so the default list is all it sees
			type: DEFAULT_TYPES,
			audience,
			audienceType,
			visibility: visibilityKey,
			issuer,
			// Key the offline cache on the ordering so an arrival-ordered home feed
			// and an author-ordered feed never share a cached set.
			sort,
			channel
		}),
		[audience, audienceType, visibilityKey, issuer, sort, channel]
	)

	// Fetch page with offline cache fallback. The offline cache can't filter by
	// starred/subType/type, so those filters go network-only (no offline rows)
	// rather than show unfiltered cached posts.
	const skipCache = !!starred || !!subType?.length || !!types
	const fetchPage = React.useMemo(
		() =>
			skipCache
				? rawFetchPage
				: createCachedActionFetchPage(contextIdTag, rawFetchPage, cacheQueryParams),
		[skipCache, contextIdTag, rawFetchPage, cacheQueryParams]
	)

	// Use infinite scroll hook
	const {
		items: posts,
		isLoading,
		isLoadingMore,
		error,
		isOffline,
		hasMore,
		cursor,
		loadMore,
		reset,
		prepend,
		updateItem,
		sentinelRef
	} = useInfiniteScroll<ActionView>({
		fetchPage,
		pageSize: PAGE_SIZE,
		deps: [
			audience,
			audienceType,
			tag,
			search,
			visibilityKey,
			issuer,
			subscribed,
			sort,
			channel,
			starred,
			subTypeKey,
			typesKey
		],
		// Starred in a community lists from home: hold until that client exists
		enabled: !!api && enabled && (!starred || isHome || !!homeApi),
		initial
	})

	// Keep refs in sync for use in WebSocket callback
	postsRef.current = posts
	newPostsRef.current = newPosts
	const liveFilters: LiveFilters & { enabled: boolean } = {
		enabled,
		hiddenAudiences,
		channel,
		starred,
		types,
		subType,
		access,
		visibility: visibility === undefined ? undefined : [visibility].flat(),
		issuer
	}
	const liveFiltersRef = React.useRef(liveFilters)
	liveFiltersRef.current = liveFilters

	// Handle WebSocket updates for real-time posts
	useWsBus({ types: ['action'] }, function handleAction(msg) {
		const action = msg.data as ActionView
		const live = liveFiltersRef.current

		// A disabled feed (e.g. an empty Access intersection) buffers nothing
		if (!live.enabled || !passesLiveFilters(action, live)) return

		// A listed post changed status (e.g. a held one decided by another moderator)
		const listed = postsRef.current.find((p) => p.id === action.id)
		if (listed) {
			const next = liveStatusUpdate(listed.status, action.status)
			if (next) {
				updateItem(
					(p) => p.id === action.id,
					(p) => ({ ...p, status: next })
				)
			}
			return
		}
		// A buffered (banner) post changed status: update or drop it there
		const buffered = applyBufferedPush(newPostsRef.current, action)
		if (buffered) {
			if (buffered !== newPostsRef.current) setNewPosts(buffered)
			return
		}

		switch (action.type) {
			case 'POST':
			case 'PTNR': {
				// Listed and buffered posts returned above
				if (isFeedStatus(action.status)) {
					// Buffer new posts for "X new posts" banner
					setNewPosts((prev) => pushNew(prev, action))
				}
				break
			}
			case 'REPOST': {
				if (!isFeedStatus(action.status)) break
				// The WS push omits the embedded original (subjectAction is hydrated
				// only in the list path), so fetch it before buffering — otherwise the
				// banner reveal would render a hollow repost wrapper.
				if (action.subjectAction) {
					setNewPosts((prev) => pushNew(prev, action))
					break
				}
				const subjectId = action.subject
				// '@'-prefixed subjects are remote refs the local store can't resolve;
				// skip them — they'll surface (hydrated) on the next refetch.
				if (!api || !subjectId || subjectId.startsWith('@')) break
				api.actions
					.get(subjectId)
					.then((subject) => {
						// Re-check dedup after the await; a refetch or echo may have landed.
						if (postsRef.current.some((p) => p.id === action.id)) {
							return
						}
						if (newPostsRef.current.some((p) => p.id === action.id)) {
							return
						}
						setNewPosts((prev) => pushNew(prev, { ...action, subjectAction: subject }))
					})
					.catch(() => {
						/* leave for the next refetch */
					})
				break
			}
			case 'STAT':
				// Stats updates are handled by setAction in FeedApp
				break
		}
	})

	// Function to show new posts (user clicks "X new posts" banner)
	const showNewPosts = React.useCallback(() => {
		if (newPosts.length > 0) {
			// A buffered post may have meanwhile landed in the list via refetch
			const ids = new Set(postsRef.current.map((p) => p.id))
			const fresh = newPosts.filter((p) => !ids.has(p.id))
			if (fresh.length) prepend(fresh)
			setNewPosts([])
		}
	}, [newPosts, prepend])

	// Rejected / deleted in place (see the WS handler): `useInfiniteScroll` has no remove.
	// Only those hide: own pending/scheduled posts (via `addPost`) stay visible.
	const visiblePosts = React.useMemo(
		() =>
			posts.some((p) => isGoneStatus(p.status))
				? posts.filter((p) => !isGoneStatus(p.status))
				: posts,
		[posts]
	)

	// Function to add a new post at the top (after user creates a post)
	const addPost = React.useCallback(
		(post: ActionView) => {
			prepend([post])
		},
		[prepend]
	)

	return {
		posts: visiblePosts,
		isLoading,
		isLoadingMore,
		error,
		isOffline,
		hasMore,
		cursor,
		loadMore,
		reset,
		sentinelRef,
		// Real-time updates
		newPostsCount: newPosts.length,
		showNewPosts,
		addPost
	}
}

// vim: ts=4
