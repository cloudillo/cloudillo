// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	decodeBadgeTokens,
	FetchError,
	getFileUrl,
	getInstanceUrl,
	idHue,
	type ProfilePatch
} from '@cloudillo/core'
import {
	Avatar,
	Badge,
	Button,
	badgeLabel,
	Center,
	CommunityBadge,
	CommunityBadgeRow,
	FAB,
	Fcd,
	FileButton,
	friendlyError,
	HBox,
	Heading,
	IcAdd,
	IcCamera,
	IcCancel,
	IcConfirm,
	IcCopy,
	IcDropdown,
	IcEdit,
	IcFollowers,
	IcLink,
	IcMore,
	IdentityTag,
	Image,
	Input,
	List,
	ListItem,
	LoadError,
	LoadingSpinner,
	Menu,
	MenuDivider,
	MenuItem,
	Nav,
	PageHeader,
	Panel,
	ProfilePicture,
	SearchInput,
	shapeForType,
	Skeleton,
	SkeletonText,
	Tab,
	Tabs,
	Text,
	Tooltip,
	useApi,
	useAuth,
	useDialog,
	useToast,
	VBox
} from '@cloudillo/react'
import {
	type ActionView,
	type BadgeSlot,
	type CommunityRole,
	type NewAction,
	ROLE_LEVELS
} from '@cloudillo/types'
import type { TFunction } from 'i18next'
import { useAtom, useSetAtom } from 'jotai'
import React from 'react'
import { useTranslation } from 'react-i18next'
import { Navigate, Route, Routes, useLocation, useParams } from 'react-router-dom'

import 'quill/dist/quill.core.css'
import 'quill/dist/quill.bubble.css'
import Lightbox from 'yet-another-react-lightbox'
import 'yet-another-react-lightbox/styles.css'
import type { Profile } from '@cloudillo/types'
import Zoom from 'yet-another-react-lightbox/plugins/zoom'

import { ComposePanel } from '../apps/feed/index.js'
import { pendingQuoteAtom } from '../apps/feed/quote-intent.js'
import { ActionComp, type ActionEvt, type ActionStat, ComposeTrigger } from '../apps/feed.js'
import { CommunityMap } from '../communities/CommunityMap.js'
import {
	activeContextAtom,
	communitiesAtom,
	fromPerson,
	partnerRequestsVersionAtom,
	useApiContext,
	useCommunitiesList,
	useContextSwitch,
	useCtx,
	useCurrentContextIdTag,
	usePendingConnRequests,
	useProfileTrust
} from '../context/index.js'
import { IcBlock, IcConnect, IcFollow, IcMessage, IcMutual, IcRemovePerson } from '../icons.js'
import { ImageUpload } from '../image.js'
import { usePorch } from '../lib/porch.js'
import { buildRef } from '../refs.js'
import type { CtxBase } from '../routes.js'
import { ctxBase, messagesPath, profilePath, roomsPath } from '../routes.js'
import { PartnershipChip, ProposePartnershipButton } from '../communities/partners.js'
import { DrawerToggle } from '../ui/DrawerToggle.js'
import { formatUnixTime } from '../utils.js'
import { useWsBus } from '../ws-bus.js'
import { AwardBadgeDialog } from './AwardBadgeDialog.js'
import { ProfileAbout } from './about/ProfileAbout.js'
import { getEffectiveTabs, parseTabConfig, type TabEntry } from './about/types.js'
import {
	latestBadges,
	listBadgeActions,
	type ReceivedBadge,
	shortExpiry,
	shownBadgeEvents,
	useVerifiedBadges
} from './badges.js'
import { CreateCommunity } from './community.js'
import { InvitationsList } from './community-invitations.js'
import { PendingRequestsList } from './community-requests.js'
import {
	CommunityListPage,
	PersonListPage,
	ProfileListCard,
	ProfileStatusBadge
} from './identities.js'
import { InviteMembersDialog } from './invite-members-dialog.js'
import { ProfileHero } from './ProfileHero.js'
import { PartnerCommunities } from './partner-communities.js'
import { PeopleHeader } from './people-header.js'
import { describeRelationship, type LocalProfile } from './relationship.js'
import { roleLabels } from './role-labels.js'
import { TrustBanner } from './TrustBanner.js'
import { TrustChip } from './TrustChip.js'

const REFRESH_ATTEMPTS = 10
const MAX_BACKOFF_MS = 8000
const refreshBackoff = (attempt: number) => Math.min(800 * 2 ** attempt, MAX_BACKOFF_MS)

/**
 * Get the highest role from a list of roles
 * Roles are ordered from lowest to highest: public, follower, supporter, contributor, moderator, leader
 */
function getHighestRole(roles: string[] | undefined): CommunityRole | undefined {
	if (!roles || roles.length === 0) return undefined
	let highest: CommunityRole | undefined
	let highestLevel = -1
	for (const role of roles) {
		const level = ROLE_LEVELS[role as CommunityRole]
		if (level !== undefined && level > highestLevel) {
			highestLevel = level
			highest = role as CommunityRole
		}
	}
	return highest
}

const getRoles = (t: TFunction): { value: CommunityRole; label: string }[] =>
	Object.entries(roleLabels(t)).map(([value, label]) => ({
		value: value as CommunityRole,
		label
	}))

interface FullProfile {
	tnId: number
	idTag: string
	name: string
	type: 'community' | 'person'
	profilePic?: string
	coverPic?: string
	extra?: Record<string, string>
	settings?: {
		connectionMode?: 'M' | 'A' | 'I'
		allowFollowers?: boolean
	}
	partners?: unknown
	/** Raw JWS tokens of the badges the owner shows, in owner order; read with `decodeBadgeTokens` */
	badges?: unknown
}

type ProfileCmd = 'follow' | 'unfollow' | 'connect' | 'disconnect' | 'block' | 'unblock'

interface ProfileConnectionCmds {
	onFollow: () => void
	onUnfollow: () => void
	onConnect: () => void
	onDisconnect: () => void
	onBlock: () => void
	onUnblock: () => void
	/** The relationship command in flight, if any; its button shows busy, the rest disable. */
	busy?: ProfileCmd
}

// My own relation as a read-only "You: …" Badge next to the name (a community's
// partnership state is `PartnershipChip`). Its actions live in the Follow button and the ⋯ menu.
function RelationshipBadge({
	localProfile,
	profileType
}: {
	localProfile?: LocalProfile
	profileType?: 'person' | 'community'
}) {
	const { t } = useTranslation()
	if (!localProfile) return null

	const rel = describeRelationship({ ...localProfile, type: profileType })
	const [label, icon, color] =
		rel.primary === 'blocked'
			? [t('Blocked'), <IcBlock key="i" />, 'error' as const]
			: rel.primary === 'pending'
				? [t('Request sent'), <IcConnect key="i" />, 'secondary' as const]
				: rel.connected
					? [
							profileType === 'community' ? t('Member') : t('Connected'),
							<IcConnect key="i" />,
							'secondary' as const
						]
					: rel.mutual
						? [t('Mutual'), <IcMutual key="i" />, 'secondary' as const]
						: rel.followsYou
							? [t('Follows you'), <IcFollowers key="i" />, 'secondary' as const]
							: []
	if (!label) return null
	return (
		<Badge color={color} icon={icon}>
			{t('You: {{relation}}', { relation: label })}
		</Badge>
	)
}

// The primary relationship CTA: Connect (person) / Join (community) while there is
// no link and no pending request. Disconnect / Leave / Cancel request live in the ⋯ menu.
function ProfileConnectButton({
	localProfile,
	profileType,
	cmds
}: {
	localProfile?: LocalProfile
	profileType?: 'person' | 'community'
	cmds: ProfileConnectionCmds
}) {
	const { t } = useTranslation()
	if (!localProfile) return null

	const rel = describeRelationship({ ...localProfile, type: profileType })
	if (rel.primary === 'blocked' || rel.primary === 'pending' || rel.connected) return null

	return (
		<Button
			color="primary"
			icon={<IcConnect />}
			loading={cmds.busy === 'connect'}
			disabled={!!cmds.busy}
			onClick={cmds.onConnect}
		>
			{profileType === 'community' ? t('Join') : t('Connect')}
		</Button>
	)
}

// Follow (or Follow back) while not following, a quiet Following button
// (click to unfollow) once followed. Nothing when blocked; Unblock lives in the ⋯ menu.
function ProfileFollowButton({
	localProfile,
	profileType,
	cmds
}: {
	localProfile?: LocalProfile
	profileType?: 'person' | 'community'
	cmds: ProfileConnectionCmds
}) {
	const { t } = useTranslation()
	const dialog = useDialog()
	if (!localProfile) return null

	const rel = describeRelationship({ ...localProfile, type: profileType })
	if (rel.primary === 'blocked') return null

	async function onUnfollow() {
		if (
			await dialog.confirm(t('Are you sure?'), t('Unfollow this person?'), {
				color: 'error',
				confirmLabel: t('Unfollow')
			})
		)
			cmds.onUnfollow()
	}

	return rel.following ? (
		<Button
			icon={<IcFollowers />}
			loading={cmds.busy === 'unfollow'}
			disabled={!!cmds.busy}
			onClick={onUnfollow}
		>
			{t('Following')}
		</Button>
	) : (
		<Button
			icon={<IcFollow />}
			loading={cmds.busy === 'follow'}
			disabled={!!cmds.busy}
			onClick={cmds.onFollow}
		>
			{rel.followsYou ? t('Follow back') : t('Follow')}
		</Button>
	)
}

// Connection/membership actions for the ⋯ menu: cancel, break, or unblock —
// whichever applies. Establishing is the visible `ProfileConnectButton`.
function relationshipMenuItems(
	t: TFunction,
	localProfile: LocalProfile | undefined,
	profileType: 'person' | 'community' | undefined,
	cmds: ProfileConnectionCmds
) {
	if (!localProfile) return null
	const isCommunity = profileType === 'community'
	const rel = describeRelationship({ ...localProfile, type: profileType })

	const disabled = !!cmds.busy

	if (rel.primary === 'blocked')
		return (
			<MenuItem
				icon={<IcBlock />}
				label={t('Unblock')}
				disabled={disabled}
				onClick={cmds.onUnblock}
			/>
		)
	if (rel.primary === 'pending')
		return (
			<MenuItem
				icon={<IcConnect />}
				label={t('Cancel request')}
				disabled={disabled}
				onClick={cmds.onDisconnect}
			/>
		)
	if (rel.connected)
		return (
			<MenuItem
				icon={<IcConnect />}
				label={isCommunity ? t('Leave') : t('Disconnect')}
				disabled={disabled}
				onClick={cmds.onDisconnect}
			/>
		)
	return null
}

// ============================================================================
// Dynamic profile tabs
// ============================================================================

const getTabLabels = (t: TFunction): Record<string, string> => ({
	feed: t('Feed'),
	about: t('About'),
	connections: t('Connections'),
	gallery: t('Gallery'),
	files: t('Files')
})

const TAB_ROUTES: Record<string, string> = {
	feed: 'feed',
	about: 'about',
	connections: 'connections',
	gallery: 'gallery',
	files: 'files'
}

function ProfileTabs({
	profile,
	base,
	own,
	isCommunity,
	roomCount
}: {
	profile: FullProfile
	base: CtxBase
	own: boolean
	isCommunity: boolean
	roomCount?: number
}) {
	const { t } = useTranslation()
	const [auth] = useAuth()
	const tabLabels = React.useMemo(() => getTabLabels(t), [t])
	const tabConfig = parseTabConfig(profile.extra)
	const tabs: TabEntry[] = getEffectiveTabs(tabConfig)
	const pathname = useLocation().pathname.replace(/\/$/, '')
	// The own profile is reachable as both `/me` and `/<idTag>`: link within the one in use,
	// or no tab ever matches the URL
	const idPath = profilePath(base, profile.idTag)
	const basePath =
		!own || pathname === idPath || pathname.startsWith(`${idPath}/`)
			? idPath
			: profilePath(base, 'me')
	// The bare profile URL renders About, but route matching is exact
	const atIndex = pathname === basePath

	const tabBar = (
		<Tabs className="flex-fill">
			{tabs
				.filter((tab) => tab.visible)
				.map((tab) => {
					const route = TAB_ROUTES[tab.id]
					if (!route) return null

					let label = tab.label
					if (!label) {
						if (tab.id === 'connections') {
							label = isCommunity ? t('Members') : t('Connections')
						} else {
							label = tabLabels[tab.id] || t(tab.id)
						}
					}

					return (
						<Tab
							key={tab.id}
							href={`${basePath}/${route}`}
							active={tab.id === 'about' && atIndex ? true : undefined}
						>
							{label}
						</Tab>
					)
				})}
		</Tabs>
	)
	if (!roomCount) return tabBar
	return (
		<HBox gap={2}>
			{tabBar}
			<Button variant="ghost" size="sm" href={roomsPath(ctxBase(profile.idTag, auth?.idTag))}>
				{t('Rooms ({{count}}) →', { count: roomCount })}
			</Button>
		</HBox>
	)
}

interface ProfilePageProps {
	profile: FullProfile
	setProfile: React.Dispatch<React.SetStateAction<FullProfile | undefined>>
	localProfile?: LocalProfile
	setProfileStatus?: React.Dispatch<React.SetStateAction<string | undefined>>
	updateProfile?: (patch: ProfilePatch) => Promise<void>
	profileCmds: ProfileConnectionCmds
	children: React.ReactNode
	/** User's roles in the viewed community (for non-context-switched viewing) */
	communityRoles?: string[]
	/** Function to get proxy token for a target idTag */
	getTokenFor?: (
		idTag: string,
		opts?: { explicit?: boolean }
	) => Promise<{ token: string; roles?: string[] } | null>
	/**
	 * Reload the remote profile after a trust decision (e.g. user just elevated
	 * from anonymous to session auth). Called by the TrustBanner/TrustChip so
	 * cached proxy-token-gated data can refresh.
	 */
	onTrustDecision?: () => void
	/** Porch entry count: links to the rooms section when non-zero */
	roomCount?: number
}

/**
 * Loading placeholder shaped like the real profile header so the layout does not
 * jump when the profile data + images arrive. Uses the same {@link ProfileHero}
 * as {@link ProfilePage} for matching dimensions.
 */
function ProfileSkeleton() {
	return (
		<Fcd.Container className="g-1">
			<Fcd.Filter collapsed />
			<Fcd.Content>
				<ProfileHero
					cover={<Skeleton variant="rect" width="100%" height={160} />}
					avatar={<Skeleton variant="circle" width="6rem" height="6rem" />}
					header={
						<>
							<Skeleton variant="text" width="40%" height="2rem" />
							<Skeleton variant="text" width="25%" />
						</>
					}
				>
					<HBox gap={2}>
						<Skeleton variant="rounded" width={80} height={32} />
						<Skeleton variant="rounded" width={80} height={32} />
						<Skeleton variant="rounded" width={80} height={32} />
					</HBox>
				</ProfileHero>
				<Panel padding={2} className="mt-2">
					<SkeletonText lines={4} />
				</Panel>
			</Fcd.Content>
		</Fcd.Container>
	)
}

export function ProfilePage({
	profile,
	setProfile,
	localProfile,
	updateProfile,
	profileCmds,
	children,
	communityRoles = [],
	getTokenFor,
	onTrustDecision,
	roomCount
}: ProfilePageProps) {
	const { t } = useTranslation()
	const [auth, setAuth] = useAuth()
	const toast = useToast()
	const location = useLocation()
	const [activeContext, setActiveContext] = useAtom(activeContextAtom)
	const { getClientFor } = useApiContext()
	const badgeTokens = React.useMemo(() => decodeBadgeTokens(profile.badges), [profile.badges])
	const {
		badges: verifiedBadges,
		pending: pendingBadges,
		verifyAll: verifyAllBadges
	} = useVerifiedBadges(profile.idTag, badgeTokens)
	const setCommunities = useSetAtom(communitiesAtom)
	const setCommunityProfilePic = React.useCallback(
		(idTag: string, profilePic?: string) => {
			setCommunities((prev) =>
				prev.map((c) => (c.idTag === idTag ? { ...c, profilePic } : c))
			)
		},
		[setCommunities]
	)
	// The context the URL names — `ctx.base` for links, `ctx.idTag` for the tenant.
	const ctx = useCtx()
	const own = auth?.idTag === profile.idTag
	const [coverUpload, setCoverUpload] = React.useState<string | undefined>()
	const [profileUpload, setProfileUpload] = React.useState<string | undefined>()
	const [uploading, setUploading] = React.useState(false)
	const [editMode, setEditMode] = React.useState(false)
	const [picOpen, setPicOpen] = React.useState(false)
	const [nameDraft, setNameDraft] = React.useState(profile.name)

	// Keep the name draft in sync when the profile name changes externally,
	// but never overwrite an in-progress edit.
	React.useEffect(() => {
		if (!editMode) setNameDraft(profile.name)
	}, [profile.name, editMode])

	// Check if user has leader role for community settings access
	// Use communityRoles (from prop, fetched by parent) OR activeContext roles if we're in the viewed community
	const isCommunity = profile.type === 'community'
	const isInViewedCommunity = activeContext?.idTag === profile.idTag
	const userRole = isInViewedCommunity
		? getHighestRole(activeContext?.roles)
		: getHighestRole(communityRoles)
	const canAccessSettings = own || (isCommunity && userRole === 'leader')

	function onCancel() {
		setProfileUpload(undefined)
		setCoverUpload(undefined)
	}

	// Resolve the token strictly from the TARGET host so the home/personal token is
	// never sent to a foreign host. Home target → home token; any foreign target
	// (community or other tenant) → a proxy token scoped to that target.
	async function resolveUploadToken(targetIdTag: string): Promise<string | undefined> {
		if (!auth) return undefined
		if (targetIdTag === auth.idTag) return auth.token
		// Explicit user upload — bypass the profile-trust gate.
		const proxyResult = await getTokenFor?.(targetIdTag, { explicit: true })
		if (!proxyResult?.token) {
			console.error('Failed to get proxy token for upload to', targetIdTag)
			return undefined
		}
		return proxyResult.token
	}

	// Upload failed: clear busy, keep the crop dialog open so the user can resubmit.
	function uploadFailed(err?: unknown) {
		setUploading(false)
		toast.error(err ? friendlyError(t, err) : t('Failed to upload image'))
	}

	async function uploadCover(img: Blob) {
		if (!auth || uploading) return
		setUploading(true)

		const targetIdTag = profile.idTag
		let token: string | undefined
		try {
			token = await resolveUploadToken(targetIdTag)
		} catch (err) {
			console.error('Failed to resolve upload token:', err)
			return uploadFailed(err)
		}
		if (!token) return uploadFailed()

		// Upload
		const request = new XMLHttpRequest()
		request.open('PUT', `${getInstanceUrl(targetIdTag)}/api/me/cover`)
		request.setRequestHeader('Authorization', `Bearer ${token}`)

		request.addEventListener('load', function (_e) {
			// 202: the profile field updates asynchronously; `contentId` is the pending id
			if (request.status >= 200 && request.status < 300) {
				try {
					const coverPic = JSON.parse(request.response).data.contentId
					if (profile) setProfile((p) => (p ? { ...p, coverPic } : p))
					setUploading(false)
					setCoverUpload(undefined)
					toast.success(t('Image updated'))
				} catch (err) {
					console.error('Failed to parse response:', err)
					uploadFailed()
				}
			} else {
				console.error('Upload failed with status:', request.status, request.response)
				uploadFailed()
			}
		})

		request.addEventListener('error', function () {
			console.error('Network error during cover upload')
			uploadFailed()
		})

		request.send(img)
		// / Upload
	}

	/**
	 * After a community picture upload, force the caller's HOME-server mirror of
	 * `idTag` to re-sync, and reconcile the recovered picture into the sidebar/list
	 * atom — but accept it ONLY once it differs from `baseline` (the mirror's
	 * profilePic captured BEFORE the upload).
	 *
	 * `put_profile_image` returns a temporary `@<f_id>` and commits the final
	 * `f1~…` into `tenants.profile_pic` asynchronously (variant generation +
	 * FileIdGeneratorTask + TenantImageUpdaterTask). A forced refresh is a safe
	 * no-op returning the OLD id until that commit lands, so polling until the
	 * value CHANGES is exactly "wait until the upload is activated, then sync".
	 *
	 * MUST target the caller's home server (`getClientFor(auth.idTag)` → primary
	 * client), which holds the federated mirror the sidebar reads — not the active
	 * community context. Fire-and-forget; the optimistic value already shows the
	 * new picture, so giving up just defers durability to the next loadCommunities().
	 */
	const reconcileCommunityPicture = React.useCallback(
		async (idTag: string, baseline?: string) => {
			const homeApi = auth?.idTag ? getClientFor(auth.idTag) : null
			if (!homeApi) return
			for (let attempt = 0; attempt < REFRESH_ATTEMPTS; attempt++) {
				try {
					const p = await homeApi.profiles.refresh(idTag)
					if (p?.profilePic && p.profilePic !== baseline) {
						setCommunityProfilePic(idTag, p.profilePic)
						setActiveContext((ctx) =>
							ctx && ctx.idTag === idTag ? { ...ctx, profilePic: p.profilePic } : ctx
						)
						return
					}
				} catch (err) {
					console.warn('community mirror refresh failed', err)
				}
				if (attempt < REFRESH_ATTEMPTS - 1) {
					await new Promise((r) => setTimeout(r, refreshBackoff(attempt)))
				}
			}
		},
		[auth?.idTag, getClientFor, setCommunityProfilePic, setActiveContext]
	)

	async function uploadProfile(img: Blob) {
		if (!auth || uploading) return
		setUploading(true)

		const targetIdTag = profile.idTag
		let token: string | undefined
		try {
			token = await resolveUploadToken(targetIdTag)
		} catch (err) {
			console.error('Failed to resolve upload token:', err)
			return uploadFailed(err)
		}
		if (!token) return uploadFailed()

		// Authoritative pre-upload mirror picture, so the post-upload refresh accepts
		// only a CHANGED value (never re-writes the stale one). Read from the home
		// server's local mirror row, independent of any optimistic atom state.
		let mirrorBaseline: string | undefined
		if (isCommunity) {
			const homeApi = auth?.idTag ? getClientFor(auth.idTag) : null
			const mirror = homeApi
				? await homeApi.profiles.get(profile.idTag).catch(() => null)
				: null
			mirrorBaseline = mirror?.profilePic
		}

		// Upload
		const request = new XMLHttpRequest()
		request.open('PUT', `${getInstanceUrl(targetIdTag)}/api/me/image`)
		request.setRequestHeader('Authorization', `Bearer ${token}`)

		request.addEventListener('load', function (_e) {
			// 202: the profile field updates asynchronously; `contentId` is the pending id
			if (request.status >= 200 && request.status < 300) {
				try {
					const profilePic = JSON.parse(request.response).data.contentId
					if (profile) setProfile((p) => (p ? { ...p, profilePic } : p))
					// Only update auth state if this is user's own profile
					if (!isCommunity && auth?.tnId == profile.tnId)
						setAuth((a) => (a ? { ...a, profilePic } : a))
					if (isCommunity) {
						// Instant: patch the sidebar/list (and active context) avatar
						// optimistically so it updates immediately.
						setCommunityProfilePic(profile.idTag, profilePic)
						setActiveContext((ctx) =>
							ctx && ctx.idTag === profile.idTag ? { ...ctx, profilePic } : ctx
						)
						// Durable: force the home-server mirror to re-sync so the
						// value survives the next `loadCommunities()` overwrite. The
						// optimistic `profilePic` above is the community's own file id
						// (`@{f_id}`); the mirror refresh reconciles it to the synced
						// local value. Fire-and-forget with internal retry.
						void reconcileCommunityPicture(profile.idTag, mirrorBaseline)
					}
					setUploading(false)
					setProfileUpload(undefined)
					toast.success(t('Image updated'))
				} catch (err) {
					console.error('Failed to parse response:', err)
					uploadFailed()
				}
			} else {
				console.error('Upload failed with status:', request.status, request.response)
				uploadFailed()
			}
		})

		request.addEventListener('error', function () {
			console.error('Network error during profile upload')
			uploadFailed()
		})

		request.send(img)
		// / Upload
	}

	function readAsDataUrl(file: File | undefined, set: (url: string) => void) {
		if (!file) return
		const reader = new FileReader()
		reader.onload = (evt) => {
			if (typeof evt.target?.result == 'string') set(evt.target.result)
		}
		reader.readAsDataURL(file)
	}

	async function exitEditMode() {
		const next = nameDraft.trim()
		if (next && next !== profile.name) {
			if (!updateProfile) {
				toast.error(t('Failed to save profile'))
				return // cannot save — keep edit mode open
			}
			try {
				await updateProfile({ name: next })
			} catch (_err) {
				toast.error(t('Failed to save profile'))
				return // keep edit mode open so the user can retry
			}
		} else {
			// Nothing to save (empty or unchanged) — discard the draft edits.
			setNameDraft(profile.name)
		}
		setEditMode(false)
	}

	function cancelEditMode() {
		setNameDraft(profile.name)
		setEditMode(false)
	}

	// The `cl:` reference to this profile route — the sibling of `copyIdTag`,
	// which copies the bare idTag. This route has no `AppDocBar` to carry it.
	async function copyRef() {
		try {
			// `me` only resolves for the copier — spell out whose profile it is.
			const path = location.pathname.replace(
				/^(\/[^/]+\/profile\/)me(?=\/|$)/,
				`$1${profile.idTag}`
			)
			await navigator.clipboard.writeText(buildRef(path, location.search))
			toast.success(t('Reference copied'))
		} catch (err) {
			console.error('[Profile] Failed to copy reference:', err)
			toast.error(t('Failed to copy reference'))
		}
	}

	async function copyIdTag() {
		try {
			await navigator.clipboard.writeText(profile.idTag)
			toast.success(t('Identity tag copied'))
		} catch (_err) {
			toast.error(t('Failed to copy'))
		}
	}

	const rel = localProfile
		? describeRelationship({ ...localProfile, type: profile.type })
		: undefined
	const canBlock = !own && !!auth && !!localProfile && rel?.primary !== 'blocked'
	const canEditImages = canAccessSettings && editMode

	return (
		<Fcd.Container className="g-1">
			<Fcd.Filter collapsed />
			<Fcd.Content>
				{!own && auth && (
					<>
						{/* Only one of the two renders: the banner while no trust decision exists,
						    the chip once one does. */}
						<TrustBanner idTag={profile.idTag} onDecision={onTrustDecision} />
						<HBox justify="end" className="px-2">
							<TrustChip idTag={profile.idTag} onChanged={onTrustDecision} />
						</HBox>
					</>
				)}
				<ProfileHero
					cover={
						profile.coverPic ? (
							<Image
								src={getFileUrl(profile.idTag, profile.coverPic, 'vis.hd')}
								alt=""
							/>
						) : undefined
					}
					hue={idHue(profile.idTag)}
					avatar={
						<Avatar
							size="2xl"
							shape={shapeForType(profile.type)}
							src={
								profile.profilePic
									? getFileUrl(profile.idTag, profile.profilePic, 'vis.sd')
									: undefined
							}
							alt={profile.name}
							{...(profile.profilePic && {
								role: 'button',
								tabIndex: 0,
								'aria-label': t('View profile picture'),
								className: 'cursor-pointer',
								onClick: () => setPicOpen(true),
								onKeyDown: (e: React.KeyboardEvent) => {
									if (e.key === 'Enter' || e.key === ' ') {
										e.preventDefault()
										setPicOpen(true)
									}
								}
							})}
						/>
					}
					coverAction={
						canEditImages ? (
							<FileButton
								accept="image/*"
								icon={<IcCamera />}
								shape="pill"
								aria-label={t('Change cover photo')}
								onFiles={(files) => readAsDataUrl(files[0], setCoverUpload)}
							/>
						) : undefined
					}
					avatarAction={
						canEditImages ? (
							<FileButton
								accept="image/*"
								icon={<IcCamera />}
								shape="pill"
								aria-label={t('Change profile picture')}
								onFiles={(files) => readAsDataUrl(files[0], setProfileUpload)}
							/>
						) : undefined
					}
					header={
						<PageHeader
							className="auto-bg"
							title={
								editMode ? (
									<Input
										value={nameDraft}
										autoFocus
										onChange={(e) => setNameDraft(e.target.value)}
										onKeyDown={(e) => {
											if (e.key === 'Enter') {
												e.preventDefault()
												exitEditMode()
											} else if (e.key === 'Escape') {
												e.preventDefault()
												cancelEditMode()
											}
										}}
										aria-label={t('Display name')}
									/>
								) : (
									profile.name
								)
							}
							subtitle={
								<HBox gap={1} align="center" wrap>
									<HBox gap={1} align="center">
										<IdentityTag idTag={profile.idTag} />
										<Button
											variant="link"
											size="sm"
											// Keeps the clipboard write inside the click's user-activation
											// window: `Button` otherwise defers the handler past its press
											// animation, and Safari and Firefox refuse the write there.
											immediate
											icon={<IcCopy />}
											aria-label={t('Copy identity tag')}
											onClick={copyIdTag}
										/>
									</HBox>
									{!own && auth && (
										<>
											<RelationshipBadge
												localProfile={localProfile}
												profileType={profile.type}
											/>
											{isCommunity && (
												<PartnershipChip target={profile.idTag} />
											)}
										</>
									)}
								</HBox>
							}
							actions={
								<>
									{canAccessSettings &&
										(editMode ? (
											<>
												<Button
													variant="ghost"
													icon={<IcCancel />}
													onClick={cancelEditMode}
												>
													{t('Cancel')}
												</Button>
												<Button
													color="primary"
													icon={<IcConfirm />}
													onClick={exitEditMode}
												>
													{t('Done')}
												</Button>
											</>
										) : (
											<Button
												variant="ghost"
												icon={<IcEdit />}
												onClick={() => setEditMode(true)}
											>
												{t('Edit profile')}
											</Button>
										))}
									{auth?.idTag && !own && (
										<>
											{profile.type == 'person' &&
												localProfile?.connected == true && (
													<Button
														href={messagesPath(ctx.base, profile.idTag)}
														icon={<IcMessage />}
													>
														{t('Message')}
													</Button>
												)}
											<ProfileConnectButton
												localProfile={localProfile}
												profileType={profile.type}
												cmds={profileCmds}
											/>
											<ProfileFollowButton
												localProfile={localProfile}
												profileType={profile.type}
												cmds={profileCmds}
											/>
											{isCommunity && (
												<ProposePartnershipButton target={profile} />
											)}
										</>
									)}
									<Menu
										trigger={
											<Button
												variant="ghost"
												icon={<IcMore />}
												aria-label={t('More actions')}
											/>
										}
									>
										<MenuItem
											icon={<IcLink />}
											label={t('Copy reference')}
											onClick={copyRef}
										/>
										{auth?.idTag &&
											!own &&
											relationshipMenuItems(
												t,
												localProfile,
												profile.type,
												profileCmds
											)}
										{canBlock && (
											<MenuItem
												icon={<IcBlock />}
												label={t('Block')}
												color="error"
												disabled={!!profileCmds.busy}
												onClick={profileCmds.onBlock}
											/>
										)}
									</Menu>
								</>
							}
						/>
					}
					tabs={
						<ProfileTabs
							profile={profile}
							base={ctx.base}
							own={own}
							isCommunity={isCommunity}
							roomCount={roomCount}
						/>
					}
				>
					{(verifiedBadges.length > 0 || pendingBadges > 0) && (
						<HBox gap={2} align="center" wrap>
							<CommunityBadgeRow badges={verifiedBadges} labelled size={32} />
							{pendingBadges > 0 && (
								<Tooltip
									content={t(
										"Checks badges from communities you don't know by contacting them"
									)}
								>
									<Button variant="ghost" size="sm" onClick={verifyAllBadges}>
										{t('Verify {{count}} more badges', {
											count: pendingBadges
										})}
									</Button>
								</Tooltip>
							)}
						</HBox>
					)}
				</ProfileHero>
				{profile.profilePic && (
					<Lightbox
						open={picOpen}
						close={() => setPicOpen(false)}
						slides={[
							{
								src: getFileUrl(profile.idTag, profile.profilePic, 'vis.hd') ?? '',
								alt: profile.name
							}
						]}
						plugins={[Zoom]}
						render={{ buttonPrev: () => null, buttonNext: () => null }}
						carousel={{ finite: true }}
					/>
				)}
				{children}
				{coverUpload && (
					<ImageUpload
						src={coverUpload}
						aspects={['', '4:1', '3:1']}
						onSubmit={uploadCover}
						isUploading={uploading}
						onCancel={onCancel}
					/>
				)}
				{profileUpload && (
					<ImageUpload
						src={profileUpload}
						aspects={['circle']}
						onSubmit={uploadProfile}
						isUploading={uploading}
						onCancel={onCancel}
					/>
				)}
			</Fcd.Content>
		</Fcd.Container>
	)
}

interface ProfileTabProps {
	profile: FullProfile
	updateProfile?: (patch: ProfilePatch) => Promise<void>
	/** User's roles in the viewed community (for non-context-switched viewing) */
	communityRoles?: string[]
	/** Whether this is a community profile (resolved from profile.type or localProfile.type) */
	isCommunity?: boolean
	/** Function to get proxy token for a target idTag */
	getTokenFor?: (
		idTag: string,
		opts?: { explicit?: boolean }
	) => Promise<{ token: string; roles?: string[] } | null>
	/** When set, render a PeopleHeader above the community member list (People page) */
	showPageHeader?: boolean
}

// ProfileAbout is now in ./about/ProfileAbout.tsx

export function ProfileFeed({ profile }: ProfileTabProps) {
	const { api } = useApi()
	const [auth] = useAuth()
	const setPendingQuote = useSetAtom(pendingQuoteAtom)
	const { switchTo } = useContextSwitch()
	const contextIdTag = useCurrentContextIdTag()
	const [feed, setFeed] = React.useState<ActionEvt[] | undefined>()
	const [composeOpen, setComposeOpen] = React.useState(false)
	const [composeMedia, setComposeMedia] = React.useState<
		'image' | 'camera' | 'video' | undefined
	>()
	const ref = React.useRef<HTMLDivElement>(null)
	const [width, setWidth] = React.useState(0)

	React.useEffect(
		function onLoadFeed() {
			if (!api) return
			;(async function () {
				const actions = await api.actions.list({
					type: 'POST',
					audienceIdTag: profile.idTag
				})
				console.log('Profile Feed res', actions)
				setFeed(actions)
			})()
		},
		[api]
	)

	React.useLayoutEffect(
		function () {
			if (!ref.current || !api || !auth) return
			function onResize() {
				if (!ref.current) return
				const styles = getComputedStyle(ref.current)
				const w =
					(ref.current?.clientWidth || 0) -
					parseInt(styles.paddingLeft || '0', 10) -
					parseInt(styles.paddingRight || '0', 10)
				if (width != w) setWidth(w)
			}

			onResize()
			window.addEventListener('resize', onResize)

			return function () {
				window.removeEventListener('resize', onResize)
			}
		},
		[auth, api, ref]
	)

	// Patch a stat by engaged action id, applied to every occurrence of that id
	// in the tree — top-level entry AND a repost's subjectAction — merging count
	// fields while preserving per-user fields the patch doesn't carry.
	const patchStat = React.useCallback(function patchStat(
		actionId: string,
		stat: Partial<ActionStat>
	) {
		setFeed((feed) => {
			if (!feed) return feed
			return feed.map((f) => {
				let next = f
				if (f.id === actionId) {
					next = { ...next, stat: { ...next.stat, ...stat } }
				}
				if (next.subjectAction?.id === actionId) {
					next = {
						...next,
						subjectAction: {
							...next.subjectAction,
							stat: { ...next.subjectAction.stat, ...stat }
						}
					}
				}
				return next
			})
		})
	}, [])

	function onSubmit(action: ActionEvt) {
		setFeed([action, ...(feed || [])])
	}

	return (
		<>
			{!!auth && !composeOpen && (
				<ComposeTrigger
					className="col"
					onOpen={(media) => {
						setComposeMedia(media)
						setComposeOpen(true)
					}}
				/>
			)}
			{!!auth && (
				<ComposePanel
					open={composeOpen}
					onClose={() => {
						setComposeOpen(false)
						setComposeMedia(undefined)
					}}
					onSubmit={onSubmit}
					idTag={profile.idTag !== auth.idTag ? profile.idTag : undefined}
					initialMedia={composeMedia}
					className="col"
				/>
			)}
			{!composeOpen && !!feed && (
				<VBox ref={ref} gap={1}>
					{feed.map((action) => (
						<ActionComp
							key={action.id}
							action={action}
							onPatchStat={patchStat}
							hideAudience={profile.idTag}
							srcTag={profile.idTag}
							width={width}
							onQuote={(original, target) => {
								setPendingQuote({ original, target })
								switchTo(contextIdTag ?? auth?.idTag ?? '')
							}}
						/>
					))}
				</VBox>
			)}
		</>
	)
}

// MemberCard component for community member management
interface MemberCardProps {
	member: Profile
	srcTag?: string
	showRoleControls?: boolean
	canChangeRole?: boolean
	onRoleChange?: (idTag: string, role: CommunityRole) => void
	onRemove?: (idTag: string) => void
	/** Set for leaders: lifts a Suspended (unreachable) member back to Active */
	onUnsuspend?: (idTag: string) => void
	actorRoleLevel: number
	/** Tooltip / accessible name of the role dropdown */
	roleHint?: string
	/** The member's current badges from this community */
	badges?: readonly ReceivedBadge[]
	/** Set for moderators+: opens the award dialog (`slot` = renew that badge) */
	onAward?: (member: Profile, slot?: BadgeSlot) => void
}

/** Badges expiring within this get a warning outline in the member list */
const BADGE_EXPIRY_WARN_SECS = 7 * 24 * 3600

function MemberCard({
	member,
	srcTag,
	showRoleControls,
	canChangeRole,
	onRoleChange,
	onRemove,
	onUnsuspend,
	actorRoleLevel,
	roleHint,
	badges,
	onAward
}: MemberCardProps) {
	const { t } = useTranslation()
	const dialog = useDialog()
	// `srcTag` is a REAL idTag, not a URL context — it is never a fallback for one.
	const ctx = useCtx()
	const roles = React.useMemo(() => getRoles(t), [t])
	// A leader may assign any role (including leader). Anyone else may only assign
	// roles strictly below their own level — e.g. a moderator cannot create another
	// moderator.
	const assignableRoles = React.useMemo(
		() =>
			actorRoleLevel >= ROLE_LEVELS.leader
				? roles
				: roles.filter((r) => ROLE_LEVELS[r.value] < actorRoleLevel),
		[roles, actorRoleLevel]
	)

	// Get the member's highest role
	const memberRole = getHighestRole(member.roles) || 'follower'

	async function handleRemove() {
		const confirmed = await dialog.confirm(
			t('Remove member'),
			t('Are you sure you want to remove {{name}} from this community?', {
				name: member.name || member.idTag
			}),
			'error'
		)
		if (confirmed && onRemove) {
			onRemove(member.idTag)
		}
	}

	const roleLabel = roles.find((r) => r.value === memberRole)?.label || memberRole

	const showBadge = showRoleControls || memberRole !== 'follower'

	const removeItem = onRemove && (
		<MenuItem
			icon={<IcRemovePerson />}
			label={t('Remove member')}
			color="error"
			onClick={handleRemove}
		/>
	)
	const unsuspendItem = onUnsuspend && member.status === 'suspended' && (
		<MenuItem label={t('Unsuspend')} onClick={() => onUnsuspend(member.idTag)} />
	)
	const hasMenu =
		canChangeRole || (showRoleControls && !!onRemove) || !!onAward || !!unsuspendItem
	const now = Math.floor(Date.now() / 1000)

	return (
		<ListItem
			leading={<ProfilePicture profile={member} srcTag={srcTag} />}
			title={member.name}
			subtitle={<IdentityTag className="c-list-item-handle" idTag={member.idTag} />}
			href={profilePath(ctx.base, member.idTag)}
			trailing={
				<>
					{!!badges?.length && (
						<HBox gap={1}>
							{badges.map((b) => (
								<HBox key={b.key} gap={1} align="center">
									<CommunityBadge
										community={b.community}
										slot={b.slot}
										level={b.level}
										exp={b.exp}
										srcTag={srcTag}
										className={
											b.exp - now < BADGE_EXPIRY_WARN_SECS
												? 'c-community-badge--expiring'
												: undefined
										}
									/>
									<Text size="sm" emphasis="muted" title={formatUnixTime(b.exp)}>
										{shortExpiry(b.exp, t)}
									</Text>
								</HBox>
							))}
						</HBox>
					)}
					<ProfileStatusBadge profile={member} />
					{hasMenu ? (
						<Menu
							trigger={
								<Button
									size="sm"
									variant="soft"
									color="secondary"
									aria-label={roleHint && `${roleHint}: ${roleLabel}`}
								>
									{roleLabel}
									<IcDropdown />
								</Button>
							}
						>
							{canChangeRole &&
								assignableRoles.map((role) => (
									<MenuItem
										key={role.value}
										label={role.label}
										selected={memberRole === role.value}
										onClick={() => onRoleChange?.(member.idTag, role.value)}
									/>
								))}
							{canChangeRole && (onAward || unsuspendItem || onRemove) && (
								<MenuDivider />
							)}
							{onAward && (
								<MenuItem
									label={t('Award badge…')}
									onClick={() => onAward(member)}
								/>
							)}
							{onAward &&
								badges?.map((b) => (
									<MenuItem
										key={b.key}
										label={t('Renew {{badge}}', {
											badge: badgeLabel(b.slot, b.level, t)
										})}
										onClick={() => onAward(member, b.slot)}
									/>
								))}
							{onAward && (unsuspendItem || onRemove) && <MenuDivider />}
							{unsuspendItem}
							{unsuspendItem && onRemove && <MenuDivider />}
							{removeItem}
						</Menu>
					) : (
						showBadge && (
							<Badge variant="outline" color="secondary">
								{roleLabel}
							</Badge>
						)
					)}
				</>
			}
		/>
	)
}

export function ProfileConnections({
	profile,
	communityRoles,
	isCommunity = false,
	showPageHeader = false
}: ProfileTabProps) {
	const { t } = useTranslation()
	const location = useLocation()
	const { getClientFor } = useApiContext()
	const [auth] = useAuth()
	const toast = useToast()
	const [activeContext] = useAtom(activeContextAtom)
	const [profiles, setProfiles] = React.useState<Profile[]>([])
	const [subTab, setSubTab] = React.useState<'active' | 'requests' | 'invitations'>('active')
	const [invitationCount, setInvitationCount] = React.useState(0)
	const [inviteOpen, setInviteOpen] = React.useState(false)
	const [refreshTick, setRefreshTick] = React.useState(0)
	const [showFilter, setShowFilter] = React.useState(false)
	const [search, setSearch] = React.useState('')
	const [roleFilter, setRoleFilter] = React.useState<CommunityRole | 'all'>('all')
	const roles = React.useMemo(() => getRoles(t), [t])

	// Check user's role in community context
	// Use communityRoles prop (from proxy token) OR activeContext roles if we're in the viewed community
	const isInViewedCommunity = activeContext?.idTag === profile.idTag
	const userRole = isInViewedCommunity
		? getHighestRole(activeContext?.roles)
		: getHighestRole(communityRoles)
	const userRoleLevel = userRole ? ROLE_LEVELS[userRole] : 0
	const canManageMembers = isCommunity && userRoleLevel >= ROLE_LEVELS.moderator
	const canChangeRoles = isCommunity && userRoleLevel >= ROLE_LEVELS.moderator
	const canAward = isCommunity && userRoleLevel >= ROLE_LEVELS.moderator
	const requestCount = usePendingConnRequests(
		canManageMembers ? profile.idTag : undefined,
		fromPerson
	)
	const bumpRequests = useSetAtom(partnerRequestsVersionAtom)
	const [memberBadges, setMemberBadges] = React.useState<Map<string, ReceivedBadge[]>>(
		() => new Map()
	)
	const [awardTarget, setAwardTarget] = React.useState<{ member: Profile; slot?: BadgeSlot }>()
	const openAward = React.useCallback((member: Profile, slot?: BadgeSlot) => {
		setAwardTarget({ member, slot })
	}, [])

	const triggerRefresh = React.useCallback(() => {
		setRefreshTick((n) => n + 1)
		bumpRequests((n) => n + 1)
	}, [bumpRequests])

	React.useEffect(
		function loadBadges() {
			if (!canAward) return
			// Explicit: BDG is visibility connected; moderators list what the community issued.
			const client = getClientFor(profile.idTag, { explicit: true })
			if (!client) return
			let cancelled = false
			;(async function () {
				try {
					const actions = await listBadgeActions(client, { issuerIdTag: profile.idTag })
					const byMember = new Map<string, ReceivedBadge[]>()
					for (const [tag, byKey] of latestBadges(actions)) {
						byMember.set(tag, [...byKey.values()])
					}
					if (!cancelled) setMemberBadges(byMember)
				} catch (err) {
					console.error('Failed to load member badges', err)
				}
			})()
			return () => {
				cancelled = true
			}
		},
		[canAward, profile.idTag, refreshTick, getClientFor]
	)

	// `connected === true` is the membership signal; a pending request and
	// undefined/false are NOT members. The /profiles list also includes
	// invited-but-unaccepted people, so the Active tab and the Invitations
	// "accepted" derivation must filter on this.
	// Suspended rows only for the leader, who alone can unsuspend; don't trust the server's filter.
	const isLeader = userRoleLevel === ROLE_LEVELS.leader
	const memberProfiles = React.useMemo(
		() =>
			profiles.filter((p) => p.connected === true && (isLeader || p.status !== 'suspended')),
		[profiles, isLeader]
	)
	const connectedMemberTags = React.useMemo(
		() => new Set(memberProfiles.map((p) => p.idTag)),
		[memberProfiles]
	)

	const roleCounts = React.useMemo(() => {
		const counts: Record<string, number> = {}
		for (const p of memberProfiles) {
			const r = getHighestRole(p.roles) || 'follower'
			counts[r] = (counts[r] || 0) + 1
		}
		return counts
	}, [memberProfiles])

	const filteredMembers = React.useMemo(() => {
		const q = search.trim().toLowerCase()
		return memberProfiles.filter((p) => {
			if (roleFilter !== 'all' && (getHighestRole(p.roles) || 'follower') !== roleFilter)
				return false
			if (
				q &&
				!(p.name || '').toLowerCase().includes(q) &&
				!p.idTag.toLowerCase().includes(q)
			)
				return false
			return true
		})
	}, [memberProfiles, search, roleFilter])

	React.useEffect(
		function loadConnections() {
			if (!auth) return
			const client = getClientFor(profile.idTag, { auth: 'preferred' })
			if (!client) return
			let cancelled = false
			;(async function () {
				try {
					// `status` only takes effect for the leader (owner tier) — everyone
					// else still gets A/M, so suspended members stay hidden from them.
					const profiles = await client.profiles.listAll({
						type: 'person',
						status: ['active', 'muted', 'suspended']
					})
					if (!cancelled) setProfiles(profiles as Profile[])
				} catch (err) {
					console.error('Failed to load member profiles', err)
					if (!cancelled) toast.error(t('Failed to load members'))
				}
			})()
			return () => {
				cancelled = true
			}
		},
		[auth, location.search, refreshTick, profile.idTag, getClientFor, toast, t]
	)

	React.useEffect(
		function loadCounts() {
			if (!isCommunity || !canManageMembers) return
			// Explicit: leader-only management data for a community the user
			// joined; it cannot be read anonymously at all.
			const client = getClientFor(profile.idTag, { explicit: true })
			if (!client) return
			let cancelled = false
			// The CONN half is `usePendingConnRequests`. Home-side INVT copies rest at 'A' (kept for
			// the SUBS/CONN invitation lookup; acceptance never changes it), so a ['C','P'] filter
			// under-counts: list ['C','P','A'] (revoked/declined drop out server-side) and count
			// those whose invitee isn't a connected member yet, as the Invitations list does.
			client.actions
				.list({
					type: 'INVT',
					subject: '@' + profile.idTag,
					status: ['confirmation', 'pending', 'active']
				})
				.then((rs) => {
					if (cancelled) return
					const pending = (rs as ActionView[]).filter(
						(a) => !(a.audience?.idTag && connectedMemberTags.has(a.audience.idTag))
					)
					setInvitationCount(pending.length)
				})
				.catch((err) => {
					console.error('Failed to load INVT counts', err)
					if (!cancelled) setInvitationCount(0)
				})
			return () => {
				cancelled = true
			}
		},
		[
			profile.idTag,
			canManageMembers,
			isCommunity,
			refreshTick,
			getClientFor,
			connectedMemberTags
		]
	)

	// Handle role change
	async function handleRoleChange(memberIdTag: string, newRole: CommunityRole) {
		try {
			// Explicit: a user-initiated administrative change.
			const client = getClientFor(profile.idTag, { explicit: true })
			if (!client) throw new Error('No API client for community')
			await client.profiles.adminUpdate(memberIdTag, { roles: [newRole] })
			// Update local state
			setProfiles((prev) =>
				prev.map((p) => (p.idTag === memberIdTag ? { ...p, roles: [newRole] } : p))
			)
			toast.success(t('Role updated'))
		} catch (err) {
			console.error('Failed to update role:', err)
			toast.error(t('Failed to update role'))
		}
	}

	async function handleUnsuspend(memberIdTag: string) {
		try {
			// Explicit: a user-initiated administrative change.
			const client = getClientFor(profile.idTag, { explicit: true })
			if (!client) throw new Error('No API client for community')
			await client.profiles.adminUpdate(memberIdTag, { status: 'active' })
			setProfiles((prev) =>
				prev.map((p) => (p.idTag === memberIdTag ? { ...p, status: 'active' } : p))
			)
			toast.success(t('Member unsuspended'))
		} catch (err) {
			console.error('Failed to unsuspend member:', err)
			toast.error(t('Failed to unsuspend member'))
		}
	}

	// Handle member removal
	async function handleRemoveMember(memberIdTag: string) {
		try {
			// Explicit: a user-initiated administrative change.
			const client = getClientFor(profile.idTag, { explicit: true })
			if (!client) throw new Error('No API client for community')
			await client.actions.create({
				type: 'CONN',
				subType: 'DEL',
				audienceTag: memberIdTag
			})
			// Remove from local state
			setProfiles((prev) => prev.filter((p) => p.idTag !== memberIdTag))
			toast.success(t('Member removed'))
		} catch (err) {
			console.error('Failed to remove member:', err)
			toast.error(t('Failed to remove member'))
		}
	}

	const activeMembersList = (
		<List variant="divided" aria-label={t('Members')}>
			{filteredMembers.map((p) => {
				const targetLevel = ROLE_LEVELS[getHighestRole(p.roles) || 'follower']
				const isSelf = p.idTag === auth?.idTag
				const canManageThisMember =
					!isSelf && (userRoleLevel > targetLevel || userRoleLevel === ROLE_LEVELS.leader)
				return (
					<MemberCard
						key={p.idTag}
						member={p}
						srcTag={profile.idTag}
						showRoleControls={canManageMembers && canManageThisMember}
						canChangeRole={canChangeRoles && canManageThisMember}
						onRoleChange={
							canChangeRoles && canManageThisMember ? handleRoleChange : undefined
						}
						onRemove={
							canManageMembers && canManageThisMember ? handleRemoveMember : undefined
						}
						onUnsuspend={
							userRoleLevel === ROLE_LEVELS.leader ? handleUnsuspend : undefined
						}
						actorRoleLevel={userRoleLevel}
						badges={memberBadges.get(p.idTag)}
						onAward={canAward ? openAward : undefined}
					/>
				)
			})}
		</List>
	)

	const filterSidebar = (
		<VBox gap={2} padding={2}>
			<SearchInput
				aria-label={t('Search members')}
				placeholder={t('Search members')}
				value={search}
				onChange={(e) => setSearch(e.target.value)}
			/>
			<Nav vertical aria-label={t('Role')}>
				<Nav.Section label={t('Role')}>
					<Nav.Item
						label={t('All')}
						count={memberProfiles.length}
						active={roleFilter === 'all'}
						onClick={() => setRoleFilter('all')}
					/>
					{roles
						.filter((r) => roleCounts[r.value] > 0)
						.map((r) => (
							<Nav.Item
								key={r.value}
								label={r.label}
								count={roleCounts[r.value]}
								active={roleFilter === r.value}
								onClick={() => setRoleFilter(r.value)}
							/>
						))}
				</Nav.Section>
			</Nav>
		</VBox>
	)

	const partnersHeading = (
		<Heading level={3} className="mt-3 mb-1">
			{t('Partner communities')}
		</Heading>
	)
	const pageHeader = (actions?: React.ReactNode) => (
		<PeopleHeader
			variant="community"
			title={profile.name || profile.idTag}
			subtitle={`${t('Members')} · ${memberProfiles.length}`}
			profilePic={profile.profilePic}
			srcTag={profile.idTag}
			actions={actions}
		/>
	)

	// For communities with moderator+ access, show sub-tabs (Active / Requests / Invitations)
	if (isCommunity && canManageMembers) {
		const communityContent = (
			<>
				{/* On the routed page Invite members lives in the PageHeader
				    (FAB below md); embedded in a profile tab it wraps under the tabs. */}
				<HBox gap={2} align="center" wrap className="mb-2">
					<Tabs
						className="flex-fill"
						value={subTab}
						onTabChange={(v) => setSubTab(v as typeof subTab)}
					>
						<Tab value="active">{t('Active')}</Tab>
						<Tab value="requests" count={requestCount || undefined}>
							{t('Requests')}
						</Tab>
						<Tab value="invitations" count={invitationCount || undefined}>
							{t('Invitations')}
						</Tab>
					</Tabs>
					{!showPageHeader && (
						<Button
							color="primary"
							icon={<IcAdd />}
							onClick={() => setInviteOpen(true)}
						>
							{t('Invite members')}
						</Button>
					)}
				</HBox>

				{subTab === 'active' && activeMembersList}
				{subTab === 'requests' && (
					<PendingRequestsList
						communityIdTag={profile.idTag}
						getClientFor={getClientFor}
						onChange={triggerRefresh}
						// Partnership requests are answered on the communities page
						filter={fromPerson}
					/>
				)}
				{subTab === 'invitations' && (
					<InvitationsList
						communityIdTag={profile.idTag}
						getClientFor={getClientFor}
						connectedMemberTags={connectedMemberTags}
						onChange={triggerRefresh}
					/>
				)}

				<InviteMembersDialog
					open={inviteOpen}
					onClose={() => setInviteOpen(false)}
					communityIdTag={profile.idTag}
					communityName={profile.name}
					onSent={triggerRefresh}
				/>

				{awardTarget && (
					<AwardBadgeDialog
						open
						onClose={() => setAwardTarget(undefined)}
						communityIdTag={profile.idTag}
						member={awardTarget.member}
						current={memberBadges.get(awardTarget.member.idTag) ?? []}
						slot={awardTarget.slot}
						onAwarded={triggerRefresh}
					/>
				)}
			</>
		)

		if (!showPageHeader) {
			return (
				<>
					{communityContent}
					<PartnerCommunities community={profile} title={partnersHeading} />
				</>
			)
		}

		return (
			<>
				<Fcd.Container className="g-1">
					<Fcd.Filter isVisible={showFilter} hide={() => setShowFilter(false)}>
						{subTab === 'active' ? filterSidebar : null}
					</Fcd.Filter>
					<Fcd.Content
						width="reading"
						header={pageHeader(
							<>
								{subTab === 'active' && (
									<DrawerToggle onClick={() => setShowFilter(true)} />
								)}
								<Button
									className="sm-hide"
									color="primary"
									icon={<IcAdd />}
									onClick={() => setInviteOpen(true)}
								>
									{t('Invite members')}
								</Button>
							</>
						)}
					>
						{communityContent}
					</Fcd.Content>
				</Fcd.Container>
				<FAB
					className="md-hide lg-hide"
					icon={<IcAdd />}
					aria-label={t('Invite members')}
					onClick={() => setInviteOpen(true)}
				/>
			</>
		)
	}

	// For communities (non-moderators), use MemberCard with no role controls
	if (isCommunity) {
		if (!showPageHeader) {
			return (
				<>
					{activeMembersList}
					<PartnerCommunities community={profile} title={partnersHeading} />
				</>
			)
		}

		return (
			<Fcd.Container className="g-1">
				<Fcd.Filter isVisible={showFilter} hide={() => setShowFilter(false)}>
					{filterSidebar}
				</Fcd.Filter>
				<Fcd.Content
					width="reading"
					header={pageHeader(<DrawerToggle onClick={() => setShowFilter(true)} />)}
				>
					{activeMembersList}
				</Fcd.Content>
			</Fcd.Container>
		)
	}

	// My own person tenant: my followers/connections, each with the role I give them
	if (auth?.idTag === profile.idTag) {
		return (
			<List variant="divided" aria-label={t('Connections')}>
				{profiles
					.filter((p) => p.idTag !== auth.idTag && (p.connected === true || p.follower))
					.map((p) => (
						<MemberCard
							key={p.idTag}
							member={p}
							srcTag={profile.idTag}
							canChangeRole
							onRoleChange={handleRoleChange}
							actorRoleLevel={ROLE_LEVELS.leader}
							roleHint={t('Their role with you')}
						/>
					))}
			</List>
		)
	}

	// For other personal profiles, use original ProfileListCard
	return (
		<List variant="divided" aria-label={t('Connections')}>
			{profiles.map((p) => (
				<ProfileListCard key={p.idTag} profile={p} srcTag={profile.idTag} />
			))}
		</List>
	)
}

function ProfileView() {
	const _loc = useLocation()
	const { t } = useTranslation()

	const [auth] = useAuth()
	const [activeContext] = useAtom(activeContextAtom)
	const { api } = useApi()
	const { getTokenFor } = useApiContext()
	const { rememberStoredTrust } = useProfileTrust()
	const dialog = useDialog()
	const toast = useToast()
	const params = useParams()
	const idTag = params.idTag == 'me' ? (auth?.idTag ?? api?.idTag) : params.idTag || auth?.idTag
	const own = idTag == auth?.idTag
	const [profile, setProfile] = React.useState<FullProfile>()
	const [localProfile, setLocalProfile] = React.useState<LocalProfile>()
	// Tick to force profile refetch after a trust decision so cached proxy-token-gated
	// content reloads with the new auth state.
	const [trustTick, setTrustTick] = React.useState(0)
	// Why the profile failed to load; shown instead of the skeleton while there is no profile.
	const [loadError, setLoadError] = React.useState<unknown>()
	// The relationship command in flight (guards re-entry, drives button/menu busy state)
	const [busy, setBusy] = React.useState<ProfileCmd>()
	// User's roles in the viewed community (fetched via proxy token)
	const [communityRoles, setCommunityRoles] = React.useState<string[]>([])
	const porch = usePorch(idTag, communityRoles)
	//console.log('Profile', idTag, profile, 'contextIdTag', contextIdTag)

	// Fetch user's roles when viewing a community profile
	React.useEffect(
		function loadCommunityRoles() {
			if (!idTag || own) {
				setCommunityRoles([])
				return
			}
			// Fetch proxy token to get user's roles in this community
			getTokenFor(idTag)
				.then((result) => {
					if (result?.roles) {
						setCommunityRoles(result.roles)
					} else {
						setCommunityRoles([])
					}
				})
				.catch((err) => {
					console.warn('Profile: failed to fetch community roles:', err)
					setCommunityRoles([])
				})
		},
		[idTag, own, getTokenFor, trustTick]
	)

	React.useEffect(
		function load() {
			if (!idTag) return
			if (!api) return

			setLoadError(undefined)
			if (idTag != profile?.idTag) {
				setProfile(undefined)
				setLocalProfile(undefined)
			}

			let cancelled = false
			let offChanged: (() => void) | undefined

			if (own) {
				// Only the latest load lands: a slow reload must not overwrite a newer one.
				let seq = 0
				const loadOwn = () => {
					const n = ++seq
					api!.profiles
						.getOwnFull()
						.then((p) => {
							if (!cancelled && n === seq) setProfile(p as unknown as FullProfile)
						})
						.catch((err) => {
							console.warn('Profile: failed to load own profile', err)
							if (!cancelled && n === seq) setLoadError(err)
						})
				}
				loadOwn()
				// The shown badges changed (Settings → Badges, or a notification).
				shownBadgeEvents.addEventListener('changed', loadOwn)
				offChanged = () => shownBadgeEvents.removeEventListener('changed', loadOwn)
			} else {
				// Trust-gated: ask getTokenFor for a proxy token. The gate returns
				// null for 'never' / 'X' / no decision and a fresh token for
				// 'always' / 'S'. Without this the remote /me/full call is always
				// anonymous and a trust change has no visible effect on the page
				// content until a manual reload.
				getTokenFor(idTag!)
					.then((result) => api!.profiles.getRemoteFull(idTag!, result?.token))
					.then((p) => {
						if (cancelled) return
						// Bound to the routed idTag, so badge `aud` checks the identity in the URL.
						if (p.idTag.toLowerCase() !== idTag!.toLowerCase()) {
							console.warn('Profile: remote returned another idTag', p.idTag, idTag)
							setProfile(undefined)
							// Shown as "Profile not found": the node does not serve this identity.
							setLoadError(new FetchError('E-CORE-NOTFOUND', 'idTag mismatch', 404))
							return
						}
						setProfile(p as unknown as FullProfile)
					})
					.catch((err) => {
						if (cancelled) return
						console.warn('Profile: failed to load remote profile', err)
						setProfile(undefined)
						setLoadError(err)
					})
			}

			if (auth) {
				api!.profiles
					.get(idTag!)
					.then((p) => {
						if (cancelled) return
						setLocalProfile(p ?? {})
						// Populate the stored-trust cache from the local profile row so
						// the fetch gate can answer "always / never / ask" synchronously.
						if (!own && idTag) {
							rememberStoredTrust(idTag, p?.trust ?? null)
						}
						// `connected` is a bool on the wire, so a sent request reads `false`;
						// the `connection=pending` filter is what still knows about it.
						if (!own && p && p.connected !== true) {
							api!.profiles
								.list({ idTag: idTag!, connection: 'pending' })
								.then((rows) => {
									if (!cancelled && rows.length) {
										setLocalProfile({ ...p, connected: 'pending' })
									}
								})
								.catch(() => {})
						}
					})
					.catch(() => {
						if (!cancelled) setLocalProfile({})
					})
			} else {
				setLocalProfile({})
			}

			return () => {
				cancelled = true
				offChanged?.()
			}
		},
		[api, idTag, profile?.idTag, auth?.idTag, trustTick, own, rememberStoredTrust, getTokenFor]
	)

	// Listen for connection acceptance via WsBus
	const { loadCommunities } = useCommunitiesList()

	useWsBus({ types: ['action'] }, (msg) => {
		const action = msg.data as ActionView
		if (action.type === 'CONN' && action.subType === 'ACC') {
			// Connection accepted — update profile if we're viewing the acceptor
			if (action.issuer?.idTag === idTag) {
				setLocalProfile((p) => (p ? { ...p, connected: true } : p))
				// Refresh communities list if it's a community
				if (profile?.type === 'community') {
					loadCommunities()
				}
			}
		}
	})

	// Determine if user can edit this profile (own profile OR community leader)
	const isInViewedCommunity = activeContext?.idTag === profile?.idTag
	const userRole = isInViewedCommunity
		? getHighestRole(activeContext?.roles)
		: getHighestRole(communityRoles)
	const canEdit = own || (profile?.type === 'community' && userRole === 'leader')

	const updateProfile: ProfileTabProps['updateProfile'] = !canEdit
		? undefined
		: async function updateProfile(patch: ProfilePatch) {
				//console.log('updateProfile', patch)
				let res: unknown
				if (own) {
					// Own profile: direct API call
					res = await api?.profiles.updateOwn(patch)
				} else {
					// Community profile: explicit user edit — bypass the profile-trust
					// gate and always fetch the proxy token.
					const proxyResult = await getTokenFor(profile!.idTag, { explicit: true })
					if (!proxyResult?.token) throw new Error('Failed to get proxy token')
					const response = await fetch(`${getInstanceUrl(profile!.idTag)}/api/me`, {
						method: 'PATCH',
						headers: {
							Authorization: `Bearer ${proxyResult.token}`,
							'Content-Type': 'application/json'
						},
						body: JSON.stringify(patch)
					})
					if (!response.ok) throw new Error(`Profile update failed: ${response.status}`)
					res = (await response.json()).data
				}
				// Use response extra if available, otherwise optimistic merge
				const updated = res as FullProfile | undefined
				const responseExtra = updated?.extra
				setProfile((prev) => ({
					...(prev as FullProfile),
					...updated,
					extra: responseExtra ?? prev?.extra
				}))
			}

	// Every relationship write: re-entry guard, busy state, success toast (if any), friendly error.
	async function run(cmd: ProfileCmd, fn: () => Promise<void>, successMsg?: string) {
		if (busy) return
		setBusy(cmd)
		try {
			await fn()
			if (successMsg) toast.success(successMsg)
		} catch (err) {
			console.error(`Profile: ${cmd} failed`, err)
			toast.error(friendlyError(t, err))
		} finally {
			setBusy(undefined)
		}
	}

	async function onFollow() {
		if (!profile || localProfile?.following) return
		const followAction: NewAction = { type: 'FLLW', audienceTag: profile.idTag }
		await run('follow', async () => {
			await api!.actions.create(followAction)
			setLocalProfile((p) => (p ? { ...p, following: true } : p))
		})
	}

	async function onUnfollow() {
		if (!profile || !localProfile?.following) return
		const unfollowAction: NewAction = {
			type: 'FLLW',
			subType: 'DEL',
			audienceTag: profile.idTag
		}
		await run('unfollow', async () => {
			await api!.actions.create(unfollowAction)
			setLocalProfile((p) => (p ? { ...p, following: false } : p))
		})
	}

	async function onConnect() {
		if (!profile || localProfile?.connected) return

		let content: string | undefined
		// Auto-accept community: the join takes effect immediately.
		const autoJoin = profile.type === 'community' && profile.settings?.connectionMode === 'A'

		if (autoJoin) {
			// Auto-accept community: simple confirm, no message
			const confirmed = await dialog.confirm(
				t('Join community'),
				t('Do you want to join this community?')
			)
			if (!confirmed) return
			content = ''
		} else {
			// Person or manual-approve community: text dialog with optional message
			const title = profile.type === 'community' ? t('Join request') : t('Connection request')
			const description =
				profile.type === 'community'
					? t('Send a join request to this community?')
					: t('Are you sure you want to send a connection request?')
			content = await dialog.askText(title, description, {
				placeholder: t('Personalize the connection request'),
				multiline: true
			})
			if (content == undefined) return
		}

		const connectAction: NewAction = {
			type: 'CONN',
			audienceTag: profile.idTag,
			content
		}
		await run(
			'connect',
			async () => {
				await api!.actions.create(connectAction)
				setLocalProfile((p) => (p ? { ...p, connected: autoJoin ? true : 'pending' } : p))
			},
			autoJoin ? t('Joined {{name}}', { name: profile.name }) : t('Request sent')
		)
	}

	async function onDisconnect() {
		if (!profile || !localProfile?.connected) return
		if (
			!(await dialog.confirm(
				t('Cancel connection'),
				t('Are you sure you want to disconnect?')
			))
		)
			return
		const disconnectAction: NewAction = {
			type: 'CONN',
			subType: 'DEL',
			audienceTag: profile.idTag
		}
		const successMsg =
			localProfile.connected === 'pending'
				? t('Request withdrawn')
				: profile.type === 'community'
					? t('You left {{name}}', { name: profile.name })
					: t('Disconnected')
		await run(
			'disconnect',
			async () => {
				await api!.actions.create(disconnectAction)
				setLocalProfile((p) => (p ? { ...p, connected: undefined } : p))
			},
			successMsg
		)
	}

	async function onBlock() {
		if (!profile || localProfile?.status == 'blocked') return
		await run(
			'block',
			async () => {
				await api!.profiles.updateConnection(profile.idTag, { status: 'blocked' })
				setLocalProfile((p) => (p ? { ...p, status: 'blocked' } : p))
			},
			t('Blocked')
		)
	}

	async function onUnblock() {
		if (!profile || localProfile?.status != 'blocked') return
		await run(
			'unblock',
			async () => {
				await api!.profiles.updateConnection(profile.idTag, { status: 'active' })
				setLocalProfile((p) => (p ? { ...p, status: 'active' } : p))
			},
			t('Unblocked')
		)
	}

	// Determine if this is a community profile
	const isCommunity = profile?.type === 'community'

	if (!profile) {
		if (loadError) {
			const notFound = loadError instanceof FetchError && loadError.httpStatus === 404
			return (
				<LoadError
					error={loadError}
					onRetry={() => {
						setLoadError(undefined)
						setTrustTick((n) => n + 1)
					}}
					title={
						notFound
							? t('Profile not found')
							: t("This profile's server can't be reached")
					}
				/>
			)
		}
		return <ProfileSkeleton />
	}

	return (
		<ProfilePage
			profile={profile}
			setProfile={setProfile}
			localProfile={localProfile}
			updateProfile={updateProfile}
			profileCmds={{
				onFollow,
				onUnfollow,
				onConnect,
				onDisconnect,
				onBlock,
				onUnblock,
				busy
			}}
			communityRoles={communityRoles}
			getTokenFor={getTokenFor}
			onTrustDecision={() => setTrustTick((n) => n + 1)}
			roomCount={porch.rooms?.length}
		>
			<Routes>
				<Route
					path="/"
					element={<ProfileAbout profile={profile} updateProfile={updateProfile} />}
				/>
				<Route
					path="/about"
					element={<ProfileAbout profile={profile} updateProfile={updateProfile} />}
				/>
				<Route
					path="/feed"
					element={<ProfileFeed profile={profile} updateProfile={updateProfile} />}
				/>
				<Route
					path="/connections"
					element={
						<ProfileConnections
							profile={profile}
							updateProfile={updateProfile}
							communityRoles={communityRoles}
							isCommunity={isCommunity}
						/>
					}
				/>
				<Route
					path="/rooms"
					element={
						<Navigate replace to={roomsPath(ctxBase(profile.idTag, auth?.idTag))} />
					}
				/>
				<Route path="/*" element={null} />
			</Routes>
		</ProfilePage>
	)
}

export function PeoplePage() {
	const { t } = useTranslation()
	const [auth] = useAuth()
	const [activeContext] = useAtom(activeContextAtom)

	// The URL is the source of truth for which context this page shows. `ctx.isHome`
	// already collapses `~` and the node's own idTag; the signed-in user's own idTag is
	// the personal page too, on a node they are only a guest of.
	const ctx = useCtx()
	const isHomeContext = ctx.isHome || ctx.idTag === auth?.idTag

	// Personal People page: the user's own connections. This is correct immediately,
	// so render it without waiting for the active context to resolve.
	if (isHomeContext) {
		return <PersonListPage />
	}

	// Community People page. On a hard reload, activeContextAtom starts null and is
	// set asynchronously by CtxProvider -> setActiveContext. Until the active
	// context has switched to match THIS community URL, show a spinner. Falling
	// through to PersonListPage here is what caused personal connections to flash
	// before the community members loaded.
	if (activeContext?.type === 'community' && activeContext.idTag === ctx.idTag) {
		const communityProfile = {
			tnId: 0,
			idTag: activeContext.idTag,
			name: activeContext.name,
			type: 'community' as const,
			profilePic: activeContext.profilePic
		}
		return (
			<ProfileConnections
				profile={communityProfile}
				isCommunity
				communityRoles={activeContext.roles}
				showPageHeader
			/>
		)
	}

	return (
		<Center className="w-100 h-100">
			<LoadingSpinner size="lg" label={t('Loading...')} />
		</Center>
	)
}

/**
 * The `profile/…` branch of the context route — **guest-visible**, which is why it is split
 * from `authedProfileRoutes` below: a share link lands anonymous visitors on a profile, and
 * bouncing them to `/login` would break it. The splat is load-bearing — `ProfileView` runs
 * its own descendant `<Routes>` for the sub-pages.
 *
 * A plain function, not a component — see `layout.tsx` for why.
 */
export function profileRoutes() {
	return <Route path="profile/:idTag/*" element={<ProfileView />} />
}

/**
 * The `users` and `communities/…` branches — everything in this file that needs a
 * session. Declared under the route tree's `RequireAuth` guard.
 */
export function authedProfileRoutes() {
	return (
		<>
			<Route path="users" element={<PeoplePage />} />
			<Route path="communities" element={<CommunityListPage />} />
			<Route path="communities/map" element={<CommunityMap />} />
			<Route path="communities/create" element={<CreateCommunity />} />
			<Route path="communities/create/:providerType" element={<CreateCommunity />} />
			<Route path="communities/create/:providerType/:idpStep" element={<CreateCommunity />} />
			<Route
				path="communities/create/:providerType/:idpStep/:provider"
				element={<CreateCommunity />}
			/>
		</>
	)
}

// vim: ts=4
