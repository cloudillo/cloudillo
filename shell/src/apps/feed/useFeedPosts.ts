// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { absChannel, actionContextTag, useInfiniteScroll } from '@cloudillo/react'
import type { ActionView } from '@cloudillo/types'
import * as React from 'react'

import { createCachedActionFetchPage } from '../../cache/index.js'
import { useContextAwareApi, useCurrentContextIdTag } from '../../context/index.js'
import { useWsBus } from '../../ws-bus.js'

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
	enabled?: boolean
	/** Seed list (a snapshot restored on Back) — see `useInfiniteScroll`'s `initial`. */
	initial?: { items: ActionView[]; cursor: string | null; hasMore: boolean }
}

const PAGE_SIZE = 15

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
		enabled = true,
		initial
	} = options
	const { api } = useContextAwareApi()
	const contextIdTag = useCurrentContextIdTag()
	const [newPosts, setNewPosts] = React.useState<ActionView[]>([])
	const postsRef = React.useRef<ActionView[]>([])
	const newPostsRef = React.useRef<ActionView[]>([])

	const visibilityKey = Array.isArray(visibility) ? visibility.join(',') : visibility

	// Raw network fetch function
	const rawFetchPage = React.useCallback(
		async (cursor: string | null, limit: number) => {
			if (!api) {
				return { items: [] as ActionView[] }
			}

			const result = await api.actions.listPaginated({
				type: ['POST', 'REPOST', 'PTNR'],
				// Active only — exclude soft-deleted/draft
				status: ['active'],
				audienceIdTag: audience,
				audienceType,
				tag,
				q: search,
				visibility,
				issuerIdTag: issuer,
				subscribed,
				sort,
				channel,
				// Embed each REPOST's original in subjectAction so EmbeddedPostCard
				// renders without a second fetch.
				include: ['subject'],
				cursor: cursor ?? undefined,
				limit
			})

			return {
				items: result.data,
				next: result.meta.next
			}
		},
		// visibility may be an array; key on the joined string for stable identity
		[api, audience, audienceType, tag, search, visibilityKey, issuer, subscribed, sort, channel]
	)

	// Cache query params for offline fallback. Including the filter fields
	// here keys the offline lookup on the active Source tab so switching tabs
	// offline doesn't show a cached set from a different filter.
	const cacheQueryParams = React.useMemo(
		() => ({
			type: ['POST', 'REPOST', 'PTNR'],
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

	// Fetch page with offline cache fallback
	const fetchPage = React.useMemo(
		() => createCachedActionFetchPage(contextIdTag, rawFetchPage, cacheQueryParams),
		[contextIdTag, rawFetchPage, cacheQueryParams]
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
			channel
		],
		enabled: !!api && enabled,
		initial
	})

	// Keep refs in sync for use in WebSocket callback
	postsRef.current = posts
	newPostsRef.current = newPosts
	const hiddenAudiencesRef = React.useRef<Set<string> | undefined>(hiddenAudiences)
	hiddenAudiencesRef.current = hiddenAudiences
	const channelRef = React.useRef(channel)
	channelRef.current = channel

	// Handle WebSocket updates for real-time posts
	useWsBus({ types: ['action'] }, function handleAction(msg) {
		const action = msg.data as ActionView

		// Home feed: drop live arrivals addressed to a community the reader opted
		// out of home (matches the server-side `exclude_audiences` paginated filter).
		const aud = action.audience
		if (aud?.type === 'community' && aud.idTag && hiddenAudiencesRef.current?.has(aud.idTag)) {
			return
		}
		// A bare channel is a room of the audience (else the issuer); ours is absolute
		if (
			channelRef.current &&
			(!action.channel ||
				absChannel(action.channel, actionContextTag(action)) !== channelRef.current)
		)
			return

		switch (action.type) {
			case 'POST':
			case 'PTNR': {
				// Check if post already exists in the feed (read from refs to avoid stale closure)
				const existsInFeed = postsRef.current.some((p) => p.id === action.id)
				const existsInNewPosts = newPostsRef.current.some((p) => p.id === action.id)

				if (
					!existsInFeed &&
					!existsInNewPosts &&
					(!action.status || action.status === 'active')
				) {
					// Buffer new posts for "X new posts" banner
					setNewPosts((prev) => pushNew(prev, action))
				}
				break
			}
			case 'REPOST': {
				const existsInFeed = postsRef.current.some((p) => p.id === action.id)
				const existsInNewPosts = newPostsRef.current.some((p) => p.id === action.id)
				if (existsInFeed || existsInNewPosts) break
				if (action.status && action.status !== 'active') break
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

	// Function to add a new post at the top (after user creates a post)
	const addPost = React.useCallback(
		(post: ActionView) => {
			prepend([post])
		},
		[prepend]
	)

	return {
		posts,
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
