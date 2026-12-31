// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient } from '@cloudillo/core'
import {
	Alert,
	absChannel,
	actionContextTag,
	Badge,
	Button,
	Card,
	CommunityBadgeRow,
	Divider,
	DocBar,
	EmptyState,
	Fcd,
	friendlyError,
	HatVia,
	HBox,
	Heading,
	IcAdd,
	IcAll,
	IcBack,
	IcCamera,
	IcClose,
	IcImage,
	IcOffline,
	IconText,
	IcSearch,
	IcSend,
	IcTag,
	IcVideo,
	LoadError,
	LoadMoreTrigger,
	Menu,
	MenuItem,
	Meta,
	Panel,
	ProfilePicture,
	ProfilePopover,
	parseChannel,
	RichText,
	RichTextInput,
	RoomChip,
	roomTitleHint,
	SearchInput,
	SkeletonCard,
	Spacer,
	Tag,
	Text,
	TimeFormat,
	Toolbar,
	useApi,
	useAuth,
	useIsDesktop,
	useIsMobile,
	useProfileBadges,
	useToast,
	VBox
} from '@cloudillo/react'
import type { ActionView, NewAction } from '@cloudillo/types'
import * as T from '@symbion/runtype'
import { useAtom, useAtomValue, useSetAtom } from 'jotai'
import { selectAtom } from 'jotai/utils'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import {
	Link,
	useLocation,
	useNavigate,
	useNavigationType,
	useParams,
	useSearchParams
} from 'react-router-dom'
import '@cloudillo/react/components.css'

import {
	useApiContext,
	useCanModerate,
	useCommunitiesList,
	useContextAwareApi,
	useCtx,
	useCurrentContextIdTag,
	useProfileTrust
} from '../context/index.js'
import { IcRepost, IcRoom, IcStar, IcUnstar } from '../icons.js'
import { useMutedRooms } from '../lib/room-mute.js'
import {
	createdAtToSeconds,
	feedReadTs,
	feedSeedLoadedAtom,
	INITIAL_UNREAD_WINDOW_SEC,
	nowSeconds,
	readPositionAtom,
	secondsToIso,
	unreadCountAtom,
	useBottomDwell,
	useReadMarker,
	useReadPositionTracker,
	useScrollEngaged
} from '../read-position.js'
import { ctxBase, feedPath, filesPath, profilePath, roomsPath } from '../routes.js'
import { ShellSyncIndicator } from '../sync/ShellSyncIndicator.js'
import { DrawerToggle } from '../ui/DrawerToggle.js'
import { useBarSearch } from '../ui/use-bar-search.js'
import { useWsBus } from '../ws-bus.js'
import { feedViewModeAtom } from './feed/atoms.js'
import { HatComposeStrip, useHatFor } from './feed/ComposePanel.js'
import { type DocPostIntent, pendingDocPostAtom } from './feed/doc-post-intent.js'
import { FeedFilterBar } from './feed/FeedFilterBar.js'
import { FeedInfoPanel } from './feed/FeedInfoPanel.js'
import { FeedSidebar, SOURCE_FILTERS } from './feed/FeedSidebar.js'
import {
	accessToQuery,
	applyStarOverlay,
	canDecidePost,
	FEED_ACCESS,
	FEED_TYPES,
	type FeedAccess,
	type FeedType,
	feedTypeQuery,
	filterByAccess,
	isGoneStatus,
	isUnpublishedStatus,
	mergeHomeUserData,
	sourceToQuery
} from './feed/feed-query.js'
import {
	type AudienceTarget,
	CommentBadge,
	ComposePanel,
	collapsePartnerships,
	DraftsPanel,
	EmbeddedPostCard,
	EngagementDialog,
	NewPostsBanner,
	PartnershipCard,
	PostMenu,
	parseReactionCounts,
	ReactionPicker,
	ReadDivider,
	totalReactions,
	updateReactionCounts,
	useFeedPosts,
	useUnreadPosts
} from './feed/index.js'
import { LiveDocCard } from './feed/LiveDocCard.js'
import { parseLiveDocContent } from './feed/live-doc.js'
import { NewPostButton } from './feed/NewPostButton.js'
import { Document, hasPlayableVariant, Images, Video } from './feed/PostMedia.js'
import { PostThumb } from './feed/PostThumb.js'
import { pendingQuoteAtom } from './feed/quote-intent.js'
import {
	feedSnapshotEpoch,
	getFeedSnapshot,
	pickSnapshot,
	setFeedSnapshot
} from './feed/snapshot.js'
import { useDecideHeld } from './feed/useDecideHeld.js'
import { useHomeApi } from './feed/useHomeApi.js'
import { getVisibilityMeta } from './feed/VisibilitySelector.js'
import { useEnterableRooms } from './shared/RoomPicker.js'

//////////////////////
// Action datatypes //
//////////////////////
interface PostAction extends ActionView {
	type: 'POST'
	stat?: {
		ownReaction?: string
		reactions?: string
		lastCommentAt?: string
		commentCount?: number
	}
}

export type ActionEvt = PostAction | ActionView

////////////////////
// Comment Action //
////////////////////
interface CommentProps {
	className?: string
	action: ActionView
	srcTag: string
}
function Comment({ className, action, srcTag }: CommentProps) {
	const urlContext = useCtx().base
	const [auth] = useAuth()
	// Home node, by the issuer's tag — never from the embedded `ProfileInfo`.
	const badges = useProfileBadges(action.issuer.idTag)
	if (typeof action.content != 'string') return null
	const to = profilePath(urlContext, action.issuer.idTag)

	return (
		<HBox gap={2} className={className}>
			<ProfilePopover idTag={action.issuer.idTag}>
				<Link to={to} tabIndex={-1} aria-hidden="true">
					<ProfilePicture
						profile={action.issuer}
						srcTag={srcTag}
						size="sm"
						hat={action.hat}
					/>
				</Link>
			</ProfilePopover>
			<VBox className="flex-fill w-min-0">
				<Text as="div" size="sm">
					<HatVia
						hat={action.hat}
						srcTag={srcTag}
						name={
							<ProfilePopover idTag={action.issuer.idTag}>
								<Link to={to} className="font-semibold">
									{action.issuer.name || action.issuer.idTag}
								</Link>
							</ProfilePopover>
						}
					/>{' '}
					<CommunityBadgeRow badges={badges} max={1} size={18} srcTag={auth?.idTag} />
					<Text emphasis="muted">
						{' · '}
						<TimeFormat time={action.createdAt} />
					</Text>
				</Text>
				<RichText text={action.content} />
			</VBox>
		</HBox>
	)
}

// New Post
function NewComment({
	parentAction,
	className,
	style,
	onSubmit
}: {
	parentAction: ActionView
	className?: string
	style?: React.CSSProperties
	onSubmit?: (action: ActionView) => void
}) {
	const { t } = useTranslation()
	const { api } = useApi()
	const [auth] = useAuth()
	const [content, setContent] = React.useState('')
	const editorRef = React.useRef<HTMLDivElement>(null)
	const sendingRef = React.useRef(false)
	const toast = useToast()
	const hatFor = useHatFor()
	const audienceTag = actionContextTag(parentAction)

	async function doSubmit() {
		if (!api || !auth?.idTag || sendingRef.current) return
		sendingRef.current = true
		editorRef.current?.blur()
		const action: NewAction = {
			type: 'CMNT',
			content,
			audienceTag,
			parentId: parentAction.id,
			hat: hatFor(audienceTag)
		}

		try {
			const actionRes = await api.actions.create(action)
			setContent('')
			onSubmit?.(actionRes)
		} catch {
			// Keep the text so the user can retry.
			toast.error(t('Failed to send'))
		} finally {
			sendingRef.current = false
		}
	}

	if (!auth?.name || !auth?.idTag) return false

	return (
		<HBox gap={1} className={className} style={style}>
			<ProfilePicture profile={{ profilePic: auth.profilePic }} small />
			<Panel padding={1} className="flex-fill">
				<HatComposeStrip audienceTag={audienceTag} />
				<RichTextInput
					ref={editorRef}
					value={content}
					onChange={setContent}
					onSubmit={doSubmit}
					autoFocus
					aria-label={t('Comment')}
					actions={
						<Button
							variant="link"
							color="primary"
							icon={<IcSend />}
							aria-label={t('Send')}
							onClick={doSubmit}
						/>
					}
				/>
			</Panel>
		</HBox>
	)
}

function SubComments({
	comments,
	parentId,
	srcTag,
	className,
	register
}: {
	comments: ActionView[]
	parentId: string
	srcTag: string
	className?: string
	// Read-tracker registrar — each comment node reports its createdAt (via
	// `data-read-ts`) so the thread watermark (comments_read_at) advances as
	// comments scroll into view.
	register?: (node: Element | null) => (() => void) | undefined
}) {
	return (
		<VBox gap={2} className={className}>
			{comments
				.filter((action) => action.type == 'CMNT' && action.parentId == parentId)
				.map((action) => (
					<VBox
						key={action.id}
						ref={register}
						data-read-ts={createdAtToSeconds(action.createdAt)}
					>
						<Comment action={action} srcTag={srcTag} />
					</VBox>
				))}
		</VBox>
	)
}

interface CommentsProps {
	parentAction: ActionView
	onCommentAdded?: () => void
	className?: string
	style?: React.CSSProperties
}
type CommentsTokenStatus = 'pending' | 'authenticated' | 'unauthenticated'

function CommentsTrustPrompt({
	audienceIdTag,
	onResolved
}: {
	audienceIdTag: string
	onResolved: () => void
}) {
	const { t } = useTranslation()
	const { setStoredTrust, setSessionTrust } = useProfileTrust()
	const [busy, setBusy] = React.useState(false)
	const [hidden, setHidden] = React.useState(false)

	if (hidden) return null

	async function handleAlways() {
		setBusy(true)
		try {
			await setStoredTrust(audienceIdTag, 'always')
			onResolved()
		} catch (err) {
			console.error('[CommentsTrustPrompt] failed to set always trust:', err)
		} finally {
			setBusy(false)
		}
	}

	function handleJustNow() {
		setSessionTrust(audienceIdTag, 'S')
		onResolved()
	}

	async function handleNever() {
		setBusy(true)
		try {
			await setStoredTrust(audienceIdTag, 'never')
			setHidden(true)
		} catch (err) {
			console.error('[CommentsTrustPrompt] failed to set never trust:', err)
		} finally {
			setBusy(false)
		}
	}

	return (
		<Alert
			color="info"
			compact
			className="mb-2"
			actions={
				<>
					<Button color="primary" size="sm" onClick={handleJustNow}>
						{t('Just now')}
					</Button>
					<Button color="secondary" size="sm" onClick={handleAlways} disabled={busy}>
						{t('Always trust')}
					</Button>
					<Button color="warning" size="sm" onClick={handleNever} disabled={busy}>
						{t('Never')}
					</Button>
				</>
			}
		>
			{t('Comments are on {{idTag}}. Authenticate to read them?', {
				idTag: audienceIdTag
			})}
		</Alert>
	)
}

function Comments({ parentAction, onCommentAdded, ...props }: CommentsProps) {
	// `contextAuthenticated` is a dep of the comment-load effect below: on the
	// same-node path `readApi` is `contextApi`, whose identity is stable per
	// idTag, so this flag is what changes when a context token lands.
	const { api: contextApi, authenticated: contextAuthenticated } = useContextAwareApi()
	const { getTokenFor, getClientFor } = useApiContext()
	const contextIdTag = useCurrentContextIdTag()

	const audienceIdTag = actionContextTag(parentAction)
	const isCrossNode = !!audienceIdTag && audienceIdTag !== contextIdTag
	const isGated = parentAction.visibility !== undefined && parentAction.visibility !== 'public'

	const [audienceApi, setAudienceApi] = React.useState<ApiClient | null>(null)
	const [tokenStatus, setTokenStatus] = React.useState<CommentsTokenStatus>('pending')
	const [tokenRefreshTick, setTokenRefreshTick] = React.useState(0)

	React.useEffect(
		function acquireAudienceApi() {
			if (!isCrossNode || !audienceIdTag) {
				setAudienceApi(null)
				setTokenStatus('authenticated')
				return
			}
			let cancelled = false
			setTokenStatus('pending')
			;(async function () {
				try {
					const tokenResult = await getTokenFor(audienceIdTag)
					if (cancelled) return
					if (tokenResult) {
						const client = getClientFor(audienceIdTag, {
							token: tokenResult.token
						})
						setAudienceApi(client)
						setTokenStatus('authenticated')
					} else {
						const client = getClientFor(audienceIdTag, { auth: 'preferred' })
						setAudienceApi(client)
						setTokenStatus('unauthenticated')
					}
				} catch {
					if (!cancelled) {
						setAudienceApi(null)
						setTokenStatus('unauthenticated')
					}
				}
			})()
			return () => {
				cancelled = true
			}
		},
		[isCrossNode, audienceIdTag, getTokenFor, getClientFor, tokenRefreshTick]
	)

	const readApi = isCrossNode ? audienceApi : contextApi
	const [comments, setComments] = React.useState<ActionView[]>([])

	const showTrustPrompt =
		isCrossNode && !!audienceIdTag && isGated && tokenStatus === 'unauthenticated'

	// Thread comment read-watermark (the action's `A:<type>` reader-state row), seeded
	// from the server value and advanced forward-only via PATCH /reader-state/A/<id>.
	const seedReadAt = createdAtToSeconds(parentAction.readerState?.readAt)
	const { advanceTo } = useReadMarker(`thread:${parentAction.id}`, seedReadAt)

	React.useEffect(() => {
		if (!readApi) return
		if (showTrustPrompt) return
		let cancelled = false
		;(async function getComments() {
			try {
				const actions = await readApi.actions.list({
					parentId: parentAction.id,
					type: 'CMNT'
				})
				if (cancelled) return
				setComments(actions || [])
				// "Opened but didn't scroll" floor: mark the thread read up to the
				// newest loaded comment so the dot clears on open.
				const newest = (actions || []).reduce(
					(max, c) => Math.max(max, createdAtToSeconds(c.createdAt)),
					0
				)
				if (newest > 0) advanceTo(newest)
			} catch (err) {
				console.warn('[Comments] failed to load comments:', err)
			}
		})()
		return function cleanup() {
			cancelled = true
		}
	}, [readApi, contextAuthenticated, parentAction.id, showTrustPrompt, advanceTo])

	function onSubmit(action: ActionView) {
		setComments([...comments, action])
		// The user has read their own comment — advance the watermark to it.
		advanceTo(createdAtToSeconds(action.createdAt))
		// Optimistically bump the total count; the authoritative WS STAT reconciles.
		onCommentAdded?.()
	}

	// Advance the thread watermark as comments scroll into view (Pillar B);
	// useReadMarker handles forward-only + throttle + flush-on-leave.
	const { register: registerComment } = useReadPositionTracker({
		enabled: !showTrustPrompt,
		onReach: advanceTo
	})

	return (
		<VBox {...props}>
			{showTrustPrompt && audienceIdTag && (
				<CommentsTrustPrompt
					audienceIdTag={audienceIdTag}
					onResolved={() => setTokenRefreshTick((n) => n + 1)}
				/>
			)}
			<SubComments
				comments={comments}
				parentId={parentAction.id}
				srcTag={audienceIdTag}
				register={registerComment}
			/>
			{!showTrustPrompt && <NewComment parentAction={parentAction} onSubmit={onSubmit} />}
		</VBox>
	)
}

/////////////////
// Post Action //
/////////////////
export type ActionStat = NonNullable<ActionView['stat']>

interface RepostControlProps {
	// The action to repost (the unwrapped original — never a REPOST itself).
	original: ActionView
	// Open the compose panel in repost mode for this original + target.
	onQuote: (original: ActionView, target: AudienceTarget) => void
}

// Repost affordance for a post's action row. Gated to public, non-own posts;
// opens the unified compose panel in repost mode (empty commentary = boost,
// with text = quote). Undo is handled via the repost's own delete menu.
function RepostControl({ original, onQuote }: RepostControlProps) {
	const { t } = useTranslation()
	const [auth] = useAuth()
	const contextIdTag = useCurrentContextIdTag()
	const { communities } = useCommunitiesList()

	const selfTag = contextIdTag || auth?.idTag
	const ownRepostIds = original.stat?.ownRepostIds
	const hasAnyOwnRepost = !!ownRepostIds && Object.keys(ownRepostIds).length > 0

	// Public-only gate + hide for own posts + require sign-in. The original is
	// always a non-REPOST (callers pass the unwrapped subject), so this single
	// visibility check is sufficient.
	if (!auth?.token || original.visibility !== 'public' || original.issuer.idTag === selfTag) {
		return null
	}

	// Default the compose target to the active context: the current community
	// when acting inside one, otherwise the user's own wall. The
	// AudienceSelector lets the user change it before posting.
	const inCommunity = !!contextIdTag && contextIdTag !== auth?.idTag
	const community = inCommunity ? communities.find((c) => c.idTag === contextIdTag) : undefined
	const defaultTarget: AudienceTarget = inCommunity
		? {
				idTag: contextIdTag as string,
				name: community?.name,
				profilePic: community?.profilePic,
				kind: 'community'
			}
		: {
				idTag: auth?.idTag ?? '',
				name: auth?.name,
				profilePic: auth?.profilePic,
				kind: 'me'
			}

	return (
		<Button
			variant={hasAnyOwnRepost ? 'soft' : 'ghost'}
			color={hasAnyOwnRepost ? 'primary' : undefined}
			size="sm"
			aria-label={t('Repost')}
			pressed={hasAnyOwnRepost}
			onClick={() => onQuote(original, defaultTarget)}
		>
			<IcRepost />
		</Button>
	)
}

interface PostProps {
	className?: string
	action: ActionView
	onPatchStat: (actionId: string, stat: Partial<ActionStat>) => void
	onDelete?: () => void
	hideAudience?: string
	srcTag?: string
	width: number
	onQuote?: (original: ActionView, target: AudienceTarget) => void
	/** Click on the post's room chip. */
	onRoomClick?: (channel: string) => void
	/** Star toggled (optimistic, and again with the old value on rollback). Absent → the
	 *  card keeps the star in its own state. */
	onPatchUserData?: (actionId: string, starred: boolean) => void
	/** The star PATCH succeeded (the right panel's Starred block refetches on it). */
	onStarSaved?: () => void
	/** Dense card: author row, 2-line text, thumbnail. */
	compact?: boolean
	/** Start with the comment thread open (the post detail view). */
	defaultCommentsOpen?: boolean
	/** Accept / reject a held ('confirmation') post: shown to the moderating viewer only. */
	onDecide?: (actionId: string, accept: boolean) => Promise<void>
	/** The idTag whose held posts `onDecide` moderates; others' held posts get no buttons. */
	moderatedIdTag?: string
}
function Post({
	className,
	action,
	onPatchStat,
	onDelete,
	hideAudience,
	srcTag,
	width,
	onQuote,
	onRoomClick,
	onPatchUserData,
	onStarSaved,
	compact,
	defaultCommentsOpen,
	onDecide,
	moderatedIdTag
}: PostProps) {
	const { t } = useTranslation()
	const toast = useToast()
	const [auth] = useAuth()
	const { api } = useApi()
	// Stars live on the reader's home node only; a community node answers 403.
	const { api: homeApi } = useApi(auth?.idTag ?? null)
	const [localStarred, setLocalStarred] = React.useState<boolean | undefined>()
	const [starBusy, setStarBusy] = React.useState(false)
	const [deciding, setDeciding] = React.useState(false)
	const contextIdTag = useCurrentContextIdTag()
	const urlContext = useCtx().base
	const location = useLocation()
	const navigate = useNavigate()
	// On the feed list only, opening a post keeps the list's filters, so Back restores them.
	// Elsewhere (detail, profile, another context) the comment button stays an inline toggle.
	const inFeedList = location.pathname === feedPath(urlContext)
	// While the post is pending, the file still lives on the issuer's
	// server — it hasn't been replicated to the audience or any other
	// tenant yet. Override every other idTag source for that case.
	const fileIdTag = action.status === 'pending' ? action.issuer.idTag : (srcTag ?? contextIdTag)
	const [tab, setTab] = React.useState<undefined | 'CMNT' | 'LIKE' | 'SHRE'>(
		defaultCommentsOpen ? 'CMNT' : undefined
	)
	// Home node (`auth.idTag`), by the issuer's tag — never from the embedded `ProfileInfo`.
	const issuerBadges = useProfileBadges(action.issuer.idTag)
	// Engagement info dialog (who reacted / reposted). `undefined` = closed.
	const [engagementTab, setEngagementTab] = React.useState<string | undefined>(undefined)
	// Thread read-watermark advanced locally by `Comments` (epoch seconds), layered over
	// the server's `readerState.readAt` so the unread dot clears without a refetch.
	// Shared atom, so it survives this Post remounting. Keyed like `engageAction` below
	// (a pure boost engages its original), which is derived after an early return.
	const threadKey = `thread:${
		action.type === 'REPOST' && !action.content && action.subjectAction
			? action.subjectAction.id
			: action.id
	}`
	const threadReadAt = useAtomValue(
		React.useMemo(() => selectAtom(readPositionAtom, (p) => p[threadKey] ?? 0), [threadKey])
	)
	// `POST:LDOC` carries an object in `content`: a live-document reference plus the
	// author's commentary. Anything else non-string is still unrenderable.
	// A fresh object every render would re-fire LiveDocCard's row fetch each time.
	const liveDoc = React.useMemo(
		() => (action.subType === 'LDOC' ? parseLiveDocContent(action.content) : undefined),
		[action.subType, action.content]
	)
	const bodyText = liveDoc
		? liveDoc.text
		: typeof action.content === 'string'
			? action.content
			: undefined
	// A malformed LDOC payload degrades to a post with no body, never to a hole in the feed.
	if (
		action.subType !== 'LDOC' &&
		typeof action.content != 'string' &&
		action.content !== undefined
	)
		return null

	// Repost routing. A REPOST wraps an original (`subjectAction`). A pure boost
	// (no commentary) is a transparent attribution wrapper: engagement targets
	// the original. A quote (has commentary) is first-class content: engagement
	// targets the repost itself.
	const isRepost = action.type === 'REPOST'
	const subjectAction = isRepost ? action.subjectAction : undefined
	const isQuote = isRepost && !!action.content
	const engageIsSubject = isRepost && !isQuote && !!subjectAction
	const engageAction: ActionView = engageIsSubject && subjectAction ? subjectAction : action
	// The action to repost when clicking repost here — always the unwrapped
	// original, so reposts never nest.
	const repostIsSubject = isRepost && !!subjectAction
	const repostOriginal: ActionView = repostIsSubject && subjectAction ? subjectAction : action

	const isProcessingMedia =
		action.subType === 'VIDEO' &&
		!!action.attachments?.some((att) => !hasPlayableVariant(att.localVariants))
	const isUnpublished = isUnpublishedStatus(action.status)
	const isInFlight = isUnpublished || isProcessingMedia
	let badgeLabel = t('Pending')
	if (action.status === 'scheduled') badgeLabel = t('Scheduled')
	else if (action.status === 'confirmation') badgeLabel = t('Awaiting approval')
	else if (isProcessingMedia) badgeLabel = t('Processing')

	// A pure boost opens its original
	const detailTo = {
		pathname: feedPath(urlContext, engageAction.id),
		search: inFeedList ? location.search : ''
	}

	function onTabClick(clicked: 'CMNT' | 'LIKE' | 'SHRE') {
		if (clicked === 'CMNT' && inFeedList) {
			navigate(detailTo)
			return
		}
		if (clicked == tab) {
			setTab(undefined)
		} else {
			setTab(clicked)
		}
	}

	// Patch the engagement target's stat (the repost itself, or its subject) by
	// engaged action id. The overlay applies the patch to every occurrence of
	// that id in the tree, so standalone and embedded copies stay in sync.
	function patchEngageStat(stat: Partial<ActionStat>) {
		onPatchStat(engageAction.id, stat)
	}

	// The star follows the engagement target too: starring a pure boost stars the original.
	// `userData` is absent on live WS arrivals — that reads as not starred.
	const starred = onPatchUserData
		? !!engageAction.userData?.starred
		: (localStarred ?? !!engageAction.userData?.starred)
	const canStar = !!auth?.idTag && !isUnpublished
	// The role check lives at the call sites (`onDecide` only for a moderator); the
	// server's `hide_pending` is the second line of defence.
	const canDecide = !!onDecide && canDecidePost(action, auth?.idTag, moderatedIdTag)

	function decide(accept: boolean) {
		if (!onDecide) return
		setDeciding(true)
		onDecide(action.id, accept)
			.catch((e) => toast.error(friendlyError(t, e)))
			.finally(() => setDeciding(false))
	}

	function setStarred(value: boolean) {
		if (onPatchUserData) onPatchUserData(engageAction.id, value)
		else setLocalStarred(value)
	}

	async function onStarClick() {
		if (!homeApi || starBusy) return
		const next = !starred
		setStarBusy(true)
		setStarred(next)
		try {
			await homeApi.actions.setStarred(engageAction.id, next)
			onStarSaved?.()
		} catch (e) {
			console.error('Failed to star post', e)
			setStarred(!next)
			toast.error(friendlyError(t, e))
		} finally {
			setStarBusy(false)
		}
	}

	async function onReactClick(reaction: string) {
		if (!api) return
		const stat = engageAction.stat
		const isRemove = reaction === stat?.ownReaction
		const prevReaction = stat?.ownReaction
		const ra: NewAction = {
			type: 'REACT',
			subType: isRemove ? 'DEL' : reaction,
			audienceTag: actionContextTag(engageAction),
			subject: engageAction.id
		}
		try {
			await api.actions.create(ra)
			let updatedReactions = stat?.reactions || ''
			if (isRemove) {
				updatedReactions = updateReactionCounts(updatedReactions, reaction, -1)
			} else {
				if (prevReaction) {
					updatedReactions = updateReactionCounts(updatedReactions, prevReaction, -1)
				}
				updatedReactions = updateReactionCounts(updatedReactions, reaction, 1)
			}
			patchEngageStat({
				...stat,
				reactions: updatedReactions || undefined,
				ownReaction: isRemove ? undefined : reaction
			})
		} catch (e) {
			console.error('Failed to send reaction', e)
			toast.error(friendlyError(t, e))
		}
	}

	// Optimistically bump the total comment count when the reader posts their own
	// comment, so the badge ticks up immediately; the authoritative WS STAT (`c`)
	// reconciles shortly after.
	function onCommentAdded() {
		patchEngageStat({ commentCount: (engageAction.stat?.commentCount ?? 0) + 1 })
	}

	// Unread comment dot: newest comment is newer than the reader's watermark.
	// Pure timestamp comparison, identical on authoritative and mirror nodes.
	// 1s tolerance: lastCommentAt (federated STAT `ct`, whole seconds) and the
	// locally advanced readAt can differ by rounding; don't let that pin
	// the dot lit. Needs a viewer whose reader state this node actually stores:
	// a guest has no row here, so there is no watermark to be newer than.
	const commentUnread =
		!!auth?.idTag &&
		createdAtToSeconds(engageAction.stat?.lastCommentAt) >
			Math.max(createdAtToSeconds(engageAction.readerState?.readAt), threadReadAt) + 1
	// Federated total comment count (STAT `c`); the unread state stays a boolean dot.
	const commentCount = engageAction.stat?.commentCount ?? 0
	const commentLabel =
		commentCount > 0
			? commentUnread
				? t('Comments ({{count}}, unread)', { count: commentCount })
				: t('Comments ({{count}})', { count: commentCount })
			: t('Comments')
	const repostCount = engageAction.stat?.reposts ?? 0
	const issuerTo = profilePath(urlContext, action.issuer.idTag)
	const ctxTag = actionContextTag(action)
	const roomChip = action.channel ? (
		<RoomChip channel={action.channel} contextTag={ctxTag} />
	) : undefined
	const issuerName = action.issuer.name || action.issuer.idTag
	// A post shown outside its community's own feed names the community in a strip above the header.
	const communityAudience =
		action.audience &&
		action.audience.type !== 'person' &&
		action.audience.idTag !== action.issuer.idTag &&
		action.audience.idTag !== hideAudience
			? action.audience
			: undefined
	const vis = getVisibilityMeta(t, action.visibility)
	const VisIcon = vis?.icon
	const reactionSummary = (() => {
		const reactions = engageAction.stat?.reactions
		if (!reactions) return undefined
		const parsed = parseReactionCounts(reactions)
		const total = totalReactions(reactions)
		const overflow = Math.max(0, total - parsed.reduce((s, r) => s + r.count, 0))
		return { parsed, overflow, label: t('View {{count}} reactions', { count: total }) }
	})()

	return (
		<>
			{isRepost && (
				<Text as="div" size="sm" emphasis="muted" className="px-2">
					<IconText icon={<IcRepost />}>
						{t('Reposted by {{name}}', {
							name: action.issuer.name || action.issuer.idTag
						})}
						{action.hat && (
							<>
								{' '}
								<HatVia hat={action.hat} srcTag={fileIdTag} />
							</>
						)}
					</IconText>
				</Text>
			)}
			<Card
				color={isInFlight ? 'primary' : undefined}
				variant={isInFlight ? 'outline' : undefined}
				className={className}
			>
				<VBox gap={2}>
					{!compact && communityAudience && (
						<Text as="div" size="sm" emphasis="muted">
							<ProfilePopover idTag={communityAudience.idTag}>
								<Link
									to={profilePath(urlContext, communityAudience.idTag)}
									aria-label={t('Posted in {{name}}', {
										name: communityAudience.name || communityAudience.idTag
									})}
								>
									<HBox align="center" gap={1}>
										<ProfilePicture
											profile={communityAudience}
											srcTag={fileIdTag}
											size="xs"
										/>
										{communityAudience.name || communityAudience.idTag}
									</HBox>
								</Link>
							</ProfilePopover>
						</Text>
					)}
					<HBox align="start" gap={2}>
						<ProfilePopover idTag={action.issuer.idTag}>
							<Link to={issuerTo} tabIndex={-1} aria-hidden="true">
								<ProfilePicture
									profile={action.issuer}
									srcTag={fileIdTag}
									size={compact ? 'sm' : 'md'}
									hat={action.hat}
								/>
							</Link>
						</ProfilePopover>
						<VBox className="flex-fill w-min-0">
							<Text as="div">
								<ProfilePopover idTag={action.issuer.idTag}>
									<Link to={issuerTo} className="font-semibold">
										{issuerName}
									</Link>
								</ProfilePopover>{' '}
								<CommunityBadgeRow
									badges={issuerBadges}
									max={3}
									size={18}
									srcTag={auth?.idTag}
								/>
								<Text size="sm" emphasis="muted" className="text-nowrap">
									{' · '}
									{/* Opens the post detail (FeedApp's `:actionId` route) */}
									<Link to={detailTo}>
										<TimeFormat time={action.createdAt} />
									</Link>
								</Text>
							</Text>
							{/* Flex: the icon chips would otherwise each sit on their own baseline */}
							{!compact && (
								<Meta className="d-flex flex-wrap align-items-center">
									<Text>@{action.issuer.idTag}</Text>
									{action.hat && <HatVia hat={action.hat} srcTag={fileIdTag} />}
									{action.via && (
										<Text>{t('via key “{{name}}”', { name: action.via })}</Text>
									)}
									{vis && VisIcon && (
										<IconText icon={<VisIcon style={{ color: vis.color }} />}>
											{vis.label}
										</IconText>
									)}
									{action.channel &&
										roomChip &&
										(onRoomClick ? (
											<Menu trigger={roomChip}>
												<RoomMenuItems
													channel={absChannel(action.channel, ctxTag)}
													onShowOnly={onRoomClick}
												/>
											</Menu>
										) : (
											roomChip
										))}
								</Meta>
							)}
						</VBox>
						{isInFlight && <Badge color="primary">{badgeLabel}</Badge>}
						{canStar && (
							<Button
								variant="ghost"
								size="sm"
								pressed={starred}
								disabled={starBusy}
								onClick={onStarClick}
								aria-label={starred ? t('Unstar') : t('Star')}
							>
								{starred ? <IcUnstar /> : <IcStar />}
							</Button>
						)}
						<PostMenu action={action} onDelete={onDelete} />
					</HBox>
					{canDecide && (
						<HBox gap={2} className="justify-content-end">
							<Button color="error" disabled={deciding} onClick={() => decide(false)}>
								{t('Reject')}
							</Button>
							<Button
								color="primary"
								disabled={deciding}
								onClick={() => decide(true)}
							>
								{t('Accept')}
							</Button>
						</HBox>
					)}
					<VBox gap={2}>
						{!!action.deliveryError && (
							<Text size="sm" emphasis="muted">
								{action.deliveryError === 'unsupported'
									? t("Not delivered: their server doesn't support this")
									: t('Not delivered')}
							</Text>
						)}
						{compact && (
							<HBox align="start" gap={2}>
								<VBox className="flex-fill w-min-0">
									{!!bodyText && <RichText text={bodyText} clamp={2} />}
								</VBox>
								<PostThumb
									action={action}
									idTag={fileIdTag}
									token={fileIdTag === auth?.idTag ? auth?.token : undefined}
									liveDoc={liveDoc}
								/>
							</HBox>
						)}
						{!compact && !!bodyText && <RichText text={bodyText} />}
						{!isRepost && !compact && liveDoc && (
							<LiveDocCard docRef={liveDoc} width={width} />
						)}
						{!isRepost &&
							!compact &&
							!!action.attachments?.length &&
							(action.subType === 'VIDEO' ? (
								<Video attachments={action.attachments} idTag={fileIdTag} />
							) : action.subType === 'DOC' ? (
								<Document
									attachments={action.attachments}
									idTag={fileIdTag}
									token={fileIdTag === auth?.idTag ? auth?.token : undefined}
								/>
							) : (
								<Images attachments={action.attachments} idTag={fileIdTag} />
							))}
						{isRepost && subjectAction && (
							<EmbeddedPostCard
								subjectAction={subjectAction}
								width={width}
								compact={!!compact}
							/>
						)}
					</VBox>
					<HBox align="center" gap={2}>
						<ReactionPicker
							ownReaction={engageAction.stat?.ownReaction}
							onReact={onReactClick}
						/>
						<RepostControl
							original={repostOriginal}
							onQuote={(original, target) => onQuote?.(original, target)}
						/>
						<Spacer />
						<Button
							variant={tab == 'CMNT' ? 'soft' : 'ghost'}
							color={tab == 'CMNT' ? 'primary' : undefined}
							size="sm"
							pressed={tab == 'CMNT'}
							onClick={() => onTabClick('CMNT')}
							aria-label={commentLabel}
						>
							<CommentBadge count={commentCount} unread={commentUnread} />
						</Button>
						{reactionSummary && (
							<Button
								variant="ghost"
								size="sm"
								onClick={() => setEngagementTab('all')}
								aria-label={reactionSummary.label}
							>
								{reactionSummary.parsed.map((r) => (
									<Tag key={r.key} icon={r.emoji} count={r.count} />
								))}
								{reactionSummary.overflow > 0 && (
									<Tag>+{reactionSummary.overflow}</Tag>
								)}
							</Button>
						)}
						{repostCount > 0 && (
							<Tag
								icon={<IcRepost />}
								count={repostCount}
								onClick={() => setEngagementTab('reposts')}
								aria-label={t('View {{count}} reposts', { count: repostCount })}
							/>
						)}
					</HBox>
					{tab == 'CMNT' && (
						<>
							<Divider />
							<Comments parentAction={engageAction} onCommentAdded={onCommentAdded} />
						</>
					)}
					{engagementTab !== undefined && (
						<EngagementDialog
							subjectActionId={engageAction.id}
							audienceTag={actionContextTag(engageAction)}
							initialTab={engagementTab}
							open={engagementTab !== undefined}
							onClose={() => setEngagementTab(undefined)}
						/>
					)}
				</VBox>
			</Card>
		</>
	)
}

interface ActionCompProps {
	className?: string
	action: ActionEvt
	onPatchStat: (actionId: string, stat: Partial<ActionStat>) => void
	onDelete?: (actionId: string) => void
	hideAudience?: string
	srcTag?: string
	width: number
	onQuote?: (original: ActionView, target: AudienceTarget) => void
	onRoomClick?: (channel: string) => void
	onPatchUserData?: (actionId: string, starred: boolean) => void
	onStarSaved?: () => void
	compact?: boolean
	defaultCommentsOpen?: boolean
	onDecide?: (actionId: string, accept: boolean) => Promise<void>
	moderatedIdTag?: string
}
export const ActionComp = React.memo(function ActionComp({
	className,
	action,
	onPatchStat,
	onDelete,
	hideAudience,
	srcTag,
	width,
	onQuote,
	onRoomClick,
	onPatchUserData,
	onStarSaved,
	compact,
	defaultCommentsOpen,
	onDecide,
	moderatedIdTag
}: ActionCompProps) {
	switch (action.type) {
		case 'POST':
		case 'REPOST':
			return (
				<Post
					className={className}
					action={action}
					onPatchStat={onPatchStat}
					onDelete={onDelete ? () => onDelete(action.id) : undefined}
					hideAudience={hideAudience}
					srcTag={srcTag}
					width={width}
					onQuote={onQuote}
					onRoomClick={onRoomClick}
					onPatchUserData={onPatchUserData}
					onStarSaved={onStarSaved}
					compact={compact}
					defaultCommentsOpen={defaultCommentsOpen}
					onDecide={onDecide}
					moderatedIdTag={moderatedIdTag}
				/>
			)
		case 'PTNR':
			return <PartnershipCard className={className} action={action} />
	}
})

////////////////////////
// Compose Trigger Bar //
////////////////////////
interface ComposeTriggerProps {
	className?: string
	onOpen: (media?: 'image' | 'camera' | 'video') => void
}

export function ComposeTrigger({ className, onOpen }: ComposeTriggerProps) {
	const { t } = useTranslation()
	const [auth] = useAuth()

	if (!auth?.idTag) return null

	return (
		<Panel className={className} data-tour="feed-compose">
			<HBox gap={2} align="center">
				<ProfilePicture profile={{ profilePic: auth.profilePic }} small />
				<Button variant="soft" className="flex-fill w-min-0" onClick={() => onOpen()}>
					<Text truncate>{t("What's on your mind?")}</Text>
				</Button>
				<Button variant="ghost" aria-label={t('Add image')} onClick={() => onOpen('image')}>
					<IcImage />
				</Button>
				<Button
					variant="ghost"
					className="sm-hide"
					aria-label={t('Take photo')}
					onClick={() => onOpen('camera')}
				>
					<IcCamera />
				</Button>
				<Button
					variant="ghost"
					className="sm-hide"
					aria-label={t('Add video')}
					onClick={() => onOpen('video')}
				>
					<IcVideo />
				</Button>
			</HBox>
		</Panel>
	)
}

/** A post's room chip menu. Mounted only while open, so the muted set is already loaded. */
function RoomMenuItems({
	channel,
	onShowOnly
}: {
	channel: string
	onShowOnly: (channel: string) => void
}) {
	const { t } = useTranslation()
	const toast = useToast()
	const navigate = useNavigate()
	const [auth] = useAuth()
	const contextIdTag = useCurrentContextIdTag()
	const { muted, mute, unmute } = useMutedRooms()
	const { tenant, name: room } = parseChannel(channel)
	const isMuted = muted.has(channel)
	// A bare channel is a room of the context being viewed
	const base = ctxBase(tenant ?? contextIdTag, auth?.idTag)

	return (
		<>
			<MenuItem
				label={t('Show only ~{{room}}', { room })}
				onClick={() => onShowOnly(channel)}
			/>
			<MenuItem label={t('Room home')} onClick={() => navigate(roomsPath(base, room))} />
			<MenuItem label={t('Files')} onClick={() => navigate(filesPath(base, { room }))} />
			<MenuItem
				label={isMuted ? t('Unmute ~{{room}}', { room }) : t('Mute ~{{room}}', { room })}
				onClick={() => {
					;(isMuted ? unmute : mute)(channel).catch((err) => {
						console.error('Failed to update room mute:', err)
						toast.error(friendlyError(t, err))
					})
				}}
			/>
		</>
	)
}

export function FeedApp() {
	const toast = useToast()
	const location = useLocation()
	const navigate = useNavigate()
	const { t } = useTranslation()
	const { api } = useApi()
	// Post permalink (`/app/:ctx/feed/:actionId`) — where search hits and shared links
	// land.
	const { actionId: focusedId } = useParams()
	const { api: ctxApi } = useContextAwareApi()
	const { base: urlContext } = useCtx()
	const [auth] = useAuth()
	const { homeApi } = useHomeApi()
	const contextIdTag = useCurrentContextIdTag()
	const feedViewMode = useAtomValue(feedViewModeAtom)
	const [showFilter, setShowFilter] = React.useState<boolean>(false)
	// The view and filters live in the query string, so Back from a document restores them.
	// `?room=name` is relative to the context feed; `?room=@tenant~name` is absolute (a chip's
	// "Show only" on another tenant's room, e.g. from the home feed). Switching context navigates
	// to a new path, which drops them all.
	const [searchParams] = useSearchParams()
	const room = searchParams.get('room') || undefined
	const tabParam = searchParams.get('tab')
	const viewMode = tabParam === 'unread' || tabParam === 'drafts' ? tabParam : 'feed'
	// Raw: the legacy `public`/`direct` values are migrated below
	const sourceParam = searchParams.get('source')
	const sourceFilter = SOURCE_FILTERS.find((v) => v === sourceParam) ?? 'all'
	const starredFilter = searchParams.get('starred') === '1'
	const typeParam = searchParams.get('type') as FeedType | null
	const typeFilter = typeParam && FEED_TYPES.includes(typeParam) ? typeParam : undefined
	const accessParam = searchParams.get('access') as FeedAccess | null
	const accessFilter = accessParam && FEED_ACCESS.includes(accessParam) ? accessParam : undefined
	const narrowToCommunity = searchParams.get('community') || undefined
	const searchQuery = searchParams.get('q') || undefined
	const tagFilter = searchParams.get('tag') || undefined
	// `setSearchParams` reads the render-time params, so two calls in one handler would clobber
	// each other; this accumulates through a ref and is stable for `[]`-deps callbacks.
	const paramsRef = React.useRef(searchParams)
	paramsRef.current = searchParams
	const setParams = React.useCallback(
		(
			patch: Record<string, string | undefined>,
			// Adding or removing `room` pushes, so Back returns to/from the room view; other filters replace
			replace = !('room' in patch && (patch.room || null) !== paramsRef.current.get('room'))
		) => {
			const p = new URLSearchParams(paramsRef.current)
			for (const [k, v] of Object.entries(patch)) {
				if (v) p.set(k, v)
				else p.delete(k)
			}
			paramsRef.current = p
			const qs = p.toString()
			navigate({ search: qs ? `?${qs}` : '' }, { replace })
		},
		[navigate]
	)
	// Old links: `?source=public|direct` became the Access filter
	React.useEffect(() => {
		if (sourceParam === 'public' || sourceParam === 'direct') {
			setParams({ source: undefined, access: sourceParam }, true)
		}
	}, [sourceParam, setParams])
	// DocBar search (`useBarSearch`); on phones it takes over the whole bar.
	const isMobile = useIsMobile()
	const isXl = useIsDesktop('xl')
	const {
		setText: setSearchText,
		open: searchOpen,
		setOpen: setSearchOpen,
		expanded: searchExpanded,
		clear: clearSearch,
		inputProps: searchInputProps
	} = useBarSearch(searchQuery, (v) => setParams({ q: v || undefined }))
	const { communities } = useCommunitiesList()
	const [composeOpen, setComposeOpen] = React.useState(false)
	const [editingDraft, setEditingDraft] = React.useState<ActionView | undefined>()
	const [quoteAction, setQuoteAction] = React.useState<ActionView | undefined>()
	const [quoteTarget, setQuoteTarget] = React.useState<AudienceTarget | undefined>()
	const [composeMedia, setComposeMedia] = React.useState<
		'image' | 'camera' | 'video' | undefined
	>()
	const [composeDoc, setComposeDoc] = React.useState<DocPostIntent | undefined>()
	const [pendingQuote, setPendingQuote] = useAtom(pendingQuoteAtom)
	const [pendingDocPost, setPendingDocPost] = useAtom(pendingDocPostAtom)
	const widthRef = React.useRef<HTMLDivElement>(null)
	const [width, setWidth] = React.useState(0)
	// The real scroll container (Fcd.Content's inner .c-fcd-content-scroll div),
	// captured via callback ref so the read-marker primitives watch it instead of
	// window (the Fcd tree is h-100, so window never scrolls).
	const [scrollEl, setScrollEl] = React.useState<HTMLDivElement | null>(null)

	// Determine audience for feed (undefined for own context, contextIdTag for community)
	const isOwnContext = !contextIdTag || contextIdTag === auth?.idTag
	const audience = isOwnContext ? undefined : contextIdTag
	const contextCommunity = audience ? communities.find((c) => c.idTag === audience) : undefined
	const channel =
		room && contextIdTag
			? absChannel(room, contextIdTag)
			: room?.startsWith('@')
				? room
				: undefined
	const { muted: mutedRooms, unmute: unmuteRoom } = useMutedRooms()
	const inRooms = useEnterableRooms(audience)
	// All feeds — home, community, profile — order and track reads by ingestion
	// time (received_at) so a late-federated post (old author time, recent
	// arrival) surfaces at the top and is correctly unread everywhere, not just
	// on the home feed. The backend wires `sort=received` end-to-end (list,
	// keyset cursor, created_after range, unread-count).

	// Home feed only: idTags of communities the reader opted out of home ("Show
	// in Home" off). Used to drop their live WS arrivals (paginated fetches are
	// already filtered server-side by `exclude_audiences`). Undefined elsewhere.
	const hiddenHomeAudiences = React.useMemo(
		() =>
			isOwnContext
				? new Set(communities.filter((c) => c.showInHome === false).map((c) => c.idTag))
				: undefined,
		[isOwnContext, communities]
	)

	// Feed read-position watermark for this context (Pillar A). The watermark is
	// seeded from the context profile's feedState.readAt by the global probe (which
	// already fetches every context's profile at the layout level), so FeedApp no
	// longer re-fetches it here — it just reads readPositionAtom via useReadMarker.
	// Each surface has ONE fully-independent watermark: home/personal feeds key off
	// the own idTag; community/profile contexts key off their contextIdTag. Reading
	// in home never advances a community marker and vice versa. `contextIdTag`
	// already resolves to the own idTag for home, but fall back explicitly.
	const ownIdTag = auth?.idTag ?? ''
	// Read-state affordances (the "Caught up" pill, the read divider, scroll-driven
	// mark-as-read) only mean something when the node can store this viewer's watermark. A
	// guest has no profile row here, so show none of it rather than a watermark of 0.
	const readStateTracked = !!ownIdTag
	const feedScopeKey = `feed:${contextIdTag || ownIdTag || ''}`
	const { readPosition, advanceTo, markReadNow } = useReadMarker(feedScopeKey)
	const navigationType = useNavigationType()
	// Back (POP) into the same feed query within the TTL picks up the list where it was left.
	const snapshotKey = [
		ownIdTag,
		feedScopeKey,
		sourceFilter,
		narrowToCommunity,
		tagFilter,
		searchQuery,
		channel,
		starredFilter,
		typeFilter,
		accessFilter
	].join('|')
	const [restored] = React.useState(() =>
		navigationType === 'POP' && viewMode === 'feed'
			? pickSnapshot(getFeedSnapshot(), snapshotKey, Date.now())
			: undefined
	)
	const unreadCounts = useAtomValue(unreadCountAtom)
	const setUnreadCounts = useSetAtom(unreadCountAtom)
	const ctxKey = contextIdTag ?? ''
	const ctxUnread = unreadCounts[ctxKey] ?? 0
	// A restored feed skips the unread auto-switch, but only in the context it was restored in
	const restoredCtxRef = React.useRef(restored ? ctxKey : null)
	// The probe marks an entity ready once its profile has been fetched and the
	// watermark seeded; bootstrap waits on this so it can distinguish "server
	// confirmed no watermark" from "still loading".
	const seedReady = useAtomValue(feedSeedLoadedAtom)[ctxKey] ?? false

	// First-run bootstrap: nothing ever seeds the very first watermark, so a fresh
	// context would have no feedState.readAt → since = 0 → no unread is ever counted
	// and the Unread tab can never be scrolled to advance it (chicken-and-egg).
	// Once the probe confirms no watermark (seedReady && readPosition === 0), seed
	// it to a week ago so recent posts surface as unread and a real marker gets
	// persisted.
	const bootstrapRef = React.useRef<string | null>(null)
	React.useEffect(() => {
		const ctx = contextIdTag ?? ''
		if (!ctx) return
		if (!seedReady) return // probe result still loading
		if (bootstrapRef.current === ctx) return // already handled this context
		bootstrapRef.current = ctx
		if (readPosition > 0) return // already has a watermark
		advanceTo(nowSeconds() - INITIAL_UNREAD_WINDOW_SEC)
	}, [contextIdTag, seedReady, readPosition, advanceTo])

	// One-shot auto-select of the Unread tab per context. It waits until the
	// watermark and a probe result are both in hand (both load asynchronously),
	// then switches feed→unread exactly once; never yanks the user afterwards.
	const viewModeSetRef = React.useRef<string | null>(null)
	// Set once the user manually changes the view (tab/source); suppresses the
	// one-shot auto-switch so a manual click during the async load isn't yanked.
	const userTouchedViewRef = React.useRef(false)
	React.useEffect(() => {
		viewModeSetRef.current = null
		userTouchedViewRef.current = false
	}, [contextIdTag])
	React.useEffect(() => {
		if (userTouchedViewRef.current || restoredCtxRef.current === ctxKey) return
		if (viewModeSetRef.current === ctxKey) return
		// the Unread list has no room filter, so a room view stays on the feed.
		if (channel) return
		if (readPosition > 0 && ctxUnread > 0) {
			viewModeSetRef.current = ctxKey
			if (!paramsRef.current.get('tab')) setParams({ tab: 'unread' })
		}
	}, [ctxKey, readPosition, ctxUnread, channel, setParams])

	// Snapshot the watermark when the Unread tab opens. The list is fetched from
	// this fixed boundary, while reading advances the live `readPosition` (which
	// drives the dot) — so the list doesn't refetch and reshuffle under the user
	// as they read. Re-snapshots on re-entry (showing only newly-unread) and on
	// context switch.
	const [unreadSince, setUnreadSince] = React.useState(0)
	React.useEffect(() => {
		setUnreadSince(0)
	}, [contextIdTag])
	React.useEffect(() => {
		if (viewMode !== 'unread') {
			if (unreadSince !== 0) setUnreadSince(0)
			return
		}
		if (unreadSince === 0 && readPosition > 0) {
			// Freeze the boundary at entry so reads done WHILE scrolling this tab
			// don't reshuffle the pinned list (the list is fetched from `since`).
			setUnreadSince(readPosition)
		}
	}, [viewMode, readPosition, unreadSince])

	// Map the source filter into backend query parameters.
	const sourceQuery = React.useMemo(
		() => sourceToQuery(sourceFilter, auth?.idTag, narrowToCommunity),
		[sourceFilter, auth?.idTag, narrowToCommunity]
	)

	// Merge: `audience` from context wins for community context, but a
	// per-community narrow from sourceQuery (only set when source=communities
	// in personal context) is still applied.
	const effectiveAudience = audience ?? sourceQuery.audience

	// Access ∩ source (`null` = empty intersection: skip the fetch, show the empty state)
	const accessQuery = React.useMemo(
		() => accessToQuery(sourceQuery, accessFilter, effectiveAudience),
		[sourceQuery, accessFilter, effectiveAudience]
	)
	const typeQuery = React.useMemo(() => feedTypeQuery(typeFilter), [typeFilter])

	// Use infinite scroll hook for feed
	const {
		posts: sourceFeed,
		isLoading,
		isLoadingMore,
		error,
		isOffline,
		hasMore,
		cursor: feedCursor,
		loadMore,
		reset,
		sentinelRef,
		newPostsCount,
		showNewPosts,
		addPost
	} = useFeedPosts({
		audience: effectiveAudience,
		audienceType: accessQuery?.audienceType,
		tag: tagFilter,
		search: searchQuery,
		visibility: accessQuery?.visibility,
		issuer: sourceQuery.issuer,
		subscribed: sourceQuery.subscribed,
		starred: starredFilter || undefined,
		subType: typeQuery.subType,
		types: typeQuery.types,
		sort: 'received',
		hiddenAudiences: hiddenHomeAudiences,
		channel,
		access: accessFilter,
		enabled: !!api?.idTag && !!accessQuery,
		initial: restored && {
			items: restored.posts,
			cursor: restored.cursor,
			hasMore: restored.hasMore
		}
	})
	// A disabled fetch keeps its stale items, so an empty intersection drops them here
	const feed = React.useMemo(
		() => (accessQuery ? filterByAccess(sourceFeed ?? [], accessFilter) : []),
		[sourceFeed, accessFilter, accessQuery]
	)
	// Direct is filtered client-side: a page without direct rows renders empty and the
	// scroll sentinel never fires, so keep paging until something shows or the feed ends.
	// Capped at 5 auto pages; a server-side direct filter would remove the cap
	const directPagesRef = React.useRef(0)
	React.useEffect(() => {
		directPagesRef.current = 0
	}, [accessFilter, accessQuery])
	React.useEffect(() => {
		if (
			accessFilter === 'direct' &&
			accessQuery &&
			directPagesRef.current < 5 &&
			feed.length === 0 &&
			sourceFeed.length > 0 &&
			hasMore &&
			!isLoading &&
			!isLoadingMore &&
			!error
		) {
			directPagesRef.current++
			loadMore()
		}
	}, [
		accessFilter,
		accessQuery,
		feed.length,
		sourceFeed.length,
		hasMore,
		isLoading,
		isLoadingMore,
		error,
		loadMore
	])

	// Unread (chronological, oldest-first) feed for the Unread tab.
	const {
		posts: unreadPosts,
		isLoading: isUnreadLoading,
		isLoadingMore: isUnreadLoadingMore,
		error: unreadError,
		hasMore: unreadHasMore,
		loadMore: loadMoreUnread,
		reset: resetUnread,
		sentinelRef: unreadSentinelRef
	} = useUnreadPosts({
		since: unreadSince,
		audience: effectiveAudience,
		audienceType: sourceQuery.audienceType,
		tag: tagFilter,
		search: searchQuery,
		visibility: sourceQuery.visibility,
		issuer: sourceQuery.issuer,
		sort: 'received',
		hiddenAudiences: hiddenHomeAudiences,
		enabled: !!api?.idTag && viewMode === 'unread' && unreadSince > 0
	})

	// Scroll-engagement gates: the watermark only advances after the user has
	// actively scrolled down once (never from passively landing on the view).
	const { engagedRef: unreadEngagedRef, reset: resetUnreadEngaged } = useScrollEngaged(
		viewMode === 'unread',
		scrollEl
	)
	// Re-arm the gate on context switch (the view may stay mounted across it).
	React.useEffect(() => {
		resetUnreadEngaged()
	}, [contextIdTag, resetUnreadEngaged])

	// A post is read iff its received-time is at/below this context's single
	// watermark. Each surface (home + each community) has one fully-independent
	// marker — `readPosition` IS the home watermark on home, the community marker in
	// a community context — so no cross-scope reconciliation is needed.
	const isRead = React.useCallback(
		(post: ActionView) => {
			// The reader's own posts are always "read" — never surface your own
			// content as unread (dot / divider / "Caught up").
			if (ownIdTag && post.issuer?.idTag === ownIdTag) return true
			return feedReadTs(post) <= readPosition
		},
		[ownIdTag, readPosition]
	)

	// Unread list (oldest→newest): advance the watermark as posts scroll off the
	// TOP of the viewport, gated by the engagement flag so merely landing on a
	// view never advances it.
	const { register: registerReadTracker } = useReadPositionTracker({
		enabled: viewMode === 'unread',
		onReach: advanceTo,
		mode: 'above',
		engagedRef: unreadEngagedRef,
		root: scrollEl
	})
	// Feed list (newest→oldest): advance the watermark one post at a time as the
	// user scrolls UP and each new post scrolls fully out the BOTTOM edge. Scrolling
	// down to the divider pushes posts off the top (not counted), so the marker
	// never jumps to newest on a small nudge. No engagement gate needed — only an
	// upward scroll can move a previously-seen post out the bottom.
	const { register: registerFeedTracker } = useReadPositionTracker({
		enabled: viewMode === 'feed' && readStateTracked,
		onReach: advanceTo,
		mode: 'below',
		root: scrollEl
	})

	// Local state for post updates (reactions, comments, etc.)
	const [feedUpdates, setFeedUpdates] = React.useState<Record<string, Partial<ActionEvt>>>({})

	// Stat overlay keyed by ENGAGED action id (= WS STAT parentId / optimistic
	// target). Applied to every occurrence of that id in the tree — top-level
	// post OR a repost's subjectAction — so one update refreshes all copies.
	// WS STAT writes only count fields; optimistic writers add per-user fields.
	const [statOverlay, setStatOverlay] = React.useState<Record<string, Partial<ActionStat>>>({})

	const patchStat = React.useCallback((actionId: string, stat: Partial<ActionStat>) => {
		setStatOverlay((prev) => ({
			...prev,
			[actionId]: { ...(prev[actionId] ?? {}), ...stat }
		}))
	}, [])

	// Star overlay keyed by engaged action id, applied like `statOverlay` to every copy:
	// the lists, the unread list, the focused post and the snapshot. A rollback is just
	// another call with the old value.
	const [starOverlay, setStarOverlay] = React.useState<Record<string, boolean>>({})
	const patchUserData = React.useCallback((actionId: string, starred: boolean) => {
		setStarOverlay((prev) => ({ ...prev, [actionId]: starred }))
	}, [])
	// Bumped per successful star PATCH: the right panel's Starred block refetches on it
	const [starSaved, bumpStarSaved] = React.useReducer((n: number) => n + 1, 0)

	// Ref mirror of the feed so the WS callback can read current ids without
	// being trapped by a stale closure.
	const feedRef = React.useRef<ActionView[]>(feed)
	feedRef.current = feed

	// Track deleted post IDs for optimistic removal (cleared on feed reset)
	const [deletedIds, setDeletedIds] = React.useState<Set<string>>(new Set())

	// Clear deleted IDs when feed filters change (feed resets).
	// `narrowToCommunity` is covered by `effectiveAudience` (which derives
	// from sourceQuery, which keys on narrowToCommunity), so listing both
	// would double-count.
	// The star overlay goes too: fresh server `userData` wins after a reset. (An unstarred
	// card stays in the Starred view until then, which keeps the re-star click available.)
	React.useEffect(() => {
		setDeletedIds(new Set())
		setStarOverlay({})
	}, [
		effectiveAudience,
		tagFilter,
		searchQuery,
		sourceFilter,
		channel,
		starredFilter,
		typeFilter,
		accessFilter
	])

	React.useEffect(
		function onLocationEffect() {
			setShowFilter(false)
		},
		// Pathname only: filters and search rewrite the query string, and must not close
		// the mobile filter drawer they are typed in.
		[location.pathname]
	)

	// Handle STAT and POST updates from WebSocket
	useWsBus({ types: ['action'] }, function handleAction(msg) {
		const action = msg.data as ActionView

		if (action.type === 'STAT') {
			const tStatContent = T.struct({
				r: T.optional(T.string),
				c: T.optional(T.number),
				ct: T.optional(T.number),
				rp: T.optional(T.number)
			})
			const contentRes = T.decode(tStatContent, action.content, { unknownFields: 'drop' })
			if (!T.isOk(contentRes)) return
			const content = contentRes.ok
			// Write only federated fields to the engaged-id overlay, keyed directly
			// by parentId (no feed lookup — the engaged action may only exist
			// nested as a repost's subjectAction, never as a top-level entry).
			// `c` is the comment count; `ct` is the last-comment timestamp (overlaid
			// as lastCommentAt so the dot updates live). Never touch
			// ownReaction/ownRepostIds, so optimistic per-user fields
			// under the same key survive an incoming STAT.
			setStatOverlay((prev) => {
				const parentId = action.parentId!
				return {
					...prev,
					[parentId]: {
						...(prev[parentId] ?? {}),
						reactions: content.r,
						commentCount: content.c,
						lastCommentAt:
							content.ct === undefined ? undefined : secondsToIso(content.ct),
						reposts: content.rp
					}
				}
			})
			return
		}

		if (action.type === 'POST') {
			// Rejected / deleted: hide in every view, whatever overlay (e.g. Accept) it has
			if (isGoneStatus(action.status)) {
				setDeletedIds((prev) => new Set(prev).add(action.id))
				return
			}
			const inFeed = feedRef.current.some((p) => p.id === action.id)
			if (!inFeed) return
			setFeedUpdates((prev) => ({
				...prev,
				[action.id]: {
					...(prev[action.id] ?? {}),
					attachments: action.attachments,
					subType: action.subType
					// intentionally NOT merging status — the issuer flips
					// to 'A' before federation completes; flipping locally
					// would prematurely route URLs to the audience tenant
					// that hasn't replicated the file yet. Stays 'P' until
					// the feed refetches from the audience.
				}
			}))
		}

		// The audience approving our post means it now holds it (files included), so
		// it is no longer pending. A just-posted entry still carries its local '@N' id,
		// which only a read resolves to the signed id the APRV names.
		if (action.type === 'APRV' && action.subject) {
			const subject = action.subject
			const activate = (actionId: string) =>
				setFeedUpdates((prev) => ({
					...prev,
					[actionId]: { ...(prev[actionId] ?? {}), status: 'active' }
				}))
			for (const p of feedRef.current) {
				if (p.status !== 'pending' || p.audience?.idTag !== action.issuer.idTag) continue
				if (p.id === subject) activate(p.id)
				else if (p.id.startsWith('@')) {
					api?.actions
						.get(p.id)
						.then((a) => {
							if (a.id === subject) activate(p.id)
						})
						.catch(() => {
							/* stays pending until the next refetch */
						})
				}
			}
		}
	})

	React.useLayoutEffect(
		function () {
			if (!widthRef.current) return

			function measureWidth() {
				if (!widthRef.current) return
				// Find the first post card inside to measure its padding
				const panel = widthRef.current.querySelector('.c-card')
				if (panel) {
					const styles = getComputedStyle(panel)
					const w =
						panel.clientWidth -
						parseInt(styles.paddingLeft || '0', 10) -
						parseInt(styles.paddingRight || '0', 10)
					setWidth((prev) => (w > 0 ? w : prev))
				} else {
					// Fallback: use container width
					const w = widthRef.current.clientWidth
					setWidth((prev) => (w > 0 ? w : prev))
				}
			}

			// Use ResizeObserver for reliable width tracking
			const resizeObserver = new ResizeObserver(measureWidth)
			resizeObserver.observe(widthRef.current)

			// Initial measurement
			measureWidth()

			return function () {
				resizeObserver.disconnect()
			}
		},
		[composeOpen, viewMode, focusedId]
	)

	// Merge feed posts with local updates, filtering out deleted posts.
	// The engaged-id stat overlay is layered onto every occurrence of an id in
	// the tree (top-level post AND a repost's subjectAction), merging federated
	// fields while preserving per-user fields (ownReaction/ownRepostIds)
	// that a pure STAT update doesn't carry. The POST
	// branch of `feedUpdates` carries attachment/subType overlays, the APRV branch a status.
	const mergedFeed = React.useMemo(() => {
		// Layer the engaged-id stat overlay onto one action.
		function applyStatOverlay(a: ActionView): ActionView {
			const o = statOverlay[a.id]
			if (!o) return a
			return { ...a, stat: { ...a.stat, ...o } }
		}

		return collapsePartnerships(feed)
			.filter((post) => !deletedIds.has(post.id))
			.map((post) => {
				// POST overlay (attachments/subType), top-level only.
				const update = feedUpdates[post.id]
				const base = update ? ({ ...post, ...update } as ActionView) : post
				// Stat overlay applied to the top-level action AND its subjectAction.
				const withSelf = applyStatOverlay(base)
				if (withSelf.subjectAction) {
					const subj = applyStatOverlay(withSelf.subjectAction)
					if (subj !== withSelf.subjectAction) {
						return { ...withSelf, subjectAction: subj } as ActionEvt
					}
				}
				return withSelf as ActionEvt
			})
			.map((post) => applyStarOverlay(post, starOverlay))
	}, [feed, feedUpdates, statOverlay, starOverlay, deletedIds])

	// Snapshot the feed list on unmount (layout cleanup: `scrollEl` is still attached, so its
	// scrollTop is real). Unread/Drafts are not kept — their watermark logic wants a fresh list.
	const takeSnapshot = () =>
		// An empty list with more to load: the first page has not landed yet
		viewMode === 'feed' && scrollEl && (sourceFeed.length || !hasMore)
			? {
					key: snapshotKey,
					posts: sourceFeed
						.filter((p) => !deletedIds.has(p.id))
						.map((p) => {
							const u = feedUpdates[p.id]
							const o = statOverlay[p.id]
							const merged =
								!u && !o
									? p
									: ({ ...p, ...u, stat: { ...p.stat, ...o } } as ActionView)
							return applyStarOverlay(merged, starOverlay)
						}),
					cursor: feedCursor,
					hasMore,
					scrollTop: scrollEl.scrollTop,
					at: Date.now()
				}
			: undefined
	const takeSnapshotRef = React.useRef(takeSnapshot)
	takeSnapshotRef.current = takeSnapshot
	// A logout while mounted bumps the epoch, so this feed must not store the old user's posts
	const epochRef = React.useRef(feedSnapshotEpoch())
	React.useLayoutEffect(
		() => () => {
			if (epochRef.current === feedSnapshotEpoch()) setFeedSnapshot(takeSnapshotRef.current())
		},
		[]
	)
	const scrollRestoredRef = React.useRef(!restored)
	React.useLayoutEffect(() => {
		if (scrollRestoredRef.current || !scrollEl || !restored || !mergedFeed.length) return
		scrollRestoredRef.current = true
		scrollEl.scrollTop = restored.scrollTop
	}, [scrollEl, restored, mergedFeed.length])

	// The feed is keyset-cursor paged, so there is no way to seek to an arbitrary post
	// — paging until it appears could walk the whole feed. Fetch the permalinked post
	// directly and show it in place of the list instead, leaving the normal paging, the read
	// watermark and the live-arrival path untouched.
	const [focusedPost, setFocusedPost] = React.useState<ActionView | undefined>()
	const [focusedMissing, setFocusedMissing] = React.useState(false)

	React.useEffect(() => {
		setFocusedPost(undefined)
		setFocusedMissing(false)
		if (!focusedId || !ctxApi) return
		let cancelled = false
		;(async () => {
			try {
				let action = await ctxApi.actions.get(focusedId)
				if (homeApi) [action] = await mergeHomeUserData(homeApi, [action])
				if (cancelled) return
				// `ActionComp` renders POST/REPOST only; anything else would pin an
				// empty card, so treat it as unavailable.
				if (action.type !== 'POST' && action.type !== 'REPOST') {
					setFocusedMissing(true)
					return
				}
				setFocusedPost(action)
			} catch (err) {
				if (cancelled) return
				// Deleted, or not visible to this viewer.
				console.warn('[Feed] Failed to load the linked post:', err)
				setFocusedMissing(true)
			}
		})()
		return function () {
			cancelled = true
		}
	}, [focusedId, ctxApi, homeApi])

	// A permalink is a deliberate destination: suppress the one-shot Unread auto-switch
	// so it cannot yank the reader off the linked post.
	React.useEffect(() => {
		if (!focusedId) return
		userTouchedViewRef.current = true
		setParams({ tab: undefined })
	}, [focusedId, setParams])

	// The `feed/:actionId?` route keeps FeedApp mounted across open/close, so the unmount
	// snapshot never sees it: the list's scrollTop is recorded per `location.search` while the
	// list shows, and put back when the detail closes. `listKeyRef` is set during render, so the
	// clamping scroll fired when the list unmounts is already ignored.
	const listScrollRef = React.useRef<Record<string, number>>({})
	const listKeyRef = React.useRef<string | undefined>(undefined)
	listKeyRef.current = focusedId ? undefined : location.search
	React.useEffect(() => {
		if (!scrollEl) return
		const onScroll = () => {
			const key = listKeyRef.current
			if (key !== undefined) listScrollRef.current[key] = scrollEl.scrollTop
		}
		scrollEl.addEventListener('scroll', onScroll, { passive: true })
		return () => scrollEl.removeEventListener('scroll', onScroll)
	}, [scrollEl])
	React.useLayoutEffect(() => {
		if (!scrollEl) return
		if (focusedId) {
			scrollEl.scrollTop = 0
			return
		}
		const top = listKeyRef.current !== undefined && listScrollRef.current[listKeyRef.current]
		if (typeof top === 'number') scrollEl.scrollTop = top
	}, [focusedId, scrollEl])

	// Back from the detail: step back to the list's history entry (react-router's `idx` in
	// `history.state`), restoring its query. Works after Forward too. A cold permalink, or one
	// with no list entry below it, replaces itself with the plain feed instead.
	const listIdxRef = React.useRef<number | undefined>(undefined)
	if (!focusedId) listIdxRef.current = window.history.state?.idx
	const closeDetail = () => {
		const idx = window.history.state?.idx
		if (listIdxRef.current != null && typeof idx === 'number' && idx > listIdxRef.current) {
			navigate(listIdxRef.current - idx)
		} else navigate(feedPath(urlContext), { replace: true })
	}

	// Divider position: the top of the contiguous fully-read TAIL. The reader's own
	// posts are force-read (issuer === ownIdTag short-circuit) and can sit read
	// interleaved among unread posts, so a naive "first read post from the top"
	// boundary mis-positions. Walk newest→oldest and find where the all-read suffix
	// begins: everything below the divider is guaranteed read; everything above
	// contains all the unread (plus possibly a few force-read own posts interleaved).
	const dividerIndex = React.useMemo(() => {
		if (!readStateTracked) return -1
		let divider = mergedFeed.length
		for (let i = mergedFeed.length - 1; i >= 0; i--) {
			if (isRead(mergedFeed[i])) divider = i
			else break
		}
		// 0 = everything read (nothing unread above) or length = no read tail:
		// neither is a real mid-list boundary.
		return divider === 0 || divider === mergedFeed.length ? -1 : divider
	}, [mergedFeed, isRead, readStateTracked])

	// True when any currently-loaded feed post is still unread by this context's
	// watermark — keeps the "Caught up" pill in sync with the divider.
	const hasUnreadLoaded = React.useMemo(
		() => readStateTracked && mergedFeed.some((p) => !isRead(p)),
		[mergedFeed, isRead, readStateTracked]
	)

	// Newest post timestamp currently loaded in the active feed view.
	const newestLoadedTs = React.useMemo(() => {
		const list = viewMode === 'unread' ? unreadPosts : mergedFeed
		let newest = 0
		for (const p of list) {
			const ts = feedReadTs(p)
			if (ts > newest) newest = ts
		}
		return newest
	}, [viewMode, unreadPosts, mergedFeed])

	// Explicit "mark everything loaded as read" — wired to the bottom-of-Unread
	// button and the top-of-Feed "Caught up" pill. Advances only THIS context's
	// watermark (home advances home; a community advances that community — fully
	// independent) and optimistically clears its unread dot (the global probe's
	// `since` lags until the marker persists).
	const markAllRead = React.useCallback(() => {
		if (newestLoadedTs <= 0) return
		// Explicit user action: persist the watermark immediately (forced write,
		// not subject to the throttle or the forward-only write-skip) and clear
		// the dot. The Unread boundary is NOT re-snapshotted: the read posts stay
		// visible until the user leaves the tab (re-entry re-snapshots).
		markReadNow(newestLoadedTs)
		setUnreadCounts((prev) => (prev[ctxKey] ? { ...prev, [ctxKey]: 0 } : prev))
	}, [newestLoadedTs, markReadNow, setUnreadCounts, ctxKey])

	// Auto "caught up": dwelling 3s at the bottom of the Unread list marks everything
	// loaded as read — same effect as the bottom button, consistent with messages.
	useBottomDwell({
		scrollEl,
		enabled: viewMode === 'unread',
		delayMs: 3000,
		recheckKey: newestLoadedTs,
		onDwell: markAllRead
	})

	// Optimistic dot clear: as scroll-driven reading advances the watermark to (or
	// past) the newest loaded post, drop the context's unread count to 0 so the
	// nav/sidebar dot disappears immediately instead of waiting for the next probe.
	React.useEffect(() => {
		if (newestLoadedTs > 0 && readPosition >= newestLoadedTs) {
			setUnreadCounts((prev) => (prev[ctxKey] ? { ...prev, [ctxKey]: 0 } : prev))
		}
	}, [readPosition, newestLoadedTs, ctxKey, setUnreadCounts])

	const onSubmit = React.useCallback(
		function onSubmit(action: ActionEvt) {
			addPost(action)
			// A boost no longer patches the original's stat inline, so overlay the
			// subject's reposts count + ownRepostIds here. `subjectAction` (the
			// pre-repost original) carries the prior stat; `patchStat` propagates
			// the overlay to both the top-level original and any embedding.
			if (action.type === 'REPOST' && action.subject) {
				const prevReposts = action.subjectAction?.stat?.reposts ?? 0
				patchStat(action.subject, {
					reposts: prevReposts + 1,
					ownRepostIds: {
						...action.subjectAction?.stat?.ownRepostIds,
						[action.audience?.idTag ?? auth?.idTag ?? '']: action.id
					}
				})
			}
		},
		[addPost, patchStat, auth?.idTag]
	)

	const onDelete = React.useCallback(function onDelete(actionId: string) {
		setDeletedIds((prev) => new Set(prev).add(actionId))
	}, [])

	// Held post decided on its card; the inbox gets no frame for it, so this context's
	// store (bell at home, the community's inbox elsewhere) refreshes its row's buttons.
	// Same outcome as feed-query's applyDecision (accept → active, reject → gone), on the overlay
	const onDecided = React.useCallback(
		function onDecided(actionId: string, accept: boolean) {
			if (accept) {
				setFeedUpdates((prev) => ({
					...prev,
					[actionId]: { ...(prev[actionId] ?? {}), status: 'active' }
				}))
				setFocusedPost((p) => (p?.id === actionId ? { ...p, status: 'active' } : p))
			} else {
				setDeletedIds((prev) => new Set(prev).add(actionId))
				if (focusedId === actionId) {
					setFocusedPost(undefined)
					setFocusedMissing(true)
				}
			}
		},
		[focusedId]
	)
	const decideHeld = useDecideHeld(ctxApi, isOwnContext ? undefined : contextIdTag, onDecided)
	const canModerateHere = useCanModerate(contextIdTag)
	const onDecide = canModerateHere ? decideHeld : undefined

	function handleComposeOpen(media?: 'image' | 'camera' | 'video') {
		setComposeMedia(media)
		setEditingDraft(undefined)
		setQuoteAction(undefined)
		setQuoteTarget(undefined)
		setComposeDoc(undefined)
		setComposeOpen(true)
	}

	const handleQuote = React.useCallback(
		function handleQuote(original: ActionView, target: AudienceTarget) {
			setComposeMedia(undefined)
			setEditingDraft(undefined)
			setQuoteAction(original)
			setQuoteTarget(target)
			setComposeDoc(undefined)
			setParams({ tab: undefined })
			setComposeOpen(true)
		},
		[setParams]
	)

	const handleDocPost = React.useCallback(
		function handleDocPost(doc: DocPostIntent) {
			setComposeMedia(undefined)
			setEditingDraft(undefined)
			setQuoteAction(undefined)
			setQuoteTarget(undefined)
			setComposeDoc(doc)
			setParams({ tab: undefined })
			setComposeOpen(true)
		},
		[setParams]
	)

	// Consume a cross-page quote intent (e.g. set by a profile page repost) so
	// the feed composer opens in quote mode. One-shot: cleared after handling so
	// navigating back doesn't re-trigger it.
	React.useEffect(() => {
		if (!pendingQuote) return
		handleQuote(pendingQuote.original, pendingQuote.target)
		setPendingQuote(undefined)
	}, [pendingQuote, handleQuote, setPendingQuote])

	// Same one-shot handshake for a document handed over by an editor's
	// "Share to feed" button (the `feed:post` bus command sets the atom).
	React.useEffect(() => {
		if (!pendingDocPost) return
		handleDocPost(pendingDocPost)
		setPendingDocPost(undefined)
	}, [pendingDocPost, handleDocPost, setPendingDocPost])

	function handleComposeClose() {
		setComposeOpen(false)
		setComposeMedia(undefined)
		setEditingDraft(undefined)
		setQuoteAction(undefined)
		setQuoteTarget(undefined)
		setComposeDoc(undefined)
	}

	const setRoom = React.useCallback(
		(next: string | undefined) => {
			userTouchedViewRef.current = true
			setParams({ tab: undefined, room: next })
		},
		[setParams]
	)

	// A room chip's "Show only": the bare name when it is this context's room, else absolute.
	const handleRoomClick = React.useCallback(
		(ch: string) => {
			const { tenant, name } = parseChannel(ch)
			setRoom(!isOwnContext && tenant === contextIdTag ? name : ch)
		},
		[setRoom, isOwnContext, contextIdTag]
	)

	function handleViewSelect(v: 'unread' | 'drafts') {
		userTouchedViewRef.current = true
		if (v === 'unread' && focusedId) {
			// `setParams` would keep the `/feed/:actionId` path: leave the post first
			navigate(feedPath(urlContext, undefined, { tab: 'unread' }))
		} else if (v === 'unread') {
			// Unread is an all-source, read-state view.
			setParams({ room: undefined, tab: 'unread', source: undefined, community: undefined })
		} else {
			if (focusedId) navigate(feedPath(urlContext, undefined, { tab: 'drafts' }))
			else setParams({ tab: 'drafts' })
			setComposeOpen(false)
			setEditingDraft(undefined)
		}
	}

	function handleEditDraft(draft: ActionView) {
		setComposeMedia(undefined)
		setQuoteAction(undefined)
		setQuoteTarget(undefined)
		setComposeDoc(undefined)
		setEditingDraft(draft)
		setComposeOpen(true)
		setParams({ tab: undefined })
	}

	function handleDraftPublished(action: ActionView) {
		addPost(action)
		setParams({ tab: undefined })
	}

	// The bar's `sub` is the active narrowing: the room (a distinct title, else `~name`, or the
	// absolute `@tenant~name` as given), else the tag.
	const subRoom = inRooms.find((r) => r.name === room)
	const feedSub = channel
		? {
				label:
					(subRoom && roomTitleHint(subRoom)) ??
					(room?.startsWith('@') ? room : `~${room}`),
				icon: <IcRoom />
			}
		: tagFilter
			? { label: `#${tagFilter}`, icon: <IcTag /> }
			: undefined

	const searchInput = (
		<SearchInput
			autoFocus={searchOpen && !searchQuery}
			className={isMobile ? 'flex-fill' : undefined}
			aria-label={t('Search posts')}
			{...searchInputProps}
		/>
	)

	let emptyProps: { title: string; description?: string; actions?: React.ReactNode }
	if (starredFilter) {
		emptyProps = {
			title: t('No starred posts yet'),
			actions: (
				<Button onClick={() => setParams({ starred: undefined })}>
					{t('Turn off Starred')}
				</Button>
			)
		}
	} else if (typeFilter || accessFilter || tagFilter || searchQuery) {
		emptyProps = {
			title: t('No posts match these filters'),
			actions: (
				<Button
					onClick={() => {
						setSearchText('')
						setSearchOpen(false)
						setParams({
							starred: undefined,
							type: undefined,
							access: undefined,
							tag: undefined,
							q: undefined
						})
					}}
				>
					{t('Clear filters')}
				</Button>
			)
		}
	} else {
		let description: string | undefined
		if (!room) {
			switch (sourceFilter) {
				case 'mine':
					description = t("You haven't posted anything yet.")
					break
				case 'people':
					description = t(
						'No posts from people you follow yet — try following someone or switch to All.'
					)
					break
				case 'communities':
					description = t('No posts in your communities yet.')
					break
				default:
					description = t('Be the first to share something with your community!')
			}
		}
		emptyProps = {
			title: room ? t('No posts in this room yet') : t('No posts yet'),
			description,
			actions: !!auth && (
				<Button color="primary" icon={<IcAdd />} onClick={() => handleComposeOpen()}>
					{t('New post')}
				</Button>
			)
		}
	}

	return (
		<>
			<Fcd.Container
				className="g-1"
				bar={
					isMobile && searchExpanded ? (
						// Mobile search takeover: ← and the input across the whole bar
						<Toolbar aria-label={t('Search')}>
							<Button
								variant="ghost"
								size="sm"
								icon={<IcBack />}
								aria-label={t('Back')}
								onClick={() => {
									clearSearch()
									setSearchOpen(false)
								}}
							/>
							{searchInput}
						</Toolbar>
					) : (
						<DocBar
							title={t('Feed')}
							state="ready"
							status={<ShellSyncIndicator />}
							start={
								<>
									{contextCommunity && (
										<ProfilePicture
											profile={{ ...contextCommunity, type: 'community' }}
											srcTag={contextCommunity.idTag}
											size="sm"
										/>
									)}
									<DrawerToggle nav onClick={() => setShowFilter(true)} />
								</>
							}
							sub={feedSub}
							subActions={
								feedSub && (
									<Button
										variant="ghost"
										size="sm"
										icon={<IcClose />}
										aria-label={
											channel
												? t('Remove room filter')
												: t('Remove tag filter')
										}
										onClick={() =>
											channel
												? setRoom(undefined)
												: setParams({ tag: undefined })
										}
									/>
								)
							}
						>
							{searchExpanded ? (
								searchInput
							) : (
								<Button
									variant="ghost"
									size="sm"
									icon={<IcSearch />}
									aria-label={t('Search')}
									onClick={() => setSearchOpen(true)}
								/>
							)}
							{!!auth && !isMobile && (
								<NewPostButton
									disabled={composeOpen}
									refreshKey={`${composeOpen}:${viewMode}`}
									onNew={() => handleComposeOpen()}
									onEditDraft={handleEditDraft}
									onShowAll={() => handleViewSelect('drafts')}
								/>
							)}
						</DocBar>
					)
				}
			>
				<Fcd.Filter isVisible={showFilter} hide={() => setShowFilter(false)}>
					{!!auth && (
						<FeedSidebar
							viewMode={viewMode}
							isOwnContext={isOwnContext}
							sourceFilter={sourceFilter}
							onSourceChange={(s) => {
								userTouchedViewRef.current = true
								setParams({
									room: undefined,
									tab: undefined,
									source: s === 'all' ? undefined : s,
									community: undefined
								})
							}}
							narrowToCommunity={narrowToCommunity}
							onNarrowToCommunityChange={(c) => setParams({ community: c })}
							communities={communities}
							rooms={isOwnContext ? [] : inRooms}
							room={room}
							onRoomChange={setRoom}
							contextCommunity={contextCommunity}
						/>
					)}
				</Fcd.Filter>
				<Fcd.Content
					ref={setScrollEl}
					width="form"
					toolbar={
						viewMode !== 'drafts' &&
						!focusedId && (
							<FeedFilterBar
								signedIn={!!auth}
								unread={viewMode === 'unread'}
								hasUnread={ctxUnread > 0}
								onUnreadToggle={() => {
									if (viewMode !== 'unread') {
										handleViewSelect('unread')
										return
									}
									userTouchedViewRef.current = true
									setParams({ tab: undefined })
								}}
								starred={starredFilter}
								type={typeFilter}
								access={accessFilter}
								tag={tagFilter}
								onChange={setParams}
							/>
						)
					}
				>
					{channel && viewMode === 'feed' && !focusedId && mutedRooms.has(channel) && (
						<Alert color="info" compact className="mx-2">
							<HBox gap={1} wrap align="center">
								<Text className="flex-fill">
									{t(
										"You muted this room. Its posts don't show in your unfiltered feed."
									)}
								</Text>
								<Button
									size="sm"
									variant="ghost"
									onClick={() => {
										unmuteRoom(channel).catch((err) => {
											console.error('Failed to unmute room:', err)
											toast.error(friendlyError(t, err))
										})
									}}
								>
									{t('Unmute')}
								</Button>
							</HBox>
						</Alert>
					)}
					{!!auth && (
						<ComposePanel
							open={composeOpen}
							onClose={handleComposeClose}
							onSubmit={onSubmit}
							idTag={contextIdTag !== auth?.idTag ? contextIdTag : undefined}
							initialMedia={composeMedia}
							initialDoc={composeDoc}
							draft={editingDraft}
							quotedAction={quoteAction}
							target={quoteTarget}
							ownRepostIds={quoteAction?.stat?.ownRepostIds}
							audiencePicker
						/>
					)}
					{!composeOpen && !focusedId && viewMode === 'unread' && (
						<VBox ref={widthRef} gap={2}>
							{isUnreadLoading && unreadPosts.length === 0 ? (
								<VBox gap={2} padding={2}>
									<SkeletonCard showAvatar lines={3} />
									<SkeletonCard showAvatar showImage lines={2} />
								</VBox>
							) : unreadError && unreadPosts.length === 0 ? (
								<LoadError
									error={unreadError}
									onRetry={resetUnread}
									title={t("Couldn't load posts")}
								/>
							) : unreadPosts.length === 0 && !unreadHasMore ? (
								<EmptyState
									className="auto-bg"
									size="lg"
									icon={<IcAll />}
									title={t("You're all caught up.")}
									description={t('No new posts since your last visit.')}
								/>
							) : (
								<>
									{collapsePartnerships(unreadPosts).map((post) => (
										<VBox
											key={post.id}
											ref={registerReadTracker}
											data-read-ts={feedReadTs(post)}
										>
											<ActionComp
												action={applyStarOverlay(post, starOverlay)}
												onPatchUserData={patchUserData}
												onStarSaved={bumpStarSaved}
												onPatchStat={patchStat}
												onDelete={onDelete}
												onDecide={onDecide}
												moderatedIdTag={contextIdTag}
												hideAudience={
													!isOwnContext ? contextIdTag : narrowToCommunity
												}
												width={width}
												onQuote={handleQuote}
												onRoomClick={handleRoomClick}
											/>
										</VBox>
									))}
									<LoadMoreTrigger
										ref={unreadSentinelRef}
										isLoading={isUnreadLoadingMore}
										hasMore={unreadHasMore}
										error={unreadError}
										onRetry={loadMoreUnread}
										loadingLabel={t('Loading more posts...')}
										retryLabel={t('Retry')}
										errorPrefix={t('Failed to load:')}
									/>
									{!unreadHasMore && (
										<HBox justify="center" padding={2}>
											<Button color="primary" onClick={markAllRead}>
												{t('Mark all as read')}
											</Button>
										</HBox>
									)}
								</>
							)}
						</VBox>
					)}
					{!composeOpen && !focusedId && viewMode === 'drafts' && (
						<DraftsPanel onEdit={handleEditDraft} onPublished={handleDraftPublished} />
					)}
					{!!focusedId && !composeOpen && (
						<VBox ref={widthRef} gap={2}>
							<HBox align="center" gap={2}>
								<Button
									variant="ghost"
									size="sm"
									icon={<IcBack />}
									aria-label={t('Back')}
									onClick={closeDetail}
								/>
								{focusedPost && (
									<Heading
										level={2}
										size="lg"
										className="flex-fill w-min-0 text-truncate"
									>
										{focusedPost.issuer.name || focusedPost.issuer.idTag}
									</Heading>
								)}
							</HBox>
							{focusedPost ? (
								<ActionComp
									key={focusedPost.id}
									action={applyStarOverlay(focusedPost, starOverlay)}
									onPatchUserData={patchUserData}
									onStarSaved={bumpStarSaved}
									onPatchStat={patchStat}
									onDelete={onDelete}
									onDecide={onDecide}
									moderatedIdTag={contextIdTag}
									hideAudience={!isOwnContext ? contextIdTag : narrowToCommunity}
									width={width}
									onQuote={handleQuote}
									onRoomClick={handleRoomClick}
									defaultCommentsOpen
								/>
							) : focusedMissing ? (
								<EmptyState title={t('That post is no longer available')} />
							) : (
								<SkeletonCard showAvatar lines={3} />
							)}
						</VBox>
					)}
					{!composeOpen && !focusedId && viewMode === 'feed' && isOffline && (
						<Alert color="neutral" compact icon={<IcOffline />} className="my-2">
							{t('Showing cached data — you appear to be offline')}
						</Alert>
					)}
					{!composeOpen && !focusedId && viewMode === 'feed' && newPostsCount > 0 && (
						<NewPostsBanner
							count={newPostsCount}
							onClick={showNewPosts}
							className="my-2"
						/>
					)}
					{!composeOpen && !focusedId && viewMode === 'feed' && (
						<VBox ref={widthRef} gap={2}>
							{isLoading && feed.length === 0 ? (
								<VBox gap={2} padding={2}>
									<SkeletonCard showAvatar showImage lines={2} />
									<SkeletonCard showAvatar lines={3} />
									<SkeletonCard showAvatar showImage lines={2} />
								</VBox>
							) : error && mergedFeed.length === 0 ? (
								<LoadError
									error={error}
									onRetry={reset}
									title={t("Couldn't load posts")}
								/>
							) : mergedFeed.length === 0 ? (
								<EmptyState
									className="auto-bg"
									size="lg"
									icon={<IcAll />}
									{...emptyProps}
								/>
							) : (
								<>
									{/* Guest-hidden by construction: with no tracked viewer both
								    dividerIndex and hasUnreadLoaded collapse to falsy, so the
								    pill needs no separate gate. */}
									{(dividerIndex > 0 || hasUnreadLoaded) && (
										<HBox justify="center" className="pb-1">
											<Button
												variant="link"
												color="primary"
												onClick={markAllRead}
											>
												{t('Caught up')} ✓
											</Button>
										</HBox>
									)}
									{mergedFeed.map((action, i) => (
										<React.Fragment key={action.id}>
											{/* Suppress the divider at index 0 (nothing unread above
										    it) and at -1 (no in-list boundary: all read or all
										    unread); only render it as a real mid-list boundary. */}
											{i === dividerIndex && i > 0 && <ReadDivider />}
											<VBox
												ref={registerFeedTracker}
												data-read-ts={feedReadTs(action)}
											>
												<ActionComp
													action={action}
													onPatchUserData={patchUserData}
													onStarSaved={bumpStarSaved}
													compact={feedViewMode === 'compact'}
													onPatchStat={patchStat}
													onDelete={onDelete}
													onDecide={onDecide}
													moderatedIdTag={contextIdTag}
													hideAudience={
														!isOwnContext
															? contextIdTag
															: narrowToCommunity
													}
													width={width}
													onQuote={handleQuote}
													onRoomClick={handleRoomClick}
												/>
											</VBox>
										</React.Fragment>
									))}
									<LoadMoreTrigger
										ref={sentinelRef}
										isLoading={isLoadingMore}
										hasMore={hasMore}
										error={error}
										onRetry={loadMore}
										loadingLabel={t('Loading more posts...')}
										retryLabel={t('Retry')}
										errorPrefix={t('Failed to load:')}
									/>
								</>
							)}
						</VBox>
					)}
				</Fcd.Content>
				<Fcd.Details isVisible={isXl && !!auth} hide={() => {}}>
					{isXl && !!auth && (
						<FeedInfoPanel
							community={audience}
							starRefreshKey={starSaved}
							onSeeAllStarred={() =>
								// From the inline detail, leave the post for the starred list
								focusedId
									? navigate(feedPath(urlContext, undefined, { starred: '1' }))
									: setParams({ starred: '1', tab: undefined })
							}
						/>
					)}
				</Fcd.Details>
			</Fcd.Container>
			{!!auth && isMobile && !composeOpen && !focusedId && (
				<NewPostButton
					fab
					refreshKey={`${composeOpen}:${viewMode}`}
					onNew={() => handleComposeOpen()}
					onEditDraft={handleEditDraft}
					onShowAll={() => handleViewSelect('drafts')}
				/>
			)}
		</>
	)
}

// vim: ts=4
