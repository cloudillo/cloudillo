// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Shared read-marker primitive for the feed (Pillar A) and messages (Pillar G).
 *
 * Watermarks live on the reader's own home node as `reader_state` rows: `P:POST`
 * (feed, ref = context idTag) and `P:MSG` (DM peer). The frontend seeds from the
 * `feedState` / `msgState` already on the loaded profile objects and writes
 * forward-only via `PATCH /reader-state/{kind}/{ref} { readAt }`. Thread/comment
 * read state uses this same hook with a `thread:<actionId>` scope key, writing the
 * action's `A:<type>` row (bare kind `A`; see `feed.tsx`'s `Comments`).
 *
 * `scopeKey` is `"<scope>:<key>"` — `feed:<ctxIdTag>`, `msg:<peerIdTag>` or
 * `thread:<actionId>`.
 * `readPositionAtom` is keyed by the full `scopeKey`; `unreadCountAtom` is keyed
 * by the bare entity id (so nav/sidebar badges can look it up by
 * `contextIdTag` / `community.idTag`).
 */

import type { ApiClient } from '@cloudillo/core'
import { useApi, useAuth, useThrottledCallback } from '@cloudillo/react'
import type { ActionView } from '@cloudillo/types'
import { atom, type PrimitiveAtom, useAtom, useAtomValue, useSetAtom, useStore } from 'jotai'
import * as React from 'react'
import { useLocation } from 'react-router-dom'

import {
	activeContextAtom,
	communitiesAtom,
	partnerRequestsVersionAtom,
	unreadConversationsAtom
} from './context/atoms.js'
import { useApiContext, useCommunitiesList } from './context/index.js'
import { setHomeNotificationCounts } from './notifications/state.js'
import { runWithLimit } from './utils.js'
import { useWsBus, wsReconnectAtom } from './ws-bus.js'

// The backend stores all timestamps in epoch SECONDS (actions.created_at =
// unixepoch(), profiles.feed_read_at, Timestamp::now() = as_secs()), and
// ActionView.createdAt reaches the client in seconds. Watermarks must therefore
// be in seconds too — comparing a Date.now() (ms) value against created_at
// (seconds) makes every comparison false (unread-count returns 0, divider sticks).

// First-run unread window (seconds): when a context has no stored watermark yet,
// bootstrap it to this far in the past so recent posts surface as unread (and a
// real marker gets persisted) instead of the feature staying dormant.
export const INITIAL_UNREAD_WINDOW_SEC = 7 * 24 * 60 * 60

// Skip re-probing a target that was successfully probed within this window;
// prevents redundant federated fan-out when the communities list re-populates
// or the probe effect re-fires for unrelated reasons. Live ACTION pushes
// bypass this via { force: true }.
const PROBE_TTL_MS = 60_000

// Current time in epoch seconds.
export function nowSeconds(): number {
	return Math.floor(Date.now() / 1000)
}

// An ISO 8601 wire timestamp (`ActionView.createdAt` etc.) as epoch seconds, the
// unit of the local read watermarks — every comparison against a watermark
// funnels through here. Returns 0 for missing/unparseable values.
export function createdAtToSeconds(createdAt: string | undefined): number {
	if (!createdAt) return 0
	const ms = Date.parse(createdAt)
	return Number.isNaN(ms) ? 0 : Math.floor(ms / 1000)
}

// Timestamp the feed read-tracking keys off of. All feeds order/track by
// ingestion time (received_at) so late-federated posts surface at the top and
// are correctly unread; falls back to createdAt when received_at is missing.
export function feedReadTs(action: { createdAt?: string; receivedAt?: string }): number {
	const r = createdAtToSeconds(action.receivedAt)
	if (r > 0) return r
	// A 0 return means "no usable timestamp" → callers treat the post as already
	// read (0 <= watermark), which keeps the read-divider from wedging on
	// malformed data; the tracker also skips such nodes (see report()).
	return createdAtToSeconds(action.createdAt)
}

// scopeKey → lastRead (epoch seconds)
export const readPositionAtom: PrimitiveAtom<Record<string, number>> = atom<Record<string, number>>(
	{}
)

// The conversation open and scrolled to its live edge, if any: a live MSG there is read
// as it arrives, so the inbox doesn't count it as unread.
export const liveEdgeConvAtom = atom<string | undefined>(undefined)

// Unread counts keyed by a bare entity id (feed/community dot) or a `msg:<convId>`
// key for per-conversation message unread (the nav badge sums all `msg:` entries).
export const unreadCountAtom: PrimitiveAtom<Record<string, number>> = atom<Record<string, number>>(
	{}
)

// bare entity id → true once the global probe has fetched its profile
// (and seeded readPositionAtom from feedState.readAt). Lets FeedApp's bootstrap
// distinguish "server confirmed no watermark" from "still loading".
export const feedSeedLoadedAtom: PrimitiveAtom<Record<string, boolean>> = atom<
	Record<string, boolean>
>({})

// Forward-only seed of a community's local feed watermark from the Home watermark.
// Used when a community is switched shown→hidden so its new sidebar dot only flags
// posts newer than what Home already surfaced. Persists so it survives reload.
export function seedCommunityFromHome(
	store: ReturnType<typeof useStore>,
	api: ApiClient | null | undefined,
	idTag: string,
	ownIdTag: string
): void {
	if (!idTag || !ownIdTag) return
	const home = store.get(readPositionAtom)[`feed:${ownIdTag}`] ?? 0
	if (!Number.isFinite(home) || home <= 0) return // nothing to carry; community keeps its own/bootstrap watermark
	const k = `feed:${idTag}`
	store.set(readPositionAtom, (prev) => {
		const cur = prev[k] ?? 0
		return home > cur ? { ...prev, [k]: home } : prev
	})
	// Persist forward-only so the carryover survives reload (the probe otherwise
	// re-seeds feed:<idTag> from the community's backend feedState.readAt). Backend
	// readAt is itself forward-only, so a redundant lower write is a harmless no-op.
	api?.readerState.patch('P:POST', idTag, { readAt: secondsToIso(home) }).catch(() => {})
}

/** Unix seconds → ISO 8601 string, the wire time format. Throws on NaN/Infinity. */
export function secondsToIso(seconds: number): string {
	return new Date(seconds * 1000).toISOString()
}

// scope prefix → reader_state kind (`thread` = bare `A`, resolved server-side to `A:<type>`)
const SCOPE_KIND: Record<string, string> = { feed: 'P:POST', msg: 'P:MSG', thread: 'A' }

export function parseScopeKey(scopeKey: string): { kind: string; key: string } {
	const i = scopeKey.indexOf(':')
	if (i < 0) return { kind: 'P:POST', key: scopeKey }
	// Scope keys are code literals, so an unknown prefix is a programming error.
	const kind = SCOPE_KIND[scopeKey.slice(0, i)]
	if (!kind) throw new Error(`Unknown read scope: ${scopeKey}`)
	return { kind, key: scopeKey.slice(i + 1) }
}

export interface UseReadMarker {
	readPosition: number
	advanceTo: (ts: number) => void
	markReadNow: (ts: number) => void
	flushNow: () => void
}

// Flush any pending watermark write when the user leaves: route change, unmount,
// or the tab being hidden (the most reliable "leaving" signal). Used by
// `useReadMarker` to flush its throttled own-node write.
function useFlushOnLeave(flush: () => void): void {
	const location = useLocation()
	React.useEffect(() => {
		flush()
	}, [location.pathname, flush])
	React.useEffect(() => () => flush(), [flush])
	React.useEffect(() => {
		function onVisibility() {
			if (document.visibilityState === 'hidden') flush()
		}
		document.addEventListener('visibilitychange', onVisibility)
		return () => document.removeEventListener('visibilitychange', onVisibility)
	}, [flush])
}

/**
 * Read/advance the watermark for `scopeKey`. `seed` is the server value already
 * in hand (profile.feedState / profile.msgState / action.readerState `.readAt`);
 * it seeds the atom forward-only without a write-back.
 */
export function useReadMarker(scopeKey: string, seed?: number): UseReadMarker {
	const { api } = useApi()
	const [auth] = useAuth()
	const [positions, setPositions] = useAtom(readPositionAtom)
	const { kind, key } = React.useMemo(() => parseScopeKey(scopeKey), [scopeKey])

	const readPosition = positions[scopeKey] ?? 0
	const readPositionRef = React.useRef(readPosition)
	readPositionRef.current = readPosition

	const writeMarker = React.useCallback(
		(position: number) => {
			// `secondsToIso` throws synchronously on NaN/Infinity, past the `.catch` below.
			if (!Number.isFinite(position) || position <= 0) return
			// The backend keys every watermark to the reader's own `reader_state`
			// row. A guest has no row on this node, so the write can't be
			// attributed to anyone — don't issue it.
			if (!api || !key || !auth?.idTag) return
			api.readerState.patch(kind, key, { readAt: secondsToIso(position) }).catch(() => {
				/* own-node write is best-effort; the watermark also lives in-memory */
			})
		},
		[api, kind, key, auth?.idTag]
	)

	const [throttledWrite, flushNow] = useThrottledCallback(writeMarker, 1500)

	// Seed from the already-loaded server value (forward-only, no write-back).
	React.useEffect(() => {
		if (seed == null || seed <= 0) return
		setPositions((prev) => {
			const cur = prev[scopeKey] ?? 0
			if (seed <= cur) return prev
			return { ...prev, [scopeKey]: seed }
		})
	}, [scopeKey, seed, setPositions])

	const advanceTo = React.useCallback(
		(ts: number) => {
			if (!ts || ts <= readPositionRef.current) return // forward-only
			readPositionRef.current = ts
			setPositions((prev) => {
				const cur = prev[scopeKey] ?? 0
				if (ts <= cur) return prev
				return { ...prev, [scopeKey]: ts }
			})
			throttledWrite(ts)
		},
		[scopeKey, setPositions, throttledWrite]
	)

	// Explicit "mark read up to `ts`" for user actions (the Unread "Mark all as
	// read" button / Feed "Caught up" pill). Advances the in-memory watermark
	// forward-only like `advanceTo`, but ALWAYS issues the marker write
	// immediately — bypassing the 1.5s throttle and the forward-only write skip —
	// so the click produces a request and clears the dot even when scroll-driven
	// reading has already advanced the in-memory position. The backend itself is
	// forward-only, so a redundant equal/lower write is a harmless no-op there.
	const markReadNow = React.useCallback(
		(ts: number) => {
			if (!ts) return
			if (ts > readPositionRef.current) {
				readPositionRef.current = ts
				setPositions((prev) => {
					const cur = prev[scopeKey] ?? 0
					if (ts <= cur) return prev
					return { ...prev, [scopeKey]: ts }
				})
			}
			writeMarker(ts)
		},
		[scopeKey, setPositions, writeMarker]
	)

	useFlushOnLeave(flushNow)

	return { readPosition, advanceTo, markReadNow, flushNow }
}

/**
 * Engagement gate for scroll-driven mark-as-read. Returns a ref whose `.current`
 * flips to `true` after the first *downward* scroll, so the watermark never
 * advances from passive viewing — the user must actively scroll down first.
 * Resets to `false` whenever `enabled` toggles (callers remount/re-key it per
 * view/context). `reset()` clears it manually (e.g. after a fresh load).
 */
export function useScrollEngaged(
	enabled: boolean,
	target?: HTMLElement | null
): {
	engagedRef: React.MutableRefObject<boolean>
	reset: () => void
} {
	const engagedRef = React.useRef(false)
	const reset = React.useCallback(() => {
		engagedRef.current = false
	}, [])

	React.useEffect(() => {
		engagedRef.current = false
		if (!enabled) return
		const el = target ?? window
		let lastY = target ? target.scrollTop : window.scrollY
		function onScroll() {
			const y = target ? target.scrollTop : window.scrollY
			if (y > lastY + 4) engagedRef.current = true
			lastY = y
		}
		el.addEventListener('scroll', onScroll, { passive: true })
		return () => el.removeEventListener('scroll', onScroll)
	}, [enabled, target])

	return { engagedRef, reset }
}

export interface UseReadPositionTrackerOptions {
	enabled: boolean
	onReach: (maxTs: number) => void
	// 'visible' (default): newest item currently intersecting the viewport — a
	// post counts as read once seen, even if nothing ever scrolls off the top.
	// 'above': newest item fully scrolled above the viewport top — gated by
	// `engagedRef` so the watermark only advances after the user scrolls down.
	// 'below': newest item that has scrolled fully below the root's bottom edge
	// after having been visible — advances the watermark as the user scrolls UP
	// through a newest→oldest list, one post at a time.
	mode?: 'visible' | 'above' | 'below'
	engagedRef?: React.MutableRefObject<boolean>
	// IntersectionObserver root. Defaults to the viewport (`null`); pass the
	// scroll container so 'above' is measured against its top edge, not y=0.
	root?: Element | null
}

/**
 * Track posts/comments via an IntersectionObserver. `register` is a stable ref
 * callback attached by each item; the item supplies its createdAt via a
 * `data-read-ts` attribute. `onReach(maxTs)` fires with the newest qualifying
 * createdAt (see `mode` above). The callback returns a cleanup function that
 * React 19 calls on detach, so there is no per-render prune sweep.
 */
export function useReadPositionTracker(options: UseReadPositionTrackerOptions): {
	register: (node: Element | null) => (() => void) | undefined
} {
	const { enabled, onReach, mode = 'visible', engagedRef, root = null } = options
	const onReachRef = React.useRef(onReach)
	onReachRef.current = onReach
	const nodesRef = React.useRef<Map<Element, number>>(new Map())
	const observerRef = React.useRef<IntersectionObserver | null>(null)
	// 'below' mode only: elements that have been on-screen at least once, so a
	// later bottom-exit counts as "read" (posts that merely sat below the fold
	// at load are never counted).
	const seenRef = React.useRef<Set<Element>>(new Set())

	React.useEffect(() => {
		if (!enabled) return
		seenRef.current = new Set()
		// Report the qualifying elements: the overall max ts via onReach.
		const report = (elements: Element[]) => {
			let maxTs = 0
			for (const el of elements) {
				const ts = nodesRef.current.get(el)
				// Untimestamped nodes (ts<=0) can't advance a watermark — skip them.
				if (!ts || ts <= 0) continue
				if (ts > maxTs) maxTs = ts
			}
			if (maxTs > 0) onReachRef.current(maxTs)
		}
		const observer = new IntersectionObserver(
			(entries) => {
				if (mode === 'below') {
					const qualifying: Element[] = []
					for (const entry of entries) {
						if (entry.isIntersecting) {
							// On-screen now → remember it so a later bottom-exit
							// counts as "read".
							seenRef.current.add(entry.target)
							continue
						}
						// Must have been seen (excludes posts that only ever sat
						// below the fold).
						if (!seenRef.current.has(entry.target)) continue
						// Fully below the root's bottom edge (scrolled out the
						// bottom, not the top).
						const bottom = entry.rootBounds?.bottom ?? 0
						if (entry.boundingClientRect.top < bottom) continue
						qualifying.push(entry.target)
					}
					report(qualifying)
					return
				}
				if (mode === 'above') {
					// Only advance after the user has actively scrolled down.
					if (engagedRef && !engagedRef.current) return
					const qualifying: Element[] = []
					for (const entry of entries) {
						// Item fully scrolled above the root's top edge.
						if (entry.isIntersecting) continue
						const top = entry.rootBounds?.top ?? 0
						if (entry.boundingClientRect.bottom > top) continue
						qualifying.push(entry.target)
					}
					report(qualifying)
					return
				}
				const qualifying: Element[] = []
				for (const entry of entries) {
					if (!entry.isIntersecting) continue
					qualifying.push(entry.target)
				}
				report(qualifying)
			},
			{ root: root ?? null, rootMargin: '0px', threshold: 0 }
		)
		observerRef.current = observer
		// Observe nodes registered before the observer existed.
		for (const node of nodesRef.current.keys()) observer.observe(node)
		return () => {
			observer.disconnect()
			observerRef.current = null
		}
	}, [enabled, mode, engagedRef, root])

	// Stable ref callback: reads the timestamp from the node's `data-read-ts`
	// attribute and returns a cleanup (React 19 calls it on detach), so no manual
	// prune sweep of disconnected nodes is needed.
	const register = React.useCallback((node: Element | null) => {
		if (node === null) return undefined
		// Under React 19's cleanup-ref protocol the callback only ever receives a
		// real node (detach is handled by the returned cleanup), so `node` is non-null.
		const el = node as HTMLElement
		const ts = Number(el.dataset.readTs) || 0
		nodesRef.current.set(el, ts)
		observerRef.current?.observe(el)
		return () => {
			nodesRef.current.delete(el)
			seenRef.current.delete(el)
			observerRef.current?.unobserve(el)
		}
	}, [])

	return { register }
}

export interface UseBottomDwellOptions {
	scrollEl: HTMLElement | null
	enabled: boolean
	onDwell: () => void
	// Distance (px) from the bottom that counts as "at the bottom".
	thresholdPx?: number
	delayMs?: number
	// Re-evaluate the at-bottom state when this changes (e.g. newest-loaded ts), so a
	// new message arriving while parked at the bottom re-arms the timer.
	recheckKey?: number
}

// Fire `onDwell` once after the user rests within `thresholdPx` of the bottom for
// `delayMs`. The newest items never scroll above the viewport top, so a bottom-dwell
// marks them read. Fires once per session; re-arms when the user leaves or `recheckKey`
// changes.
export function useBottomDwell(options: UseBottomDwellOptions): void {
	const { scrollEl, enabled, onDwell, thresholdPx = 120, delayMs = 3000, recheckKey } = options
	const onDwellRef = React.useRef(onDwell)
	onDwellRef.current = onDwell

	React.useEffect(() => {
		if (!enabled || !scrollEl) return
		let timer: ReturnType<typeof setTimeout> | null = null
		let fired = false
		const atBottom = () =>
			scrollEl.scrollHeight - (scrollEl.scrollTop + scrollEl.clientHeight) <= thresholdPx
		const clear = () => {
			if (timer) {
				clearTimeout(timer)
				timer = null
			}
		}
		const evaluate = () => {
			if (atBottom()) {
				if (fired || timer) return
				timer = setTimeout(() => {
					timer = null
					fired = true
					onDwellRef.current()
				}, delayMs)
			} else {
				fired = false
				clear()
			}
		}
		scrollEl.addEventListener('scroll', evaluate, { passive: true })
		evaluate() // handle "already at bottom" on mount / recheckKey change
		return () => {
			clear()
			scrollEl.removeEventListener('scroll', evaluate)
		}
	}, [scrollEl, enabled, thresholdPx, delayMs, recheckKey])
}

/**
 * Debounced live re-probe targets: own home + known communities only. Any other
 * audience (e.g. a person a SUBS was routed to) is skipped. A shown-in-Home
 * community's posts are represented by the Home dot, so only its knocks are probed.
 * An empty `showInHome` means the communities list hasn't loaded yet (fresh login):
 * every non-own target is then probed as a full community rather than dropped.
 */
export function liveProbeTargets(
	targets: Iterable<string>,
	ownIdTag: string | undefined,
	showInHome: Map<string, boolean>
): { idTag: string; isCommunity: boolean; knocksOnly: boolean }[] {
	const out: { idTag: string; isCommunity: boolean; knocksOnly: boolean }[] = []
	for (const t of targets) {
		if (t === ownIdTag) out.push({ idTag: t, isCommunity: false, knocksOnly: false })
		else if (showInHome.size === 0 || showInHome.has(t))
			out.push({ idTag: t, isCommunity: true, knocksOnly: showInHome.get(t) === true })
	}
	return out
}

/**
 * Set to a fresh `{ idTag }` to have `useGlobalUnreadProbe` summarize that community now,
 * bypassing the TTL (its chip count and dots follow).
 */
export const communityProbeRequestAtom = atom<{ idTag: string } | null>(null)

/**
 * App-wide unread probe (Pillar D coverage). Mounted once at the layout level so
 * the nav/sidebar dots populate for every context — home + each community —
 * regardless of which page is open.
 *
 * One `GET /me/summary` per node: the own node with the own token, each community
 * on its OWN node via a proxy token (a federated community's posts live only
 * there). `activity.feed` counts visible POST/REPOST rows newer than the watermark
 * (own node: the merged home feed). Community summaries also carry the member's
 * knocks, notification counts and CONN request counts, stored on its `CommunityRef`.
 *
 * Cadence: own node at load, 3 s after a relevant own-bus `action` frame and on bus
 * reconnect — no timers. Communities at load (3 at a time), on focus / visible
 * (the 60 s TTL throttles each), every 5 min while visible, every 60 s for the
 * active one, and 4 s after an own-bus POST/REPOST/SUBS naming that community.
 *
 * When a context has no watermark yet, the count is computed against a week-ago
 * floor so a fresh deployment shows recent content as unread — but the marker is
 * NOT persisted here (compute-only; FeedApp owns persistence, writing the
 * bootstrap marker only once the user opens that context's feed).
 */
export function useGlobalUnreadProbe(): void {
	const { api } = useApi()
	const [auth] = useAuth()
	const { communities } = useCommunitiesList()
	const { getTokenFor, getClientFor } = useApiContext()
	const setUnread = useSetAtom(unreadCountAtom)
	const setReadPosition = useSetAtom(readPositionAtom)
	const setSeedLoaded = useSetAtom(feedSeedLoadedAtom)
	const setUnreadConversations = useSetAtom(unreadConversationsAtom)
	const activeContext = useAtomValue(activeContextAtom)
	const partnerVersion = useAtomValue(partnerRequestsVersionAtom)
	const reconnect = useAtomValue(wsReconnectAtom)
	const store = useStore()

	const ownIdTag = auth?.idTag
	const activeCommunity = activeContext?.type === 'community' ? activeContext.idTag : undefined
	// `communities` is a fresh array on every refresh (`loadCommunities` always
	// rebuilds it), so the probes read it through a ref and the effect below is
	// keyed on what changes the probe set: the idTags and their `showInHome`.
	const communitiesRef = React.useRef(communities)
	communitiesRef.current = communities
	const communitiesKey = React.useMemo(
		() =>
			communities
				.map((c) => `${c.idTag}:${c.showInHome}`)
				.sort()
				.join(','),
		[communities]
	)
	// idTag → showInHome lookup, refreshed each render so the live WS re-probe
	// handler (which reads it from a ref) sees the current toggle state.
	const showInHomeRef = React.useRef<Map<string, boolean>>(new Map())
	showInHomeRef.current = new Map(communities.map((c) => [c.idTag, c.showInHome]))

	// Per-target last successful probe time (epoch ms), for the TTL guard below.
	const lastProbedRef = React.useRef<Map<string, number>>(new Map())
	// TTL key → sequence of the probe that owns it (in flight): focus and visibilitychange
	// fire together, and a forced probe takes the key over from a running one.
	const inFlightRef = React.useRef<Map<string, number>>(new Map())
	const probeSeqRef = React.useRef(0)
	// `partnerRequestsVersionAtom` bumps this probe made itself (not a user action) since
	// `afterPartnerRequestChange` last ran.
	const selfBumpsRef = React.useRef(0)
	// Read after an await: a summary of the previous identity must not write its counts
	const ownIdTagRef = React.useRef(ownIdTag)
	ownIdTagRef.current = ownIdTag

	// Summarize a single target (own home or one community) and store its counts.
	const probeTarget = React.useCallback(
		async (
			idTag: string,
			community: boolean,
			opts?: { force?: boolean; knocksOnly?: boolean }
		) => {
			if (!api || !idTag) return
			// A shown-in-Home community probes knocks only, under its own TTL key, so a
			// later shown→hidden toggle still re-probes posts immediately.
			const ttlKey = opts?.knocksOnly ? `${idTag}:knocks` : idTag
			// Skip if probed recently or already in flight, unless a live push forces it.
			const last = lastProbedRef.current.get(ttlKey) ?? 0
			if (
				!opts?.force &&
				(Date.now() - last < PROBE_TTL_MS || inFlightRef.current.has(ttlKey))
			)
				return
			const seq = ++probeSeqRef.current
			inFlightRef.current.set(ttlKey, seq)
			const startedAt = Date.now()
			// A summary of the previous identity must not write its counts
			const startIdentity = ownIdTagRef.current
			try {
				// Community: `readAt` came with `loadCommunities`, but is refreshed only
				// there, so a later local read position wins over it. Own node: the
				// profile GET is the only source of the Home `readAt`, fetched once; after
				// that the local watermark is current.
				let since: number
				let seedTs = 0
				if (community) {
					const c = communitiesRef.current.find((x) => x.idTag === idTag)
					seedTs = createdAtToSeconds(c?.readAt)
					since = Math.max(seedTs, store.get(readPositionAtom)[`feed:${idTag}`] ?? 0)
				} else if (store.get(feedSeedLoadedAtom)[idTag]) {
					since = store.get(readPositionAtom)[`feed:${idTag}`] ?? 0
				} else {
					const profile = await api.profiles.get(idTag)
					since = createdAtToSeconds(profile?.feedState?.readAt)
					seedTs = since
				}
				// Seed FeedApp's watermark (forward-only) so it needn't re-fetch the
				// profile when the context is opened, and mark it ready.
				if (seedTs > 0) {
					const k = `feed:${idTag}`
					setReadPosition((prev) => {
						const cur = prev[k] ?? 0
						return seedTs > cur ? { ...prev, [k]: seedTs } : prev
					})
				}
				setSeedLoaded((prev) => (prev[idTag] ? prev : { ...prev, [idTag]: true }))
				if (!since) {
					// No watermark yet → count against a week-ago floor (compute-only;
					// FeedApp persists the bootstrap marker when the feed is opened).
					since = nowSeconds() - INITIAL_UNREAD_WINDOW_SEC
				}
				// Connected communities are an established relationship, so
				// `explicit:true` bypasses the passive-trust gate.
				let client: ApiClient | null = api
				if (community) {
					const tok = await getTokenFor(idTag, { explicit: true })
					if (!tok) return
					client = getClientFor(idTag, { token: tok.token })
				}
				if (!client) return
				// A shown-in-Home community's posts are on the Home dot: no `since`, so
				// only its knocks (absent on a personal node) light its own dot.
				const sum = await client.profile.summary(
					opts?.knocksOnly ? undefined : { since: { feed: secondsToIso(since) } }
				)
				// A newer (forced) probe of this target owns the writes
				if (inFlightRef.current.get(ttlKey) !== seq) return
				if (ownIdTagRef.current !== startIdentity) return
				const count = (sum.activity?.feed?.count ?? 0) > 0 || (sum.knocks ?? 0) > 0 ? 1 : 0
				lastProbedRef.current.set(ttlKey, Date.now())
				setUnread((prev) => (prev[idTag] === count ? prev : { ...prev, [idTag]: count }))
				if (!community) {
					setUnreadConversations(sum.unreadConversations)
					if (sum.notifications)
						setHomeNotificationCounts(store, sum.notifications, startedAt)
					return
				}
				const list = store.get(communitiesAtom)
				const cur = list.find((c) => c.idTag === idTag)
				if (!cur) return
				const conn = sum.connRequests
				const n = sum.notifications
				store.set(
					communitiesAtom,
					list.map((c) =>
						c === cur
							? {
									...c,
									summary: { notifications: n, connRequests: conn },
									unreadCount: n ? n.pending + n.unseen : 0
								}
							: c
					)
				)
				// New or gone CONN requests: the partner lists reload on the version.
				const prevConn = cur.summary?.connRequests
				if (
					(prevConn?.members ?? 0) !== (conn?.members ?? 0) ||
					(prevConn?.partners ?? 0) !== (conn?.partners ?? 0)
				) {
					selfBumpsRef.current++
					store.set(partnerRequestsVersionAtom, store.get(partnerRequestsVersionAtom) + 1)
				}
			} catch (err) {
				// Best-effort: leave the prior value; lastProbed stays unset, so the next
				// trigger retries.
				console.warn('[unread] probe failed:', idTag, err)
				// The bell's counts must not freeze when the own summary fails
				if (!community && api && inFlightRef.current.get(ttlKey) === seq) {
					api.notifications
						.count()
						.then((c) => {
							if (ownIdTagRef.current === startIdentity && idTag === startIdentity)
								setHomeNotificationCounts(store, c, startedAt)
						})
						.catch(() => {})
				}
			} finally {
				if (inFlightRef.current.get(ttlKey) === seq) inFlightRef.current.delete(ttlKey)
			}
		},
		[
			api,
			store,
			getTokenFor,
			getClientFor,
			setUnread,
			setReadPosition,
			setSeedLoaded,
			setUnreadConversations
		]
	)

	const probeCommunity = React.useCallback(
		(c: { idTag: string; showInHome: boolean }, force = false) => {
			if (c.showInHome) {
				// Shown in Home → its posts are already represented by the Home
				// dot, so only knocks light its own dot (the knocks-only probe sets
				// it, so a hidden→shown toggle drops a posts-only dot). Clear the
				// posts lastProbed so a later shown→hidden toggle re-probes immediately.
				lastProbedRef.current.delete(c.idTag)
				return probeTarget(c.idTag, true, { knocksOnly: true, force })
			}
			return probeTarget(c.idTag, true, { force })
		},
		[probeTarget]
	)

	const probeCommunities = React.useCallback(
		() =>
			runWithLimit(
				communitiesRef.current.map((c) => () => probeCommunity(c)),
				3
			),
		[probeCommunity]
	)

	const probeAll = React.useCallback(async () => {
		if (!api || !ownIdTag) return
		await probeTarget(ownIdTag, false)
		await probeCommunities()
	}, [api, ownIdTag, probeTarget, probeCommunities])

	// `communitiesKey` is the trigger; probeAll reads the list from a ref
	React.useEffect(() => {
		probeAll()
	}, [probeAll, communitiesKey])

	// Hold the latest closures in refs so timers and frame handlers call them.
	const probeTargetRef = React.useRef(probeTarget)
	probeTargetRef.current = probeTarget
	const probeCommunityRef = React.useRef(probeCommunity)
	probeCommunityRef.current = probeCommunity
	const probeCommunitiesRef = React.useRef(probeCommunities)
	probeCommunitiesRef.current = probeCommunities
	const activeCommunityRef = React.useRef(activeCommunity)
	activeCommunityRef.current = activeCommunity

	const probeActive = React.useCallback((force: boolean) => {
		const c = communitiesRef.current.find((x) => x.idTag === activeCommunityRef.current)
		if (c) probeCommunityRef.current(c, force)
	}, [])

	// Communities: on focus / becoming visible and every 5 min while visible. The
	// 60 s TTL keeps focus bursts to one summary per community.
	React.useEffect(function refreshCommunities() {
		const refresh = () => {
			if (document.visibilityState === 'visible') probeCommunitiesRef.current()
		}
		const timer = setInterval(refresh, 5 * 60_000)
		window.addEventListener('focus', refresh)
		document.addEventListener('visibilitychange', refresh)
		return () => {
			clearInterval(timer)
			window.removeEventListener('focus', refresh)
			document.removeEventListener('visibilitychange', refresh)
		}
	}, [])

	// The active community every 60 s while visible (forced: the timer equals the TTL).
	React.useEffect(
		function refreshActive() {
			if (!activeCommunity) return
			const timer = setInterval(() => {
				if (document.visibilityState === 'visible') probeActive(true)
			}, 60_000)
			return () => clearInterval(timer)
		},
		[activeCommunity, probeActive]
	)

	// A partnership/membership request was answered or sent (`partnerRequestsVersionAtom`
	// bump that this probe did not make): every community refreshes now, bypassing the TTL
	// (the bump may come from a non-active one, e.g. its profile page).
	const seenVersionRef = React.useRef(partnerVersion)
	React.useEffect(
		function afterPartnerRequestChange() {
			const delta = partnerVersion - seenVersionRef.current
			seenVersionRef.current = partnerVersion
			const self = selfBumpsRef.current
			selfBumpsRef.current = 0
			if (delta <= self) return
			lastProbedRef.current.clear()
			probeCommunitiesRef.current()
		},
		[partnerVersion]
	)

	// A TTL-bypassing summary of one community, asked for from outside (community inbox).
	const probeRequest = useAtomValue(communityProbeRequestAtom)
	React.useEffect(
		function onProbeRequest() {
			if (!probeRequest) return
			const c = communitiesRef.current.find((x) => x.idTag === probeRequest.idTag)
			if (c) probeCommunityRef.current(c, true)
		},
		[probeRequest]
	)

	// Own node: one summary on every bus reconnect (frames may have been missed).
	React.useEffect(
		function afterReconnect() {
			if (!reconnect || !ownIdTagRef.current) return
			probeTargetRef.current(ownIdTagRef.current, false, { force: true })
		},
		[reconnect]
	)

	// Debounced re-probes on live own-bus `action` frames (avoid a storm). Own node,
	// 3 s: POST/REPOST without a community audience (home feed), MSG and CONV:UPD
	// (`unreadConversations`). Communities, 4 s: POST/REPOST/SUBS naming a community
	// audience — every audience affected during the window, bypassing the TTL.
	const pendingAudiencesRef = React.useRef<Set<string>>(new Set())
	const ownTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
	const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null)
	useWsBus({ types: ['action'] }, function handleAction(msg) {
		const action = msg.data as ActionView
		const own = ownIdTagRef.current
		const aud = action.audience?.idTag
		const post = action.type === 'POST' || action.type === 'REPOST'
		if (
			action.type === 'MSG' ||
			(action.type === 'CONV' && action.subType === 'UPD') ||
			(post && (!aud || aud === own))
		) {
			if (!own || ownTimerRef.current) return
			ownTimerRef.current = setTimeout(() => {
				ownTimerRef.current = null
				const id = ownIdTagRef.current
				if (id) probeTargetRef.current(id, false, { force: true })
			}, 3000)
			return
		}
		// SUBS: a join/knock routed to a community (audience) may change its knock dot.
		if (!aud || aud === own || (!post && action.type !== 'SUBS')) return
		pendingAudiencesRef.current.add(aud)
		if (timerRef.current) return
		timerRef.current = setTimeout(() => {
			timerRef.current = null
			const targets = pendingAudiencesRef.current
			pendingAudiencesRef.current = new Set()
			// A live POST/REPOST/SUBS is real new content → bypass the TTL.
			for (const { idTag, isCommunity, knocksOnly } of liveProbeTargets(
				targets,
				ownIdTagRef.current,
				showInHomeRef.current
			)) {
				probeTargetRef.current(idTag, isCommunity, {
					force: true,
					...(knocksOnly && { knocksOnly: true })
				})
			}
		}, 4000)
	})
	React.useEffect(
		() => () => {
			if (timerRef.current) clearTimeout(timerRef.current)
			if (ownTimerRef.current) clearTimeout(ownTimerRef.current)
		},
		[]
	)
}

// vim: ts=4
