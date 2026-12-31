// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type ApiClient, getApiClient, getAppBus, hasApiToken } from '@cloudillo/core'
import { type CrdtPersistence, docEvents, openYDoc } from '@cloudillo/crdt'
import { atom, useAtom } from 'jotai'
import * as React from 'react'
import { getI18n } from 'react-i18next'
import { useLocation } from 'react-router-dom'
import type { WebsocketProvider } from 'y-websocket'
import * as Y from 'yjs'

export { useOnline } from './online.js'

// useAuth() //
///////////////
export interface AuthState {
	tnId: number
	idTag?: string
	name?: string
	profilePic?: string
	roles?: string[]
	token?: string
}

/**
 * Underlying auth state atom. Exposed for `store.get(authAtom)` reads from
 * imperative call sites (e.g. inside `useCallback`s that should not
 * re-subscribe on every token rotation). For component-level subscriptions,
 * use `useAuth()` — that remains the supported reactive path.
 */
export const authAtom = atom<AuthState | null | undefined>(undefined)

export function useAuth() {
	return useAtom(authAtom)
}

// useAPI() //
//////////////
export interface ApiState {
	idTag?: string
}

export const apiAtom = atom<ApiState>({})

/**
 * Hook for type-safe API client
 *
 * Returns a fully type-safe API client with all endpoints typed.
 * Also allows setting the idTag for initial login flow.
 *
 * IMPORTANT — this hook does NOT install `auth.token` on the client. The client
 * comes from the process-wide registry in `@cloudillo/core`
 * (`libs/core/src/api-registry.ts`), and whoever owns the session must call
 * `setApiToken(idTag, token)` before (or as) it populates `authAtom` — the
 * shell's auth flow, or `getAppBus().init()` inside an app iframe. An app that
 * populates `authAtom` itself and never calls `setApiToken` gets an anonymous
 * client and 401s; `authenticated` below reports that honestly, since it asks
 * the client rather than the atom.
 *
 * @example
 * ```typescript
 * const { api, setIdTag } = useApi()
 *
 * // Set idTag if needed (e.g., from .well-known endpoint)
 * if (idTagFromServer) {
 *   setIdTag(idTagFromServer)
 * }
 *
 * if (!api) return <div>Not authenticated</div>
 *
 * // Get login token
 * const result = await api.auth.getLoginToken()
 *
 * // List files
 * const files = await api.files.list({ tag: 'vacation' })
 *
 * // Create action
 * const action = await api.actions.create({
 *   type: 'POST',
 *   content: 'Hello!'
 * })
 * ```
 */
export interface ApiHook {
	api: ApiClient | null
	authenticated: boolean
	setIdTag: (idTag: string) => void
}

// idTags already reported by the diagnostic in `useApi()` — one warning each,
// however many components mount.
const tokenWarned = new Set<string>()

/**
 * The client for one idTag, plus whether it will send a live bearer.
 *
 * `idTag` overrides the default resolution (`apiAtom` then `authAtom`), which is
 * what the shell's `useContextAwareApi` passes the active context through. Pass
 * `null` for "explicitly no client" — the caller knows it is still booting.
 * Omitting the argument keeps the plain home-client behaviour.
 */
export function useApi(idTag?: string | null): ApiHook {
	const [auth] = useAuth()
	const [apiState, setApiState] = useAtom(apiAtom)

	const resolved = idTag !== undefined ? idTag : apiState.idTag || auth?.idTag

	// One ApiClient per idTag, from the process-wide registry. The token is put
	// there by the shell's auth flow or, inside an app iframe, by the app bus —
	// both write through `setApiToken`, so this hook never writes one itself.
	// See libs/core/src/api-registry.ts.
	const api = React.useMemo(() => (resolved ? getApiClient(resolved) : null), [resolved])

	const setIdTag = React.useCallback((idTag: string) => setApiState({ idTag }), [setApiState])
	// "Will `api` send a live bearer?" — `!!auth?.token` would say yes for a token
	// the returned client never received, or one that has since expired. Not
	// memoized: it is an expiry comparison, so the answer goes stale with the
	// passage of time rather than with any input a dep array could list.
	const authenticated = resolved ? hasApiToken(resolved) : false

	// Diagnostic for the contract above: an authenticated `authAtom` whose token
	// never reached the registry means every request goes out anonymous. In an
	// effect, not during render — by then both writers have run.
	//
	// Default resolution only: a caller naming its own idTag is routinely pointed
	// at a foreign profile the user never trusted, which legitimately has no
	// registered token.
	React.useEffect(() => {
		if (idTag !== undefined) return
		if (!resolved) return
		if (hasApiToken(resolved)) {
			// Re-arm, or the Set silences a genuine regression appearing after a
			// logout/login cycle.
			tokenWarned.delete(resolved)
			return
		}
		if (!auth?.token) return
		if (tokenWarned.has(resolved)) return
		tokenWarned.add(resolved)
		console.warn(
			`[useApi] No API token registered for "${resolved}" — requests will be anonymous. ` +
				'Call setApiToken(idTag, token) from whoever owns the session.'
		)
	}, [idTag, resolved, auth?.token])

	return React.useMemo(
		() => ({
			api,
			authenticated,
			setIdTag
		}),
		[api, authenticated, setIdTag]
	)
}

interface UseCloudillo {
	token?: string
	ownerTag: string
	fileId?: string
	idTag?: string
	/**
	 * Whether `idTag` is a signed-in user rather than the owner tag a share-link
	 * guest falls back to. Publish an identity only when this is true.
	 */
	authenticated: boolean
	/**
	 * The shell's current theme. Tracks `theme:update`, so anything that copies it
	 * into its own state (an embedded editor's theme prop) or derives a colour from
	 * it re-renders on a live theme switch.
	 */
	darkMode: boolean
	/** The theme's name (`opaque`, `glass`), tracked likewise */
	theme: string
	tnId?: number
	roles?: string[]
	access?: 'read' | 'comment' | 'write'
	displayName?: string
	params?: string
	parsedParams: URLSearchParams
}

export function useCloudillo(appNameArg?: string): UseCloudillo {
	const location = useLocation()
	const [auth, setAuth] = useAuth()
	const [appName, _setAppName] = React.useState(appNameArg || '')
	const [fileId, setFileId] = React.useState<string | undefined>(undefined)
	const [ownerTag, setOwnerTag] = React.useState<string | undefined>(undefined)

	React.useEffect(
		function () {
			const [ownerTag, fileId] = location.hash.slice(1).split(':')
			setOwnerTag(ownerTag)
			setFileId(fileId)
		},
		[location.hash]
	)

	React.useEffect(
		function () {
			;(async function init() {
				try {
					const bus = getAppBus()
					const state = await bus.init(appName)
					if (state.language) void getI18n()?.changeLanguage(state.language)
					setAuth({
						idTag: state.idTag,
						tnId: state.tnId ?? 0,
						roles: state.roles,
						token: state.accessToken
					})
					// Note: bus.init() automatically calls notifyReady('auth')
				} catch (e) {
					console.error('useCloudillo INIT ERROR', e)
					// Offline fallback: use whatever state the bus has
					// (may have been set by auth:init.push before timeout)
					const bus = getAppBus()
					bus.assumeOfflineAccess()
					const partialState = bus.getState()
					if (partialState.idTag) {
						setAuth({
							idTag: partialState.idTag,
							tnId: partialState.tnId ?? 0,
							roles: partialState.roles,
							token: partialState.accessToken
						})
					} else {
						// Neither push nor response arrived — derive idTag from URL hash
						const [hashOwnerTag] = location.hash.slice(1).split(':')
						if (hashOwnerTag) {
							setAuth({
								idTag: hashOwnerTag,
								tnId: 0,
								roles: undefined,
								token: partialState.accessToken
							})
							bus.notifyReady('auth')
						}
					}
				}
			})()
		},
		[appName]
	)

	// A later `auth:init.push` can change WHO we are — the shell corrects a
	// share-link mount once auth resolves, and a sign-in or context switch does
	// the same mid-session. The memo below reads the bus directly, so without this
	// it would keep returning the mount-time identity and every consumer would go
	// on publishing it. Fires only when `idTag`, `authenticated` or `displayName`
	// actually moved — never on a token rotation.
	const [identityVersion, setIdentityVersion] = React.useState(0)
	React.useEffect(() => getAppBus().onIdentityChange(() => setIdentityVersion((v) => v + 1)), [])

	// Same story for the theme: `applyTheme()` flips the body classes on its own,
	// but anything reading `darkMode` in JS — a colour derived per render, an
	// editor handed the theme as a prop — needs the tree to re-render.
	const [themeVersion, setThemeVersion] = React.useState(0)
	React.useEffect(() => getAppBus().onThemeChange(() => setThemeVersion((v) => v + 1)), [])

	// The shell renews the token behind our back; `auth.token` feeds every `?token=` URL.
	// `auth` null means init hasn't settled; dropping the rotation then is safe because both
	// init paths read the bus's current token when they `setAuth`.
	React.useEffect(
		() =>
			getAppBus().onTokenChange((token) =>
				setAuth((a) => (a && a.token !== token ? { ...a, token } : a))
			),
		[]
	)

	// `token` rotates (every renewal yields a new struct): read it through a ref in effects
	// that refetch or re-init, rather than keying them on it.
	const struct = React.useMemo(() => {
		const bus = getAppBus()
		return {
			token: auth?.token,
			ownerTag: ownerTag || '',
			fileId,
			idTag: bus.idTag,
			authenticated: bus.authenticated,
			darkMode: bus.darkMode,
			theme: bus.theme,
			roles: bus.roles,
			access: bus.access,
			displayName: bus.displayName,
			params: bus.params,
			parsedParams: bus.parsedParams
		}
	}, [auth, ownerTag, fileId, identityVersion, themeVersion])

	return struct
}

// Lives in `theme.ts` so the router-free `doc-bar` entry point can export it
// too; surfaced here because this is where a caller looks for it.
export { useDarkMode } from './theme.js'

export function useCloudilloEditor(appName: string) {
	const location = useLocation()
	const docId = location.hash.slice(1)
	const cl = useCloudillo(appName)
	// One Y.Doc per document: `openYDoc` attaches persistence and a provider to whatever doc
	// it is handed without clearing it, so reusing an instance across a docId change merges
	// the two documents into each other. A keyed ref rather than render-phase `useState`
	// because `new Y.Doc()` is a side effect, and a retried render must reuse the doc the
	// discarded one minted rather than mint a second. `superseded` lives on the entry so each
	// effect run reasons about its own doc instead of reading the ref back at teardown.
	//
	// correct only while `docId` arrives synchronously. Feeding this hook a
	// `useDeferredValue`/transition-ed docId would let a discarded render flip `superseded`
	// on the committed entry. Upgrade path if that ever happens: mint the doc inside the
	// effect and return `Y.Doc | undefined`, which is a breaking change for the three
	// consumers (apps/{ideallo,prezillo}/src/hooks/use*Document.ts, apps/calcillo/src/app.tsx).
	const docKey = `${cl.idTag ?? ''}|${docId}`
	const docRef = React.useRef<{ key: string; doc: Y.Doc; superseded: boolean } | undefined>(
		undefined
	)
	if (docRef.current?.key !== docKey) {
		// The render that replaces an entry is the one that knows it is finished with it.
		if (docRef.current) docRef.current.superseded = true
		docRef.current = { key: docKey, doc: new Y.Doc(), superseded: false }
	}
	const docEntry = docRef.current
	const yDoc = docEntry.doc
	const [provider, setProvider] = React.useState<WebsocketProvider | undefined>(undefined)
	const [synced, setSynced] = React.useState(false)
	// The server is converting the document: what is typed before the next sync may be lost
	const [converting, setConverting] = React.useState(false)
	const [error, setError] = React.useState<{ code: number; reason?: string } | null>(null)

	React.useEffect(
		function () {
			// A dep change means a DIFFERENT document (or identity), and nothing the previous
			// one left behind describes it: a stale error outlives navigating away, a stale
			// `synced === true` reports the new document ready before it is, and the stale
			// provider — already destroyed by the cleanup — would have awareness/presence
			// consumers writing to a dead socket whenever the new document fails to open.
			setError(null)
			setSynced(false)
			setConverting(false)
			setProvider(undefined)

			// Track if cleanup has run to prevent state updates after unmount
			let isMounted = true
			let currentProvider: WebsocketProvider | undefined
			let currentPersistence: CrdtPersistence | undefined
			let handleSync: ((isSynced: boolean) => void) | undefined

			if (cl.idTag && docId) {
				;(async function initDoc() {
					const { provider, persistence, offlineCached } = await openYDoc(yDoc, docId)

					// Check if component unmounted during async operation
					if (!isMounted) {
						void persistence.destroy()
						provider.destroy()
						return
					}

					currentProvider = provider
					currentPersistence = persistence
					setProvider(provider)

					const bus = getAppBus()

					// Both stay until `provider.destroy()`: a conversion can come at any time
					docEvents(provider).on('converting', () => setConverting(true))
					provider.on('sync', (isSynced: boolean) => {
						if (isSynced) setConverting(false)
					})

					// Listen for connection-close events (440x errors from CRDT server)
					const handleConnectionClose = (event: CloseEvent | null) => {
						if (isMounted && event && event.code >= 4400 && event.code < 4500) {
							setError({ code: event.code, reason: event.reason || undefined })
						}
					}
					provider.on('connection-close', handleConnectionClose)

					if (offlineCached) {
						// Offline with cached data: immediately mark as ready
						setSynced(true)
						bus.notifyReady('synced')

						// Still register sync handler for when we come back online
						handleSync = (isSynced: boolean) => {
							if (isSynced && isMounted) {
								provider.off('sync', handleSync!)
							}
						}
						provider.on('sync', handleSync)
					} else {
						// Normal online flow
						handleSync = (isSynced: boolean) => {
							if (isSynced && isMounted) {
								setSynced(true)
								provider.off('sync', handleSync!)
								bus.notifyReady('synced')
							}
						}

						if (provider.synced) {
							setSynced(true)
							bus.notifyReady('synced')
						} else {
							provider.on('sync', handleSync)
						}
					}
				})().catch((err) => {
					// Without this the rejection is unhandled and the editor sits on its
					// loading screen forever: `synced` never flips, `error` stays null. A
					// malformed owner tag in the hash is one way in — `getCrdtUrl` yields a
					// string `new WebSocket` throws on, inside the provider constructor.
					console.error('[Cloudillo] Failed to open document:', err)
					// Code 0, outside the 4400-4499 band `handleConnectionClose` reports:
					// those are CRDT server close codes and callers may yet map them.
					if (isMounted) setError({ code: 0, reason: (err as Error).message })
				})
			}

			// Cleanup function
			return () => {
				isMounted = false

				// Remove sync listener if still registered
				if (currentProvider && handleSync) {
					currentProvider.off('sync', handleSync)
				}

				// Compact and stop persisting updates. Fire-and-forget: React
				// cleanup is synchronous, so we can't await the final compact
				// here. The Promise still chains errors into the console; for
				// guaranteed flush-on-leave, callers should also wire up a
				// visibilitychange / beforeunload handler that awaits this.
				if (currentPersistence) {
					void currentPersistence.destroy()
				}

				// Destroy the provider (closes WebSocket, removes all listeners)
				if (currentProvider) {
					currentProvider.destroy()
				}

				// Only a doc a later render has explicitly finished with. On unmount — and
				// on a StrictMode remount — nothing superseded it and the next effect run
				// will be handed it, so destroying here would hand that run a dead document.
				// A doc with no provider and no persistence holds nothing but memory.
				if (docEntry.superseded) yDoc.destroy()
			}
		},
		// Primitives, deliberately — NOT `cl`. `useCloudillo` returns a fresh
		// object whenever the identity changes, so depending on it would tear down
		// the Y.Doc and reconnect the provider on a bare `authenticated` flip.
		// `docEntry` changes exactly when the other two do, so it adds no re-runs; it is
		// listed to make the value the closure captures honest.
		[cl.idTag, docId, docEntry]
	)

	return {
		...cl,
		yDoc,
		provider,
		synced,
		converting,
		error
	}
}

// useInfiniteScroll() //
/////////////////////////

export interface UseInfiniteScrollOptions<T> {
	/**
	 * Function to fetch a page of data.
	 *
	 * `signal` aborts when the deps change or the hook unmounts — forward it into
	 * the request so a superseded page stops travelling the wire instead of merely
	 * having its answer discarded. An `AbortError` raised through it is swallowed,
	 * never surfaced as `error`.
	 */
	fetchPage: (
		cursor: string | null,
		limit: number,
		signal?: AbortSignal
	) => Promise<{
		items: T[]
		/** Opaque cursor of the next page (`meta.next`); absent on the last page */
		next?: string
		/** Set when the page came from a local cache instead of the network */
		isOffline?: boolean
	}>
	/** Items per page (default: 20) */
	pageSize?: number
	/** Dependencies that trigger a reset when changed */
	deps?: React.DependencyList
	/** Whether infinite scroll is enabled (default: true) */
	enabled?: boolean
	/** Seed state (e.g. a snapshot restored on Back) — read on mount only; no first fetch. */
	initial?: { items: T[]; cursor: string | null; hasMore: boolean }
}

export interface UseInfiniteScrollReturn<T> {
	/** All loaded items */
	items: T[]
	/** Whether initial load is in progress */
	isLoading: boolean
	/** A first page for the current `deps` is expected but has not settled yet. */
	isPending: boolean
	/** Whether more pages are being fetched */
	isLoadingMore: boolean
	/** Error from last fetch */
	error: Error | null
	/** Whether the last page was served from a local cache (stale data) */
	isOffline: boolean
	/** Whether there are more items to load */
	hasMore: boolean
	/** Cursor of the next page (null before the first page and after the last) */
	cursor: string | null
	/** Function to load next page */
	loadMore: () => void
	/** Function to reset and reload */
	reset: () => void
	/** Function to prepend items (for real-time updates) */
	prepend: (newItems: T[]) => void
	/** Function to patch in-place: replaces the first item matching `match` with `next`, or with
	 *  `next(prev)` so a caller can merge against the CURRENT item rather than a render-time
	 *  snapshot. */
	updateItem: (match: (item: T) => boolean, next: T | ((prev: T) => T)) => void
	/** Ref to attach to scroll sentinel element */
	sentinelRef: React.RefObject<HTMLDivElement | null>
}

/**
 * Hook for cursor-based infinite scroll pagination
 *
 * Uses IntersectionObserver for efficient scroll detection.
 * Accumulates items across pages and provides prepend() for real-time updates.
 *
 * @example
 * ```typescript
 * const { items, isLoading, hasMore, sentinelRef } = useInfiniteScroll({
 *   fetchPage: async (cursor, limit) => {
 *     const result = await api.files.listPaginated({ cursor, limit })
 *     return { items: result.data, next: result.meta.next }
 *   },
 *   pageSize: 30,
 *   deps: [folderId, sortField]
 * })
 *
 * return (
 *   <div>
 *     {items.map(item => <Item key={item.id} item={item} />)}
 *     <div ref={sentinelRef} /> // Triggers loadMore when visible
 *   </div>
 * )
 * ```
 */
export function useInfiniteScroll<T>(
	options: UseInfiniteScrollOptions<T>
): UseInfiniteScrollReturn<T> {
	const { fetchPage, pageSize = 20, deps = [], enabled = true, initial } = options

	const [items, setItems] = React.useState<T[]>(initial?.items ?? [])
	const [cursor, setCursor] = React.useState<string | null>(initial?.cursor ?? null)
	const [isLoading, setIsLoading] = React.useState(false)
	const [isLoadingMore, setIsLoadingMore] = React.useState(false)
	const [error, setError] = React.useState<Error | null>(null)
	const [isOffline, setIsOffline] = React.useState(false)
	const [hasMore, setHasMore] = React.useState(initial?.hasMore ?? true)
	// True from the synchronous deps reset until the first page for those deps
	// settles. `isLoading` cannot express this: the reset clears it during render and
	// the initial-load effect sets it only a commit later, so a consumer branching on
	// `!items.length && !isLoading` flashes its empty state on every deps change.
	const [isPending, setIsPending] = React.useState(enabled && !initial)

	const sentinelRef = React.useRef<HTMLDivElement | null>(null)
	const isMountedRef = React.useRef(true)
	const fetchingRef = React.useRef(false)
	const epochRef = React.useRef(0)
	/** The in-flight page's controller, so a deps change or unmount can cancel it. */
	const abortRef = React.useRef<AbortController | null>(null)

	// Reset synchronously during render when deps change, so no in-between
	// render commits with the new deps + stale items. See
	// https://react.dev/reference/react/useState#storing-information-from-previous-renders
	const [prevDeps, setPrevDeps] = React.useState<React.DependencyList>(deps)
	const depsChanged =
		deps.length !== prevDeps.length || deps.some((d, i) => !Object.is(d, prevDeps[i]))

	if (depsChanged) {
		setPrevDeps(deps)
		setItems([])
		setCursor(null)
		setHasMore(true)
		setError(null)
		setIsOffline(false)
		setIsLoading(false)
		setIsLoadingMore(false)
		setIsPending(enabled)
		fetchingRef.current = false
		epochRef.current += 1
		// The epoch already discards the answer; this stops the request itself.
		abortRef.current?.abort()
		abortRef.current = null
	}

	// A disabled hook will never schedule a fetch, so nothing else would clear it.
	React.useEffect(() => {
		if (!enabled) setIsPending(false)
	}, [enabled])

	// `isMountedRef` only tracks mount/unmount; deps-change cancellation
	// goes through `epochRef` (bumped in the synchronous reset above,
	// checked in `fetchItems`), which is why this effect has empty deps.
	React.useEffect(() => {
		isMountedRef.current = true
		return () => {
			isMountedRef.current = false
			abortRef.current?.abort()
			abortRef.current = null
		}
	}, [])

	// Fetch function
	const fetchItems = React.useCallback(
		async (currentCursor: string | null) => {
			if (!enabled || fetchingRef.current) return

			const myEpoch = epochRef.current
			fetchingRef.current = true
			const isInitialLoad = currentCursor === null
			const abortCtrl = new AbortController()
			abortRef.current = abortCtrl

			try {
				if (isInitialLoad) {
					setIsLoading(true)
				} else {
					setIsLoadingMore(true)
				}
				setError(null)

				const result = await fetchPage(currentCursor, pageSize, abortCtrl.signal)

				if (!isMountedRef.current || epochRef.current !== myEpoch) return

				setItems((prev) => (isInitialLoad ? result.items : [...prev, ...result.items]))
				setCursor(result.next ?? null)
				setHasMore(!!result.next)
				setIsOffline(!!result.isOffline)
			} catch (err) {
				if (!isMountedRef.current || epochRef.current !== myEpoch) return
				// A cancellation is this hook's own doing, not a failure to report. The
				// epoch guard above covers the deps-change case; an unmount-time abort
				// would otherwise land here.
				if ((err as Error)?.name === 'AbortError') return
				setError(err instanceof Error ? err : new Error('Failed to fetch'))
			} finally {
				if (abortRef.current === abortCtrl) abortRef.current = null
				if (isMountedRef.current && epochRef.current === myEpoch) {
					setIsLoading(false)
					setIsLoadingMore(false)
					// Both arms: a first page that failed has settled too, and `error`
					// describes it from here on.
					setIsPending(false)
					fetchingRef.current = false
				}
			}
		},
		[fetchPage, pageSize, enabled]
	)

	// Initial load
	React.useEffect(() => {
		if (enabled && items.length === 0 && hasMore && !isLoading && !error) {
			fetchItems(null)
		}
	}, [enabled, items.length, hasMore, isLoading, error, fetchItems])

	// Load more function
	const loadMore = React.useCallback(() => {
		if (hasMore && !isLoading && !isLoadingMore && cursor) {
			fetchItems(cursor)
		}
	}, [hasMore, isLoading, isLoadingMore, cursor, fetchItems])

	// Reset function
	const reset = React.useCallback(() => {
		setItems([])
		setCursor(null)
		setHasMore(true)
		setError(null)
		setIsOffline(false)
		fetchingRef.current = false
		// Trigger refetch
		setTimeout(() => fetchItems(null), 0)
	}, [fetchItems])

	// Prepend function (for real-time updates)
	const prepend = React.useCallback((newItems: T[]) => {
		setItems((prev) => [...newItems, ...prev])
	}, [])

	const updateItem = React.useCallback(
		(match: (item: T) => boolean, next: T | ((prev: T) => T)) => {
			setItems((prev) => {
				const idx = prev.findIndex(match)
				if (idx < 0) return prev
				const copy = prev.slice()
				copy[idx] = typeof next === 'function' ? (next as (p: T) => T)(prev[idx]) : next
				return copy
			})
		},
		[]
	)

	// IntersectionObserver for scroll detection
	React.useEffect(() => {
		const sentinel = sentinelRef.current
		if (!sentinel || !enabled) return

		const observer = new IntersectionObserver(
			(entries) => {
				const entry = entries[0]
				if (entry?.isIntersecting && hasMore && !isLoading && !isLoadingMore && !error) {
					loadMore()
				}
			},
			{
				root: null,
				rootMargin: '100px',
				threshold: 0
			}
		)

		observer.observe(sentinel)

		return () => {
			observer.disconnect()
		}
	}, [enabled, hasMore, isLoading, isLoadingMore, error, loadMore])

	return {
		items,
		isLoading,
		isPending,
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
	}
}

// Context menu keys //
///////////////////////

/** A contextmenu fired from the keyboard (Shift+F10 / Menu key) reports 0,0 */
export function isKeyboardContextMenu(e: { clientX: number; clientY: number }): boolean {
	return e.clientX === 0 && e.clientY === 0
}

/** Shift+F10 / Menu key */
export function isContextMenuKey(e: { key: string; shiftKey: boolean }): boolean {
	return e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')
}

// useNearSet() //
//////////////////

/**
 * Keys (`dataset[dataKey]`) of the `selector` elements inside `rootRef` that are within one root
 * height of its viewport. Re-observes when `deps` change.
 */
export function useNearSet(
	rootRef: React.RefObject<HTMLElement | null>,
	selector: string,
	dataKey: string,
	deps: React.DependencyList
): ReadonlySet<string> {
	const [near, setNear] = React.useState<ReadonlySet<string>>(() => new Set())
	React.useEffect(() => {
		const el = rootRef.current
		if (!el) return
		const io = new IntersectionObserver(
			(es) => {
				setNear((prev) => {
					const next = new Set(prev)
					for (const e of es) {
						const k = (e.target as HTMLElement).dataset[dataKey]
						if (!k) continue
						if (e.isIntersecting) next.add(k)
						else next.delete(k)
					}
					return next
				})
			},
			{ root: el, rootMargin: '100% 0px' }
		)
		for (const th of el.querySelectorAll(selector)) io.observe(th)
		return () => io.disconnect()
	}, deps)
	return near
}

// useThrottledCallback() //
////////////////////////////

// Re-exported from its own module so it can be unit-tested in isolation.
export { useThrottledCallback } from './useThrottledCallback.js'

// vim: ts=4
