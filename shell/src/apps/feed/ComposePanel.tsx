// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { FileView } from '@cloudillo/core'
import {
	absChannel,
	actionContextTag,
	Badge,
	Button,
	Divider,
	friendlyError,
	HatVia,
	HBox,
	IcCamera,
	IcClose,
	IcDelete,
	IcDocument,
	IcImage,
	IconText,
	IcPoll,
	IcSend,
	IcVideo,
	makeChannel,
	Panel,
	Popover,
	Progress,
	parseChannel,
	RichTextInput,
	type RichTextInputHandle,
	Spacer,
	Text,
	Tooltip,
	useApi,
	useAuth,
	useDialog,
	useFilePicker,
	useToast,
	VBox
} from '@cloudillo/react'
import type { ActionView, CommunityRole, NewAction, PersonalVisibility } from '@cloudillo/types'
import data from '@emoji-mart/data'
import Picker from '@emoji-mart/react'
import { useAtomValue } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useSearchParams } from 'react-router-dom'

import { AttachmentPreview } from '../../components/AttachmentPreview.js'
import { useDocumentPicker } from '../../components/DocumentPicker/index.js'
import { useHatEntry } from '../../context/hat-entry.js'
import { activeContextAtom, contextRolesAtom, useApiContext } from '../../context/index.js'
import { type AttachmentType, useImageUpload } from '../../hooks/useImageUpload.js'
import { IcEmoji, IcEvent, IcHand, IcRepost, IcSave, IcSchedule } from '../../icons.js'
import { ImageUpload } from '../../image.js'
import { roleLabels } from '../../profile/role-labels.js'
import { handAtom } from '../../state/hand.js'
import { fetchRow } from '../doc-info.js'
import { canManageFile, visibilityRank } from '../files/utils.js'
import { RoomPicker, useEnterableRooms } from '../shared/RoomPicker.js'
import { AudienceSelector, type AudienceTarget } from './AudienceSelector.js'
import type { DocPostIntent } from './doc-post-intent.js'
import { deleteDraft } from './draft-actions.js'
import { EmbeddedPostCard } from './EmbeddedPostCard.js'
import { LiveDocCard } from './LiveDocCard.js'
import {
	buildLiveDocContent,
	isPostableHandDoc,
	isSameDoc,
	type LiveDocRef,
	parseLiveDocContent
} from './live-doc.js'
import { SchedulePicker } from './SchedulePicker.js'
import { createSaveQueue, type SaveFn } from './save-queue.js'
import { isPostVisibility, postAudienceSummary, VisibilitySelector } from './VisibilitySelector.js'

export interface ComposePanelProps {
	open: boolean
	onClose: () => void
	onSubmit?: (action: ActionView) => void
	idTag?: string
	initialMedia?: 'image' | 'camera' | 'video'
	/** Open with this document already attached (the editor's "Share to feed"). */
	initialDoc?: DocPostIntent
	draft?: ActionView
	// When set, the panel composes a repost (REPOST) wrapping `quotedAction`,
	// delivered to `target` (defaults to the user's own wall). Empty commentary
	// produces a boost; commentary produces a quote.
	quotedAction?: ActionView
	target?: AudienceTarget
	// The quoted action's `stat.ownRepostIds` — drives the informational ✓ badge
	// in the target picker, guarding against accidental duplicate reposts.
	ownRepostIds?: Record<string, string>
	/** Show the audience selector in the context bar (feed composer only). When false,
	 * the post is still addressed to `idTag` but the picker is hidden. */
	audiencePicker?: boolean
	className?: string
}

type BusyKind = 'close' | 'submit' | 'delete'

type SaveStatus = undefined | 'saving' | 'saved'

export interface SaveStatusHandle {
	setStatus: (s: SaveStatus) => void
}

interface SaveStatusIndicatorProps {
	isEditingScheduled: boolean
}

const SaveStatusIndicator = React.forwardRef<SaveStatusHandle, SaveStatusIndicatorProps>(
	function SaveStatusIndicator({ isEditingScheduled }, ref) {
		const { t } = useTranslation()
		const [status, setStatus] = React.useState<SaveStatus>(undefined)
		React.useImperativeHandle(ref, () => ({ setStatus }), [])
		if (!status) return null
		return (
			<Text size="sm" emphasis="muted" className="align-self-center">
				{status === 'saving'
					? t('Saving...')
					: isEditingScheduled
						? t('Scheduled post updated')
						: t('Draft saved')}
			</Text>
		)
	}
)

function inferAttachmentType(subType?: string): AttachmentType {
	switch (subType) {
		case 'VIDEO':
			return 'video'
		case 'DOC':
			return 'document'
		case 'IMG':
			return 'image'
		// Everything else — including LDOC, which is a reference in `content` rather than an
		// attachment — has nothing materialized to restore.
		default:
			return undefined
	}
}

/** The hat to post under when `audienceTag` is the active hatted context. */
export function useHatFor(): (audienceTag: string | undefined) => string | undefined {
	const activeContext = useAtomValue(activeContextAtom)
	return (audienceTag) =>
		activeContext?.hat && audienceTag === activeContext.idTag
			? activeContext.hat.idTag
			: undefined
}

/**
 * "Posting as <me> via ▣ <A> — <role> here · Change": shown atop a compose or comment
 * box whose audience is the active hatted context. The only place the capped role shows.
 */
export function HatComposeStrip({ audienceTag }: { audienceTag: string | undefined }) {
	const { t } = useTranslation()
	const [auth] = useAuth()
	const activeContext = useAtomValue(activeContextAtom)
	const { changeHat } = useHatEntry()
	const hat = activeContext?.hat
	if (!activeContext || !hat || audienceTag !== activeContext.idTag) return null

	const role = roleLabels(t)[hat.role as CommunityRole] ?? hat.role
	return (
		<HBox
			gap={1}
			align="center"
			wrap
			className="p-1"
			style={{ borderInlineStart: '3px solid var(--col-accent)' }}
		>
			<Text size="sm">
				{t('Posting as')}{' '}
				<HatVia
					name={auth?.name ?? auth?.idTag}
					hat={{
						idTag: hat.idTag,
						name: hat.name ?? hat.idTag,
						type: 'community',
						profilePic: hat.profilePic
					}}
				/>{' '}
				— {t('{{role}} here', { role })}
			</Text>
			<Button
				variant="link"
				size="sm"
				onClick={() => {
					changeHat(activeContext.idTag).catch((err) =>
						console.error('[HatComposeStrip] Change identity failed:', err)
					)
				}}
			>
				{t('Change')}
			</Button>
		</HBox>
	)
}

export function ComposePanel({
	open,
	onClose,
	onSubmit,
	idTag,
	initialMedia,
	initialDoc,
	draft,
	quotedAction,
	target,
	ownRepostIds,
	audiencePicker,
	className
}: ComposePanelProps) {
	const { t, i18n } = useTranslation()
	const { api } = useApi()
	const { getClientFor } = useApiContext()
	const [auth] = useAuth()
	const dialog = useDialog()
	const toast = useToast()
	const { pickDocument } = useDocumentPicker()
	const hand = useAtomValue(handAtom)
	const isQuote = !!quotedAction
	const hatFor = useHatFor()
	const [content, setContent] = React.useState('')
	const [visibility, setVisibility] = React.useState<PersonalVisibility>('followers')
	const [attachedDoc, setAttachedDoc] = React.useState<LiveDocRef | undefined>()
	const [docRow, setDocRow] = React.useState<FileView | undefined>()

	// The node that SERVES the attached document, never the one the composer is browsing:
	// the picker browses the user's own node while a community feed's context is the
	// community, and a hand item names its upstream node. Asked of the browsing client the
	// `isSameDoc` check below could never match in a community, leaving the whole access
	// notice dead exactly where it is needed. `explicit: true` because the user picked this
	// document themselves (the `mayUseContextToken` contract in `context/trust-gate.ts`).
	//
	// Not read directly — it is the re-render signal. `getClientFor` hands back the
	// registry's cached client or null and never fetches, so without this the memo
	// stays null forever when the token for `srcIdTag` arrives after the attach.
	const contextRoles = useAtomValue(contextRolesAtom)
	const docApi = React.useMemo(
		() =>
			!attachedDoc
				? null
				: attachedDoc.srcIdTag === auth?.idTag
					? api
					: getClientFor(attachedDoc.srcIdTag, { explicit: true }),
		[attachedDoc, auth?.idTag, api, getClientFor, contextRoles]
	)
	const [noticeDismissed, setNoticeDismissed] = React.useState(false)

	const ownWallTarget = React.useMemo<AudienceTarget>(
		() => ({
			idTag: auth?.idTag ?? '',
			name: auth?.name,
			profilePic: auth?.profilePic,
			kind: 'me'
		}),
		[auth?.idTag, auth?.name, auth?.profilePic]
	)

	// The audience as the backend stores it: the own wall has none.
	const toAudienceTag = (tag: string | undefined) =>
		tag && tag !== auth?.idTag ? tag : undefined

	// Explicit quote `target` wins; else the edited draft's own audience; else the context wall from `idTag`
	// (community / profile page); else own wall. The AudienceSelector enriches a
	// bare context idTag's name/pic from useCommunitiesList() and renders it as the
	// active "current" row even when it isn't a known community.
	const initialAudience = React.useMemo<AudienceTarget>(() => {
		if (target) return target
		if (draft) {
			const { audience } = draft
			if (!audience || audience.idTag === auth?.idTag) return ownWallTarget
			return {
				idTag: audience.idTag,
				name: audience.name,
				profilePic: audience.profilePic,
				kind: 'community'
			}
		}
		if (idTag && idTag !== auth?.idTag) return { idTag, kind: 'community' }
		return ownWallTarget
	}, [target, draft, idTag, auth?.idTag, ownWallTarget])

	const [audienceTarget, setAudienceTarget] = React.useState<AudienceTarget>(initialAudience)
	React.useEffect(() => {
		setAudienceTarget(initialAudience)
	}, [initialAudience])

	// Room of a root post: absolute `@tenant~name`. Defaults to the feed's `?room=` filter
	// (relative to the target tenant, or absolute when it names that tenant).
	const roomTenant = audienceTarget.idTag || auth?.idTag
	const rooms = useEnterableRooms(isQuote ? undefined : roomTenant)
	const roomParam = useSearchParams()[0].get('room')
	const [channel, setChannel] = React.useState<string | undefined>()
	// Only a room on the current target tenant is ever sent or shown
	const roomChannel =
		channel && roomTenant && parseChannel(channel).tenant === roomTenant ? channel : undefined
	// The `?room=` default; `resetForm` returns to it after a post.
	const defaultChannel = React.useMemo(() => {
		if (!roomParam || !roomTenant) return undefined
		if (roomParam.startsWith('@')) {
			return parseChannel(roomParam).tenant === roomTenant ? roomParam : undefined
		}
		return makeChannel(roomTenant, roomParam)
	}, [roomParam, roomTenant])
	React.useEffect(() => {
		setChannel(
			draft
				? draft.channel && absChannel(draft.channel, actionContextTag(draft))
				: defaultChannel
		)
	}, [draft, defaultChannel])
	// `~` typed at the very start of the post offers matching rooms
	const roomToken = isQuote ? undefined : /^~([a-z0-9-]*)$/.exec(content.trim())?.[1]
	const roomSuggestions =
		roomToken === undefined ? [] : rooms.filter((r) => r.name.startsWith(roomToken))
	const [scheduleDate, setScheduleDate] = React.useState<Date | undefined>()
	const [showSchedule, setShowSchedule] = React.useState(false)
	const editorRef = React.useRef<HTMLDivElement>(null)
	const saveStatusRef = React.useRef<SaveStatusHandle>(null)
	const editHandle = React.useRef<RichTextInputHandle>(null)
	const filePicker = useFilePicker({
		accept: 'image/*,video/*,.pdf',
		multiple: false,
		onFiles: onFile
	})
	const cameraPicker = useFilePicker({
		accept: 'image/*,.svg',
		multiple: false,
		capture: 'environment',
		onFiles: onFile
	})
	const videoPicker = useFilePicker({
		accept: 'video/*',
		multiple: false,
		capture: 'environment',
		onFiles: onFile
	})
	const initialMediaTriggered = React.useRef(false)
	const draftIdRef = React.useRef<string | undefined>(draft?.id)
	// The audience tag the draft in `draftIdRef` is stored with; undefined = own wall
	const draftAudienceRef = React.useRef<string | undefined>(undefined)
	// The running `create` of a brand-new draft, with the session check of its post
	const creatingRef = React.useRef<
		{ isCurrent: () => boolean; created: Promise<ActionView> } | undefined
	>(undefined)
	const savedFadeRef = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
	const [queue] = React.useState(() => createSaveQueue())
	// Close, Send and Delete exclude each other: all three work on `draftIdRef`. Holds the
	// session check of the running one, so a hung request never locks the next post.
	const busyRef = React.useRef<(() => boolean) | undefined>(undefined)
	const [busy, setBusy] = React.useState<BusyKind | undefined>()

	const imageUpload = useImageUpload()
	const attachmentIdsKey = imageUpload.attachmentIds.join(',')

	const isEditingScheduled = draft?.status === 'scheduled'

	const [emojiPickerOpen, setEmojiPickerOpen] = React.useState(false)
	const savedRangeRef = React.useRef<Range | null>(null)

	// Pre-fill from draft when editing
	React.useEffect(() => {
		// A new session: no stale save may overwrite the new draft
		queue.reset()
		setBusy(undefined)
		saveStatusRef.current?.setStatus(undefined)

		if (draft) {
			draftIdRef.current = draft.id
			draftAudienceRef.current = toAudienceTag(draft.audience?.idTag)
			// An LDOC draft carries the doc reference in `content`; the editable
			// text is its `.text` field, not the object.
			const draftDoc = parseLiveDocContent(draft.content)
			// This effect OWNS `attachedDoc`: undefined for a non-LDOC draft, so swapping
			// drafts while the panel stays open can never inherit the previous document.
			setAttachedDoc(draftDoc)
			if (draftDoc) {
				const text = draftDoc.text ?? ''
				setContent(text)
			} else if (typeof draft.content === 'string') {
				setContent(draft.content)
			}
			if (draft.visibility && isPostVisibility(draft.visibility))
				setVisibility(draft.visibility)
			if (draft.status === 'scheduled') {
				// For scheduled drafts, the backend stores publish_at in created_at
				setScheduleDate(new Date(draft.createdAt))
				setShowSchedule(true)
			}
			// Pre-fill attachments
			if (draft.attachments?.length) {
				imageUpload.initAttachments(
					draft.attachments.map((a) => a.contentId),
					inferAttachmentType(draft.subType)
				)
			}
		} else {
			draftIdRef.current = undefined
			draftAudienceRef.current = undefined
			setAttachedDoc(undefined)
			imageUpload.reset()
		}
	}, [draft, imageUpload.initAttachments])

	// A document handed in from the editor. Runs after the draft effect above so
	// an explicit intent wins over an empty draft restore.
	React.useEffect(() => {
		const ref = parseLiveDocContent(initialDoc)
		if (ref) setAttachedDoc(ref)
	}, [initialDoc])

	// State survives a close: the panel is permanently mounted and only returns null
	// (see the `!open` guard below). Without this an attached document rides into the
	// next, unrelated post — silently turning it into an LDOC and dropping its images.
	React.useEffect(() => {
		if (!open) setAttachedDoc(undefined)
	}, [open])

	// Re-arm on a wider post: dismissing the notice for followers says nothing about public.
	React.useEffect(() => {
		setNoticeDismissed(false)
	}, [attachedDoc, visibility])

	// The attached document's own row, for the access notice below. One request,
	// and only when something is attached.
	React.useEffect(() => {
		if (!attachedDoc) {
			setDocRow(undefined)
			return
		}
		let live = true
		fetchRow(docApi, attachedDoc.fileId).then((res) => {
			// Same-document check (ids are node-local), plus: only a row that originates HERE may
			// be widened — `api.files.update` on a mirror would change our copy, not the
			// canonical one.
			const own = isSameDoc(res.row, attachedDoc, docApi?.idTag) && !res.row?.upstream?.idTag
			if (live) setDocRow(own ? res.row : undefined)
		})
		return () => {
			live = false
		}
	}, [docApi, attachedDoc])

	// Load default visibility from settings
	React.useEffect(() => {
		if (!api || draft) return
		;(async function loadDefaultVisibility() {
			try {
				const setting = await api.settings.get('profile.default_visibility')
				const value = setting?.value
				if (typeof value === 'string' && isPostVisibility(value)) {
					setVisibility(value)
				}
			} catch (_e) {
				// Use default 'followers' if setting not found
			}
		})()
	}, [api, draft])

	// An attached document alone is not authorship: "Share to feed" opens the composer with one
	// already in place, and keeping that would hand the user a draft they never wrote.
	const hasContent = content.trim().length > 0 || imageUpload.attachmentIds.length > 0

	/**
	 * The draft to update, or undefined if one has to be created. PATCH cannot change the
	 * audience, so a draft stored with another one is deleted here to be created anew. Deleted
	 * first: the other order could publish a scheduled post to both audiences.
	 */
	async function reusableDraftId(audienceTag: string | undefined, isCurrent: () => boolean) {
		const id = draftIdRef.current
		if (!api || !id || draftAudienceRef.current === audienceTag) return id
		await deleteDraft(api, id)
		if (isCurrent()) {
			draftIdRef.current = undefined
			draftAudienceRef.current = undefined
		}
		return undefined
	}

	// Auto-save with 1s debounce
	React.useEffect(() => {
		if (savedFadeRef.current) clearTimeout(savedFadeRef.current)

		if (!open) {
			queue.reset()
			setBusy(undefined)
			return
		}
		// Quotes are not auto-saved as POST drafts — they publish a REPOST.
		if (!api || !auth?.idTag || isQuote) {
			queue.cancel()
			return
		}

		// Emptying an opened draft is an edit like any other
		if (!hasContent && !draft) {
			queue.cancel()
			return
		}

		const save: SaveFn = async (isCurrent) => {
			const subType = getSubType()
			const postContent = buildPostContent()
			// Created with a `publishAt`, a draft would publish itself: only Schedule sets it
			const publishAt = isEditingScheduled ? scheduleDate?.toISOString() : undefined

			saveStatusRef.current?.setStatus('saving')
			try {
				const audienceTag = toAudienceTag(audienceTarget.idTag)
				const isNew = !draftIdRef.current
				const draftId = await reusableDraftId(audienceTag, isCurrent)
				if (draftId) {
					await api.actions.update(draftId, {
						content: postContent,
						subType,
						// null clears them, a missing field would keep the old ones
						attachments: buildPostAttachments() ?? null,
						visibility,
						publishAt,
						channel: roomChannel ?? null
					})
				} else {
					const action: NewAction = {
						type: 'POST',
						subType,
						content: postContent,
						attachments: buildPostAttachments(),
						audienceTag,
						visibility,
						draft: true,
						publishAt,
						channel: roomChannel,
						hat: hatFor(audienceTarget.idTag)
					}
					const creating = { isCurrent, created: api.actions.create(action) }
					// A replacement is left out: Discard must not remove what was saved before
					if (isNew) creatingRef.current = creating
					try {
						const res = await creating.created
						// Recorded even mid-submit/close: those await this save and use the id
						if (isCurrent()) {
							draftIdRef.current = res.id
							draftAudienceRef.current = audienceTag
						}
					} finally {
						if (creatingRef.current === creating) creatingRef.current = undefined
					}
				}
				if (!isCurrent()) return
				saveStatusRef.current?.setStatus('saved')
				if (savedFadeRef.current) clearTimeout(savedFadeRef.current)
				savedFadeRef.current = setTimeout(
					() => saveStatusRef.current?.setStatus(undefined),
					2000
				)
			} catch (e) {
				console.error('Auto-save failed', e)
				if (isCurrent()) saveStatusRef.current?.setStatus(undefined)
				throw e
			}
		}
		queue.schedule(save)

		return () => {
			if (savedFadeRef.current) clearTimeout(savedFadeRef.current)
		}
	}, [
		api,
		auth?.idTag,
		idTag,
		audienceTarget.idTag,
		content,
		attachedDoc,
		visibility,
		roomChannel,
		scheduleDate,
		attachmentIdsKey,
		imageUpload.attachmentType,
		open
	])

	React.useEffect(() => {
		return () => {
			// Navigating away keeps the last edit. A running Close/Send/Delete finishes on its own.
			if (!busyRef.current?.()) void queue.flush()
			if (savedFadeRef.current) clearTimeout(savedFadeRef.current)
		}
	}, [])

	// The panel is inert while sending, which drops the focus: hand it back if it stays open
	React.useEffect(() => {
		if (busy !== 'submit') return
		return () => editorRef.current?.focus()
	}, [busy])

	// Auto-focus text area on open, reset on close
	React.useEffect(() => {
		if (open) {
			// A new composer must never start with a leftover id from a late-finishing save
			draftIdRef.current = draft?.id
			draftAudienceRef.current = toAudienceTag(draft?.audience?.idTag)
			const timeout = setTimeout(() => {
				editorRef.current?.focus()
			}, 50)
			return () => clearTimeout(timeout)
		}
		initialMediaTriggered.current = false
		// Reset stale draft ref when closing without submitting
		if (!draft) {
			draftIdRef.current = undefined
			draftAudienceRef.current = undefined
		}
	}, [open, draft])

	// Trigger initial media input when specified
	React.useEffect(() => {
		if (!open || !initialMedia || initialMediaTriggered.current) return
		initialMediaTriggered.current = true

		const timeout = setTimeout(() => {
			switch (initialMedia) {
				case 'image':
					filePicker.open()
					break
				case 'camera':
					cameraPicker.open()
					break
				case 'video':
					videoPicker.open()
					break
			}
		}, 100)
		return () => clearTimeout(timeout)
	}, [open, initialMedia])

	function onFile(files: File[]) {
		const file = files[0]
		if (!file) return

		if (file.type.startsWith('video/')) {
			imageUpload.uploadVideo(file)
		} else if (file.type === 'image/svg+xml' || file.name.toLowerCase().endsWith('.svg')) {
			imageUpload.uploadSvg(file)
		} else if (file.type === 'application/pdf') {
			imageUpload.uploadDocument(file)
		} else {
			imageUpload.selectFile(file)
		}
	}

	async function attachDocument() {
		// The picker already defaults to these; spelled out so the composer's
		// intent is readable. It returns `null` — not `undefined` — on cancel.
		const res = await pickDocument({ fileType: 'CRDT,RTDB', title: t('Share a document') })
		if (!res) return // cancelled
		// `srcIdTag` is the node that actually serves the document — the resId's own grammar.
		// `auth.idTag` would be wrong for a mirrored row, whose CRDT content lives upstream.
		if (!res.srcIdTag) {
			// A post must name the node that SERVES the document; without one there is
			// nothing to address and silently doing nothing reads as a broken button.
			toast.error(t('Could not tell which server holds this document.'))
			return
		}
		// The `canPost` rule (shell/src/apps/doc-info.ts): a read-only document is a dead
		// link for the audience — the author cannot widen what they cannot write. `=== false`
		// so a picker surface that cannot decide stays permissive.
		if (res.canWrite === false) {
			toast.error(t('You can only read this document, so you cannot share it to your feed.'))
			return
		}
		setAttachedDoc({
			doc: `${res.srcIdTag}:${res.fileId}`,
			srcIdTag: res.srcIdTag,
			fileId: res.fileId,
			contentType: res.contentType,
			title: res.fileName
		})
	}

	// A document picked up in Files and carried here. Attaching does not empty
	// the hand — the user may still be taking it somewhere else.
	// The media conditions are the rule the document picker button applies too: a post is
	// one thing or the other, and attaching a document would drop the uploads
	// (`buildPostAttachments`) with nothing left on screen to remove them from.
	const handDoc =
		!attachedDoc &&
		!isQuote &&
		imageUpload.attachmentType === undefined &&
		!imageUpload.isUploading &&
		hand?.status === 'active'
			? hand.items.find(isPostableHandDoc)
			: undefined

	function attachHandDoc() {
		// The hand item's `id` is its entry; the resId is built from the content id
		if (!handDoc?.contentType || !handDoc.fileId) return
		setAttachedDoc({
			doc: `${handDoc.idTag}:${handDoc.fileId}`,
			srcIdTag: handDoc.idTag,
			fileId: handDoc.fileId,
			contentType: handDoc.contentType,
			title: handDoc.label
		})
	}

	// The document is narrower than the post it is about to be linked from, so
	// the post would be a dead link for most of its audience.
	// The shared predicate rather than a hand-rolled `admin || owner` test, which missed a plain
	// `write` grantee. No roles: `docRow` came from the document's own node via `files.list`,
	// which always fills `accessLevel`, so the role ladder is never consulted.
	const docOwned = !!docRow && canManageFile(docRow, auth?.idTag, [])
	const docRank = docRow ? visibilityRank(docRow.visibility) : -1
	const showAccessNotice =
		!!attachedDoc &&
		docOwned &&
		!noticeDismissed &&
		docRank >= 0 &&
		docRank < visibilityRank(visibility)

	async function widenDocument() {
		if (!docApi || !attachedDoc || !docRow) return
		try {
			await docApi.files.update(docRow.id, { visibility })
			setDocRow((row) => (row ? { ...row, visibility } : row))
		} catch (e) {
			console.error('Failed to widen document visibility', e)
			toast.error(t('Failed to change visibility'))
		}
	}

	function getSubType() {
		return attachedDoc
			? 'LDOC'
			: imageUpload.attachmentType === 'video'
				? 'VIDEO'
				: imageUpload.attachmentType === 'image'
					? 'IMG'
					: imageUpload.attachmentType === 'document'
						? 'DOC'
						: 'TEXT'
	}

	/** For an LDOC the whole `content` is the reference object and the typed text
	 * is one field of it; for everything else `content` is the text itself. */
	function buildPostContent() {
		return attachedDoc
			? buildLiveDocContent({ ...attachedDoc, text: content || undefined })
			: content
	}

	/** A post is one thing or the other: an attached document replaces the media strip, so a
	 *  stale upload must not ride along in `attachments`. */
	function buildPostAttachments() {
		if (attachedDoc) return undefined
		return imageUpload.attachmentIds.length ? imageUpload.attachmentIds : undefined
	}

	/** Takes the Close/Send/Delete lock; undefined if one of them is already running. */
	function takeLock(kind: BusyKind) {
		if (busyRef.current?.()) return undefined
		const isCurrent = queue.session()
		busyRef.current = isCurrent
		setBusy(kind)
		return {
			isCurrent,
			release() {
				// Not ours any more if a later session took it meanwhile
				if (busyRef.current !== isCurrent) return
				busyRef.current = undefined
				setBusy(undefined)
			}
		}
	}

	// For handlers that await: what was typed meanwhile counts too
	const hasContentRef = React.useRef(hasContent)
	hasContentRef.current = hasContent
	const scheduleDateRef = React.useRef(scheduleDate)
	scheduleDateRef.current = scheduleDate

	function closeForm() {
		resetForm()
		onClose()
	}

	/** Closing keeps the draft: it is autosaved, so the pending save is flushed first. */
	async function handleClose() {
		const lock = takeLock('close')
		if (!lock) return
		const { isCurrent } = lock
		try {
			if (isQuote) {
				closeForm()
				return
			}
			if (imageUpload.isUploading) {
				const confirmed = await dialog.confirm(
					t('Upload in progress'),
					t('Closing now cancels the upload.'),
					{ confirmLabel: t('Close') }
				)
				if (!confirmed || !isCurrent()) return
				imageUpload.abortUpload()
			}

			const saved = await queue.flush()
			if (!isCurrent()) return
			if (!saved) {
				const confirmed = await dialog.confirm(
					t('Could not save draft'),
					t('Your latest changes could not be saved. Close anyway and lose them?'),
					{ color: 'error', confirmLabel: t('Discard') }
				)
				if (!confirmed || !isCurrent()) return
				// A first save still on its way would leave a draft of the discarded post
				const creating = creatingRef.current
				if (api && !draft && !draftIdRef.current && creating?.isCurrent()) {
					creating.created
						.then((res) => deleteDraft(api, res.id))
						.catch((e) => console.error('Failed to delete discarded draft', e))
				}
				closeForm()
				return
			}

			if (!draft && draftIdRef.current && !hasContentRef.current) {
				// An autosaved new post that was emptied again is not worth keeping
				if (api) {
					deleteDraft(api, draftIdRef.current).catch((e) => {
						console.error('Failed to delete draft', e)
						toast.error(friendlyError(t, e))
					})
				}
			} else if (draftIdRef.current && hasContentRef.current && !isEditingScheduled) {
				toast.success(
					scheduleDateRef.current
						? t('Draft saved. It is not scheduled yet.')
						: t('Draft saved')
				)
			}
			closeForm()
		} finally {
			lock.release()
		}
	}

	async function handleDeleteDraft() {
		const lock = takeLock('delete')
		if (!lock) return
		const { isCurrent } = lock
		try {
			const confirmed = await dialog.confirm(
				isEditingScheduled ? t('Delete scheduled post') : t('Delete draft'),
				isEditingScheduled
					? t('Delete this scheduled post? This cannot be undone.')
					: t('Delete this draft? This cannot be undone.'),
				{ color: 'error', confirmLabel: t('Delete') }
			)
			if (!confirmed || !isCurrent()) return

			const settled = await queue.hold()
			if (!isCurrent()) return
			if (!settled) throw new Error('The running autosave did not finish')
			if (draftIdRef.current && api) await deleteDraft(api, draftIdRef.current)
			if (isCurrent()) closeForm()
		} catch (e) {
			console.error('Failed to delete draft', e)
			toast.error(friendlyError(t, e))
			if (isCurrent()) queue.resume()
		} finally {
			lock.release()
		}
	}

	async function doSubmit() {
		if (!api || !auth?.idTag) return

		// Unified audience for both branches: own wall → omit the tag.
		const audienceTag = toAudienceTag(audienceTarget.idTag)

		// Quote mode: publish a REPOST referencing the quoted action. No draft
		// flow, no attachments; commentary is optional.
		if (isQuote && quotedAction) {
			// Block a second identical REPOST to the same target. `ownRepostIds`
			// is keyed by audience tag for communities and by the user's own
			// idTag for the own wall (audienceTag is undefined there).
			const repostKey = audienceTag ?? auth.idTag
			// REPOST must carry an explicit audience; the backend rejects one without.
			// For the own wall fall back to the user's own idTag (same value as the
			// duplicate-guard key). Since audience idTag === issuer idTag there, the
			// feed card suppresses the audience header (feed.tsx Post → communityAudience).
			const repostAudienceTag = repostKey
			const lock = takeLock('submit')
			if (!lock) return
			try {
				if (ownRepostIds?.[repostKey]) {
					await dialog.tell(
						t('Already reposted'),
						t('You have already reposted this to {{name}}.', {
							name: audienceTarget.name || audienceTarget.idTag
						})
					)
					return
				}
				const repost: NewAction = {
					type: 'REPOST',
					subject: quotedAction.id,
					// Always set an explicit audience (own idTag for the own wall);
					// the audience-header card is suppressed when it equals the issuer.
					audienceTag: repostAudienceTag,
					content: content.trim() || undefined,
					visibility,
					hat: hatFor(repostAudienceTag)
				}
				const res = await api.actions.create(repost)
				// The create response is a single-action shape with no
				// subjectAction; attach the original (already in scope) so the
				// optimistically-prepended repost shows its embedded original card.
				// For non-own-wall targets, also attach the chosen audience so the
				// feed-level optimistic overlay keys `ownRepostIds` by the right tag.
				onSubmit?.({
					...res,
					subjectAction: quotedAction,
					audience: {
						idTag: repostAudienceTag,
						name: audienceTarget.name ?? repostAudienceTag,
						type: 'unknown',
						profilePic: audienceTarget.profilePic
					}
				})
				if (lock.isCurrent()) closeForm()
			} catch (e) {
				console.error('Failed to post quote', e)
				toast.error(t('Failed to post'))
			} finally {
				lock.release()
			}
			return
		}

		const canSubmit = hasContent || !!attachedDoc
		if (!canSubmit) return

		// Block submit while an attachment upload is in flight, otherwise the
		// post would be created with subType TEXT and no attachments.
		if (imageUpload.isUploading) return

		const lock = takeLock('submit')
		if (!lock) return
		const { isCurrent } = lock

		const subType = getSubType()
		const postContent = buildPostContent()
		const publishAt = scheduleDate?.toISOString()

		try {
			// Drop the pending auto-save but let a running `create` land, so its draft is
			// published instead of orphaned next to a second post.
			const settled = await queue.hold()
			if (!isCurrent()) {
				// `draftIdRef` names another post by now; this one stays a draft
				toast.error(t('The composer was closed before your post was sent.'))
				return
			}
			if (!settled) throw new Error('The running autosave did not finish')
			const draftId = await reusableDraftId(audienceTag, isCurrent)
			if (draftId) {
				// Draft exists (either from editing or auto-saved) — update then publish
				await api.actions.update(draftId, {
					content: postContent,
					subType,
					attachments: buildPostAttachments() ?? null,
					visibility,
					publishAt,
					channel: roomChannel ?? null
				})
				if (publishAt) {
					await api.actions.publish(draftId, { publishAt })
				} else {
					await api.actions.publish(draftId)
				}
				const updated = await api.actions.get(draftId)
				onSubmit?.(updated)
			} else {
				// No draft yet — create and publish immediately
				const action: NewAction = {
					type: 'POST',
					subType,
					content: postContent,
					attachments: buildPostAttachments(),
					audienceTag,
					visibility,
					publishAt,
					channel: roomChannel,
					hat: hatFor(audienceTag)
				}
				const res = await api.actions.create(action)
				if (publishAt) {
					// Exists as a scheduled post from here on: a retry must not create another
					if (isCurrent()) {
						draftIdRef.current = res.id
						draftAudienceRef.current = audienceTag
					}
					await api.actions.publish(res.id, { publishAt })
					const updated = await api.actions.get(res.id)
					onSubmit?.(updated)
				} else {
					onSubmit?.(res)
				}
			}

			if (isCurrent()) closeForm()
		} catch (e) {
			console.error('Failed to publish post', e)
			toast.error(t('Failed to publish post'))
			if (isCurrent()) queue.resume()
		} finally {
			lock.release()
		}
	}

	function resetForm() {
		queue.reset()
		setContent('')
		setScheduleDate(undefined)
		setShowSchedule(false)
		setAttachedDoc(undefined)
		setChannel(defaultChannel)
		saveStatusRef.current?.setStatus(undefined)
		draftIdRef.current = undefined
		draftAudienceRef.current = undefined
		imageUpload.reset()
	}

	function captureEditorSelection() {
		const sel = window.getSelection()
		if (sel && sel.rangeCount > 0 && editorRef.current?.contains(sel.anchorNode)) {
			savedRangeRef.current = sel.getRangeAt(0).cloneRange()
		} else {
			savedRangeRef.current = null
		}
	}

	function handleEmojiSelect(emoji: { native: string }) {
		const editor = editorRef.current
		if (!editor) return

		editor.focus()

		const range = savedRangeRef.current
		if (range) {
			const sel = window.getSelection()
			if (sel) {
				sel.removeAllRanges()
				sel.addRange(range)
			}
		}

		editHandle.current?.insert(emoji.native)
		savedRangeRef.current = null
		setEmojiPickerOpen(false)
		// The popover hands focus back to its trigger on close; the caret belongs in the editor
		requestAnimationFrame(() => editor.focus())
	}

	if (!open || !auth?.idTag) return null

	const isDisabled =
		imageUpload.attachmentType === 'video' ||
		imageUpload.attachmentType === 'document' ||
		imageUpload.isUploading ||
		!!attachedDoc

	const isScheduled = !!scheduleDate

	return (
		<>
			{/* What was captured on Send stays exactly what is on screen */}
			<Panel className={className} inert={busy === 'submit'}>
				<VBox gap={2}>
					<HBox gap={2} align="center">
						{audiencePicker && (
							<AudienceSelector
								target={audienceTarget}
								ownRepostIds={ownRepostIds}
								onChange={setAudienceTarget}
							/>
						)}
						<VisibilitySelector value={visibility} onChange={setVisibility} />
						{!isQuote && roomTenant && (
							<RoomPicker
								tenant={roomTenant}
								rooms={rooms}
								value={roomChannel}
								onChange={setChannel}
							/>
						)}
						<Spacer />
						{!isQuote && (draft || hasContent) && (
							<Button
								variant="link"
								onClick={handleDeleteDraft}
								loading={busy === 'delete'}
								disabled={!!busy}
								aria-label={
									isEditingScheduled
										? t('Delete scheduled post')
										: t('Delete draft')
								}
							>
								<IcDelete />
							</Button>
						)}
						<Button
							variant="link"
							onClick={handleClose}
							loading={busy === 'close'}
							disabled={!!busy}
							aria-label={t('Close')}
						>
							<IcClose />
						</Button>
					</HBox>
					{!roomChannel && (
						<Text size="sm" emphasis="muted">
							{postAudienceSummary(t, audienceTarget, visibility)}
						</Text>
					)}
					<HatComposeStrip audienceTag={audienceTarget.idTag} />
					{draft && (
						<Text size="sm" color={isEditingScheduled ? 'primary' : 'warning'}>
							<IconText icon={isEditingScheduled ? <IcSchedule /> : <IcSave />}>
								{isEditingScheduled
									? t('Editing scheduled post')
									: t('Editing draft')}
							</IconText>
						</Text>
					)}
					<RichTextInput
						ref={editorRef}
						editRef={editHandle}
						value={content}
						onChange={setContent}
						onSubmit={doSubmit}
						minRows={4}
						aria-label={t('Post')}
						actions={
							<>
								<SaveStatusIndicator
									ref={saveStatusRef}
									isEditingScheduled={isEditingScheduled}
								/>
								{isScheduled ? (
									<Tooltip
										content={
											imageUpload.isUploading
												? t('Wait for upload to finish')
												: isEditingScheduled
													? t('Update schedule')
													: t('Schedule post')
										}
									>
										<Button
											color="primary"
											size="sm"
											onClick={doSubmit}
											loading={busy === 'submit'}
											disabled={!!busy || imageUpload.isUploading}
										>
											<IcSchedule />
											{isEditingScheduled
												? t('Update schedule')
												: t('Schedule')}
										</Button>
									</Tooltip>
								) : isQuote ? (
									<Button
										color="primary"
										size="sm"
										onClick={doSubmit}
										loading={busy === 'submit'}
										disabled={!!busy}
									>
										<IcRepost />
										{content.trim() ? t('Post quote') : t('Repost')}
									</Button>
								) : (
									<Button
										variant="link"
										color="primary"
										onClick={doSubmit}
										loading={busy === 'submit'}
										disabled={!!busy || imageUpload.isUploading}
										aria-label={
											imageUpload.isUploading
												? t('Wait for upload to finish')
												: t('Post')
										}
									>
										<IcSend />
									</Button>
								)}
							</>
						}
					/>
					{roomSuggestions.length > 0 && (
						<HBox gap={1} wrap>
							{roomSuggestions.map((r) => (
								<Button
									key={r.name}
									size="sm"
									onClick={() => {
										if (roomTenant) setChannel(makeChannel(roomTenant, r.name))
										setContent('')
									}}
								>
									~{r.title || r.name}
								</Button>
							))}
						</HBox>
					)}
					{isQuote && quotedAction && (
						<EmbeddedPostCard
							subjectAction={quotedAction}
							width={480}
							className="m-1"
						/>
					)}
					{attachedDoc ? (
						// A post is one thing or the other: the attached document
						// takes the place of the media strip.
						<HBox gap={1} align="start">
							<LiveDocCard docRef={attachedDoc} collapsedOnly className="flex-fill" />
							<Button
								variant="link"
								onClick={() => setAttachedDoc(undefined)}
								aria-label={t('Remove document')}
							>
								<IcClose />
							</Button>
						</HBox>
					) : (
						<AttachmentPreview
							attachmentIds={imageUpload.attachmentIds}
							idTag={auth.idTag}
							onRemove={imageUpload.removeAttachment}
						/>
					)}
					{showAccessNotice && (
						<HBox gap={2} align="center">
							<Text size="sm" color="warning">
								{t('This document is visible to fewer people than the post.')}
							</Text>
							<Button variant="link" size="sm" onClick={widenDocument}>
								{t('Let people who see this post read it')}
							</Button>
							<Button
								variant="link"
								onClick={() => setNoticeDismissed(true)}
								aria-label={t('Dismiss')}
							>
								<IcClose />
							</Button>
						</HBox>
					)}
					{imageUpload.isUploading && !imageUpload.attachment && (
						<HBox gap={2} align="center" className="p-1">
							{imageUpload.uploadProgress === undefined ? (
								<Progress indeterminate className="flex-fill" />
							) : (
								<Progress
									value={imageUpload.uploadProgress}
									className="flex-fill"
								/>
							)}
							<Text size="sm">
								{imageUpload.uploadProgress !== undefined
									? `${imageUpload.uploadProgress}%`
									: t('Uploading...')}
							</Text>
						</HBox>
					)}
					{showSchedule && (
						<>
							<Divider />
							<SchedulePicker value={scheduleDate} onChange={setScheduleDate} />
						</>
					)}
					<Divider />
					{isQuote && (
						<Text size="sm" emphasis="muted">
							{t("Attachments aren't supported on reposts")}
						</Text>
					)}
					{handDoc && (
						<HBox gap={2} align="center">
							<Text size="sm" className="flex-fill">
								<IconText icon={<IcHand />}>
									{t('{{name}} in hand', { name: handDoc.label })}
								</IconText>
							</Text>
							<Button variant="link" size="sm" onClick={attachHandDoc}>
								{t('Attach')}
							</Button>
						</HBox>
					)}
					<HBox gap={1} wrap>
						<Button
							variant="ghost"
							size="sm"
							disabled={process.env.NODE_ENV === 'production' || isQuote}
						>
							<IcPoll />
							{t('Poll')}
						</Button>
						<Button
							variant="ghost"
							size="sm"
							disabled={process.env.NODE_ENV === 'production' || isQuote}
						>
							<IcEvent />
							{t('Event')}
						</Button>
						<Button
							variant="ghost"
							size="sm"
							disabled={isQuote}
							pressed={showSchedule}
							onClick={() => setShowSchedule(!showSchedule)}
						>
							<IcSchedule />
							{t('Schedule')}
							{!showSchedule && scheduleDate && (
								<Badge dot color="primary" aria-label={t('Scheduled')} />
							)}
						</Button>
						<Spacer />
						<HBox gap={1}>
							<Popover
								placement="top-end"
								open={emojiPickerOpen}
								onOpenChange={setEmojiPickerOpen}
								trigger={
									<Button
										variant="ghost"
										size="sm"
										aria-label={t('Emoji')}
										onPointerDown={captureEditorSelection}
									>
										<IcEmoji />
									</Button>
								}
							>
								<Picker
									data={data}
									onEmojiSelect={handleEmojiSelect}
									locale={i18n.language}
								/>
							</Popover>
							<Button
								variant="ghost"
								size="sm"
								disabled={isDisabled || isQuote}
								aria-label={t('Add image')}
								onClick={filePicker.open}
							>
								<IcImage />
							</Button>
							<Button
								variant="ghost"
								size="sm"
								disabled={isDisabled || isQuote}
								aria-label={t('Take photo')}
								onClick={cameraPicker.open}
							>
								<IcCamera />
							</Button>
							<Button
								variant="ghost"
								size="sm"
								disabled={
									imageUpload.attachmentType !== undefined ||
									imageUpload.isUploading ||
									isQuote ||
									!!attachedDoc
								}
								aria-label={t('Add video')}
								onClick={videoPicker.open}
							>
								<IcVideo />
							</Button>
							<Button
								variant="ghost"
								size="sm"
								disabled={
									imageUpload.attachmentType !== undefined ||
									imageUpload.isUploading ||
									isQuote ||
									!!attachedDoc
								}
								aria-label={t('Share a document')}
								onClick={attachDocument}
							>
								<IcDocument />
							</Button>
						</HBox>
					</HBox>
					{filePicker.input}
					{cameraPicker.input}
					{videoPicker.input}
				</VBox>
			</Panel>
			{imageUpload.isPreparing && !imageUpload.attachment && (
				<HBox gap={2} align="center" className="p-2">
					<Progress indeterminate className="flex-fill" />
					<Text size="sm">{t('Preparing image...')}</Text>
				</HBox>
			)}
			{imageUpload.attachment && (
				<ImageUpload
					src={imageUpload.attachment}
					aspects={['', '4:1', '3:1', '2:1', '16:9', '3:2', '1:1']}
					onSubmit={imageUpload.uploadAttachment}
					onCancel={() => {
						imageUpload.cancelCrop()
						imageUpload.clearUploadError()
					}}
					onAbort={imageUpload.abortUpload}
					onRetry={imageUpload.retryUpload}
					isUploading={imageUpload.isUploading}
					uploadProgress={imageUpload.uploadProgress}
					uploadError={imageUpload.uploadError}
					allowXd
				/>
			)}
		</>
	)
}

// vim: ts=4
