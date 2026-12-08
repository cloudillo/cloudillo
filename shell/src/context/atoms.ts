// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Multi-Context UI - Jotai Atoms
 *
 * State management atoms for multi-context architecture.
 */

import { type ApiClient, contextKey, type FileView, splitContextKey } from '@cloudillo/core'
import { authAtom } from '@cloudillo/react'
import type { ProfileTrust } from '@cloudillo/types'
import { atom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'

import type { ActiveContext, CommunityRef, ContextSwitchEvent, SidebarState } from './types'

/**
 * Active context atom
 * Represents the currently active community or user profile
 *
 * Default: null (will be initialized to user's own context on auth)
 */
export const activeContextAtom = atom<ActiveContext | null>(null)

/**
 * Per-context `ui.onboarding` value, keyed by idTag.
 *
 * Populated from the per-context settings API right after a context switch
 * completes (or when its proxy token refreshes), and consumed by the activation
 * banner. A value of `'verify-idp'` means the community context's IDP identity
 * has not yet been activated — content-creation CTAs in that context should be
 * disabled. `null` (or absent) means no gating.
 */
export const contextOnboardingAtom = atom<Record<string, string | null>>({})

/**
 * Per-context `idp.enabled` value, keyed by idTag. Three states, not two:
 *
 * - `true` / `false` — an ANSWER from the tenant (`false` also covers 404/403, where the setting is
 *   genuinely unset or unavailable, which is authoritative).
 * - `'unknown'` — the request failed transiently (a 502 mid context switch, a dropped connection).
 *   Nothing was learned. Consumers must NOT read this as `false`: doing so silently ejects a
 *   legitimate IdP provider from `/idp/<community>` until the context is switched again.
 * - absent (`undefined`) — not asked yet.
 *
 * Populated alongside `ui.onboarding` after a context switch (or when the home tenant's UI settings
 * are loaded). Consumed by the shell menu filter to hide the IDP management entry on tenants that
 * are not configured as identity providers.
 */
export const contextIdpEnabledAtom = atom<Record<string, boolean | 'unknown'>>({})

/**
 * Per-context cache for `idp.enabled` with a fetchedAt timestamp.
 *
 * Consulted by `setActiveContext` before issuing the settings GET so that
 * re-entering a context within the staleness window skips the network call.
 * Entries are written through after a successful fetch.
 */
export type ContextIdpEnabledCacheEntry = { value: boolean; fetchedAt: number }
export const contextIdpEnabledCacheAtom = atom<Map<string, ContextIdpEnabledCacheEntry>>(new Map())

/**
 * Roles reported by the proxy-token response, keyed by `contextKey` — a foreign
 * idTag, or `B|A` for B entered wearing community A's hat.
 *
 * The token itself lives in that idTag's `ApiClient` (see
 * `libs/core/src/api-registry.ts`) — this atom holds only what the registry
 * cannot: the roles, and the re-render signal that a token landed. It is written
 * in the same tick as `setApiToken`, so subscribing to it is how a component
 * keeps a `hasApiToken()` read fresh.
 */
export const contextRolesAtom = atom<Map<string, string[]>>(new Map())

/** Capped role a hatted proxy token grants, keyed by `contextKey(B, A)`. Hatted keys only. */
export const contextHatRoleAtom = atom<Map<string, string>>(new Map())

/** Bumped when a partnership request is answered or sent, so its counters reload. */
export const partnerRequestsVersionAtom = atom(0)

/**
 * Communities list
 * All communities the user is a member of
 *
 * Persisted to localStorage for quick loading
 */
export const communitiesAtom = atomWithStorage<CommunityRef[]>('cloudillo:communities', [])

/**
 * Community profiles I am not a member of; a row with `hat` is a partner entered under that
 * hat. The display refs for pinned non-members in `favoriteCommunitiesAtom`, and — hatted
 * rows only — a known context for `isKnownContext`. Never a membership.
 */
export const partnerCommunitiesAtom = atomWithStorage<CommunityRef[]>(
	'cloudillo:partner-communities',
	[]
)

/**
 * The idTag the persisted community lists belong to; read on init so a boot-time
 * mismatch check sees the stored value, not the default.
 */
export const storageOwnerAtom = atomWithStorage<string | null>(
	'cloudillo:storage-owner',
	null,
	undefined,
	{ getOnInit: true }
)

/**
 * Pinned communities
 * Array of context keys (`contextKey(idTag, hat)`: `B` or `B|A`) pinned to the strip; the
 * same community may be pinned several times, bare and/or under different hats.
 *
 * Backend sync handled in hooks - stored via settings API as 'ui.pinned_communities'
 */
export const favoritesAtom = atom<string[]>([])

/** Context key → swatch key (`context-colors.ts`). Synced as 'ui.context_colors'. */
export const contextColorsAtom = atom<Record<string, string>>({})

/**
 * Recent contexts (LRU)
 * Array of idTags in order of recent access (most recent first)
 * Limited to 10 entries
 *
 * Persisted to localStorage
 */
export const recentContextsAtom = atomWithStorage<string[]>('cloudillo:recent-contexts', [])

/**
 * Sidebar state
 *
 * Persisted to localStorage
 */
export const sidebarAtom = atomWithStorage<SidebarState>('cloudillo:sidebar', {
	isOpen: false,
	isPinned: true
})

/**
 * Whether the sidebar / mobile sheet is open. Kept out of `sidebarAtom` so it is never
 * persisted: a reload must not reopen the sheet. A stored `isOpen` is ignored.
 */
export const sidebarOpenAtom = atom(false)

/**
 * Last context switch event
 * Used for analytics and debugging
 */
export const lastContextSwitchAtom = atom<ContextSwitchEvent | null>(null)

/**
 * Context switching in progress flag
 * True while switching contexts
 */
export const contextSwitchingAtom = atom<boolean>(false)

/**
 * The idTag a URL asked for that the user has not consented to yet.
 *
 * `CtxProvider` parks an unknown context here instead of switching to it — entering it
 * would mint an identified proxy token for a server the user never chose. The confirm
 * banner (`unknown-context-banner.tsx`) is the only reader.
 */
export const pendingContextAtom = atom<string | undefined>(undefined)

/**
 * Session-scoped trust decisions for foreign profiles.
 *
 * Values:
 *   'S' — "this session": proxy token may be attached to passive reads for this tab
 *   'X' — "continue anonymous": proxy token must NOT be attached, even if persisted trust is 'always'
 *
 * A map entry for a given idTag takes precedence over the persisted `profiles.trust` field
 * for the lifetime of the tab. Cleared on reload.
 */
export const sessionTrustAtom = atom<Map<string, 'S' | 'X'>>(new Map())

/**
 * Known-value cache of the persisted `profiles.trust` column, keyed by foreign idTag.
 *
 * A key is present only when the server has told us `'always'` or `'never'` for that profile.
 * Missing keys mean "unknown or unset" — both are treated as "ask" by the fetch gate.
 *
 * Populated from profile responses (list, get, settings page) via
 * `useProfileTrust().rememberStoredTrust`, and kept in sync with setTrust mutations.
 */
export const storedTrustAtom = atom<Map<string, ProfileTrust>>(new Map())

/**
 * Broadcast channel for a single refreshed FileView. Written by the
 * MicrofrontendContainer access-conflict handler after a successful
 * `api.files.refresh()` call; read by `useFileList` (and any other file
 * list consumer) to patch the row in place without a full re-fetch.
 *
 * Writers bump `version` monotonically (using a functional setter) and
 * supply the new `file`. Consumers track the last version they've seen
 * and apply any version newer than that — so multiple list consumers
 * each receive every broadcast, instead of racing to consume a one-shot.
 */
export interface FileViewUpdate {
	version: number
	file: FileView
}
export const fileViewUpdateAtom = atom<FileViewUpdate | null>(null)

/** A pinned strip entry: the resolved community ref plus the context key it was pinned as. */
export type PinnedCommunity = CommunityRef & { pinKey: string }

/**
 * Derived atom: Pinned communities
 * Returns communities that are pinned, preserving user's custom order
 */
export const favoriteCommunitiesAtom = atom((get) => {
	const communities = get(communitiesAtom)
	const partners = get(partnerCommunitiesAtom)
	const favorites = get(favoritesAtom)
	const active = get(activeContextAtom)
	// Map favorites array to communities, preserving order from favorites. A pinned
	// non-member (a partner entered via a hat) resolves from its partner row, or the active context.
	return favorites
		.map((pinKey): PinnedCommunity | undefined => {
			const { idTag, hat } = splitContextKey(pinKey)
			const ref =
				communities.find((c) => c.idTag === idTag) ??
				partners.find((c) => c.idTag === idTag) ??
				(active?.idTag === idTag ? refFromActive(active) : undefined)
			if (!ref) return undefined
			if (!hat) return { ...ref, pinKey }
			const h = communities.find((c) => c.idTag === hat)
			return {
				...ref,
				pinKey,
				hat: h ? { idTag: hat, name: h.name, profilePic: h.profilePic } : { idTag: hat }
			}
		})
		.filter((c): c is PinnedCommunity => c !== undefined)
})

/** Whether pin `key` matches the active context: exact key, or a legacy bare pin of a partner worn under any hat. */
export function isActivePin(
	key: string,
	active: ActiveContext | null,
	partners: CommunityRef[]
): boolean {
	const { idTag, hat } = splitContextKey(key)
	if (!active || idTag !== active.idTag) return false
	if (hat) return hat === active.hat?.idTag
	return !active.hat || partners.some((c) => c.idTag === idTag)
}

/** The one pin key that lights for the active context: the exact key wins over a legacy bare pin. */
export function activePinKey(
	keys: string[],
	active: ActiveContext | null,
	partners: CommunityRef[]
): string | undefined {
	if (!active) return undefined
	const exact = contextKey(active.idTag, active.hat?.idTag)
	return keys.includes(exact) ? exact : keys.find((k) => isActivePin(k, active, partners))
}

/** First pin key (bare or hatted) for this community, if any. */
export function pinKeyFor(idTag: string, keys: string[]): string | undefined {
	return keys.find((k) => splitContextKey(k).idTag === idTag)
}

/** Drop every pin of `idTag` (bare and hatted); `asHat` also drops pins worn under it. */
export function withoutPins(keys: string[], idTag: string, asHat = false): string[] {
	return keys.filter((k) => {
		const s = splitContextKey(k)
		return s.idTag !== idTag && !(asHat && s.hat === idTag)
	})
}

/** A minimal CommunityRef synthesized from the active context, for a community with no row. */
export function refFromActive(active: ActiveContext): CommunityRef {
	return {
		idTag: active.idTag,
		name: active.name,
		profilePic: active.profilePic,
		isFavorite: false,
		showInHome: true,
		unreadCount: 0,
		lastActivityAt: null
	}
}

/**
 * Derived atom: Preview community
 *
 * Returns a PinnedCommunity when the active context (idTag + hat) is a community with no
 * matching pin, otherwise null. Avoids duplicating the logic in the sidebar
 * component.
 */
export const previewCommunityAtom = atom((get): PinnedCommunity | null => {
	const active = get(activeContextAtom)
	if (active?.type !== 'community') return null
	if (activePinKey(get(favoritesAtom), active, get(partnerCommunitiesAtom))) return null
	const communities = get(communitiesAtom)
	const pinKey = contextKey(active.idTag, active.hat?.idTag)
	const found = communities.find((c) => c.idTag === active.idTag)
	// Fallback so the slot still renders before communitiesAtom is populated on a cold load.
	return { ...(found ?? refFromActive(active)), pinKey }
})

/**
 * Derived atom: display info (name, avatar, idTag) for the active context.
 *
 * Resolves reactively from the live communities list + auth so the mobile
 * menubar updates as soon as `communitiesAtom` loads, even if the context was
 * set before the list arrived. Falls back to the captured ActiveContext, then
 * to the idTag.
 */
export const activeContextDisplayAtom = atom((get) => {
	const active = get(activeContextAtom)
	const auth = get(authAtom)
	if (!active) {
		if (!auth?.idTag) return null
		return { idTag: auth.idTag, name: auth.name ?? auth.idTag, profilePic: auth.profilePic }
	}
	if (active.type === 'me') {
		return {
			idTag: active.idTag,
			name: auth?.name ?? active.name ?? active.idTag,
			profilePic: auth?.profilePic ?? active.profilePic
		}
	}
	const community = get(communitiesAtom).find((c) => c.idTag === active.idTag)
	return {
		idTag: active.idTag,
		name: community?.name ?? active.name ?? active.idTag,
		profilePic: community?.profilePic ?? active.profilePic
	}
})

/**
 * Derived atom: Recent communities
 * Returns communities in order of recent access
 */
export const recentCommunitiesAtom = atom((get) => {
	const communities = get(communitiesAtom)
	const recentIdTags = get(recentContextsAtom)

	// Map recent idTags to communities
	const recentCommunities: CommunityRef[] = []
	for (const idTag of recentIdTags) {
		const community = communities.find((c) => c.idTag === idTag)
		if (community) {
			recentCommunities.push(community)
		}
	}

	return recentCommunities
})

/**
 * Derived atom: Total unread count
 * Sum of unread counts across all communities
 */
export const totalUnreadCountAtom = atom((get) => {
	const communities = get(communitiesAtom)
	return communities.reduce((sum, c) => sum + c.unreadCount, 0)
})

/** Per-idTag request counter: only the latest count request may write (a mark-seen count beats an older plain one). */
const countSeq = new Map<string, number>()

/**
 * Fill `CommunityRef.unreadCount` with each community's `pending + unseen` notification count
 * (`GET /notifications/count` on its own node). A failed fetch keeps the previous count.
 */
export async function loadCommunityNotificationCounts(
	idTags: string[],
	clientFor: (idTag: string) => Promise<ApiClient | null>,
	setCommunities: (update: (prev: CommunityRef[]) => CommunityRef[]) => void,
	opts?: { markSeen?: boolean }
): Promise<void> {
	await Promise.all(
		idTags.map(async (idTag) => {
			const seq = (countSeq.get(idTag) ?? 0) + 1
			countSeq.set(idTag, seq)
			try {
				const client = await clientFor(idTag)
				if (!client) return
				if (opts?.markSeen) await client.notifications.seen()
				const { pending, unseen } = await client.notifications.count()
				if (countSeq.get(idTag) !== seq) return
				const unreadCount = pending + unseen
				setCommunities((prev) =>
					prev.some((c) => c.idTag === idTag && c.unreadCount !== unreadCount)
						? prev.map((c) => (c.idTag === idTag ? { ...c, unreadCount } : c))
						: prev
				)
			} catch (err) {
				// Give the claim back, so an older in-flight request may still write its count
				if (countSeq.get(idTag) === seq) countSeq.set(idTag, seq - 1)
				console.warn('[communities] notification count failed:', idTag, err)
			}
		})
	)
}
