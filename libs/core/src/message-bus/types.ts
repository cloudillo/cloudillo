// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Message Bus Type Definitions
 *
 * This module defines all message types for inter-frame communication
 * between shell, apps, and service worker. All messages are validated
 * at runtime using @symbion/runtype.
 */

import * as T from '@symbion/runtype'

import { tFileVisibility } from '../api-types.js'
import { MAX_RENDER_PAGES, MAX_RENDER_SVG_SIZE } from '../render-limits.js'

// Protocol version - increment on breaking changes
export const PROTOCOL_VERSION = 2

// ============================================
// BASE ENVELOPE
// ============================================

/**
 * Base envelope that all messages must have
 */
export const tMessageEnvelope = T.struct({
	cloudillo: T.trueValue,
	v: T.literal(PROTOCOL_VERSION),
	type: T.string
})
export type MessageEnvelope = T.TypeOf<typeof tMessageEnvelope>

/**
 * How an embedded source is booted. Absent = `'view'`.
 * `'pick-view'`: the document picker hosts the source read-only with free navigation,
 * and the source reports its live selection as a view.
 * `'migrate'`: the shell opens the document headless; the app runs its on-open migration as a
 * full writer and answers `embed:migrate.res`.
 */
export const tEmbedMode = T.literal('view', 'render', 'pick-view', 'migrate')
export type EmbedMode = T.TypeOf<typeof tEmbedMode>

/** The document's host did not answer, or uses another app version */
export const tEmbedReadOnlyReason = T.literal('host-unknown', 'host-version')
export type EmbedReadOnlyReason = T.TypeOf<typeof tEmbedReadOnlyReason>

/** Build a message runtype with the shared envelope preamble. */
/** Equivalent of `T.struct`'s required/optional key split, for message fields. */
// biome-ignore lint/suspicious/noExplicitAny: runtype types are invariant under tsgo's strict variance; `unknown` rejects NumberType etc.
type MsgPayload<P extends Record<string, T.Type<any>>> = {
	[K in keyof P as undefined extends T.TypeOf<P[K]> ? never : K]: T.TypeOf<P[K]>
} & {
	[K in keyof P as undefined extends T.TypeOf<P[K]> ? K : never]?: T.TypeOf<P[K]>
}

/** Build a message runtype with the shared envelope preamble. */
// biome-ignore lint/suspicious/noExplicitAny: runtype types are invariant under tsgo's strict variance; `unknown` rejects NumberType etc.
function msg<T extends string, P extends Record<string, T.Type<any>>>(
	type: T,
	fields: P
): T.Type<{ cloudillo: true; v: typeof PROTOCOL_VERSION; type: T } & MsgPayload<P>> {
	return T.struct({
		cloudillo: T.trueValue,
		v: T.literal(PROTOCOL_VERSION),
		type: T.literal(type),
		...fields
	}) as unknown as T.Type<
		{ cloudillo: true; v: typeof PROTOCOL_VERSION; type: T } & MsgPayload<P>
	>
}

/**
 * Stamped by `setupEmbedRelay` on every message it forwards up from a nested
 * embed, and by nothing else.
 *
 * The relay reposts from the HOST app's window, so the shell sees the host as
 * the sender and resolves everything connection-scoped — resId, appName, token —
 * against the HOST's connection. This flag is the only thing distinguishing "the
 * app asked" from "something embedded inside the app asked"; handlers that must
 * not act on an embed's behalf check it (see `doc:rename.req` in the shell). The
 * relay sets it unconditionally after copying the child's message, so a child can
 * neither forge nor clear it.
 *
 * Spread into every `app>shell` struct the relay may forward: `T.struct` rejects
 * unknown fields, so an unlisted type would have its stamped message dropped
 * whole rather than merely unstamped.
 *
 * `relayedFrom` is stamped alongside: the child's `_embed:<nonce>` key, read from the
 * iframe `src` the host set, so the shell can tell which of the host's embeds asked.
 */
export const tRelayed = { relayed: T.optional(T.boolean), relayedFrom: T.optional(T.string) }

// ============================================
// MESSAGE DIRECTIONS
// ============================================

export type MessageDirection = 'app>shell' | 'shell>app' | 'shell>sw' | 'sw>shell'

// ============================================
// MESSAGE CATEGORIES
// ============================================

export type MessageCategory =
	'auth' | 'storage' | 'settings' | 'sw' | 'nav' | 'ui' | 'crdt' | 'sensor'

// ============================================
// AUTH MESSAGES
// ============================================

/**
 * App requests initialization from shell
 * Direction: app -> shell
 */
export const tAuthInitReq = msg('auth:init.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		appName: T.string,
		resId: T.optional(T.string) // Resource ID from URL hash
	})
})
export type AuthInitReq = T.TypeOf<typeof tAuthInitReq>

/**
 * Shell responds with initialization data
 * Direction: shell -> app
 */
export const tAuthInitRes = msg('auth:init.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(
		T.struct({
			idTag: T.optional(T.string),
			/**
			 * Whether a real user is signed in to the shell. `idTag` alone cannot
			 * say: for a share-link guest it falls back to the context/owner tag,
			 * so a guest trusting it would publish the OWNER's identity as its own.
			 */
			authenticated: T.optional(T.boolean),
			tnId: T.optional(T.id),
			roles: T.optional(T.array(T.string)),
			theme: T.string,
			darkMode: T.optional(T.boolean),
			/** Manifest glyphs and placeholders, so an iframe can draw other apps' icons */
			appVisuals: T.optional(T.nullable(T.unknown)),
			/**
			 * OpalUI `--color-neutral` seed for the active context; the shell always sends it,
			 * absent only from an older shell → app keeps its own
			 */
			neutral: T.optional(T.string),
			language: T.optional(T.string),
			token: T.optional(T.string),
			// Open: a newer shell may add a level; the app treats 'unknown' as read-only
			access: T.optional(T.literal('read', 'comment', 'write').catch('unknown')),
			tokenLifetime: T.optional(T.number),
			displayName: T.optional(T.string),
			navState: T.optional(T.string),
			ancestors: T.optional(T.array(T.string)),
			params: T.optional(T.string),
			// Open: an unknown mode boots as a plain (non-embedded) app
			mode: T.optional(tEmbedMode.catch('unknown')),
			/** Migrate mode: convert even if the document is in use */
			migrateForce: T.optional(T.boolean)
		})
	),
	error: T.optional(T.string)
})
export type AuthInitRes = T.TypeOf<typeof tAuthInitRes>

/**
 * App requests token refresh
 * Direction: app -> shell
 */
export const tAuthTokenRefreshReq = msg('auth:token.refresh.req', {
	...tRelayed,
	id: T.number
})
export type AuthTokenRefreshReq = T.TypeOf<typeof tAuthTokenRefreshReq>

/**
 * Shell responds with new token
 * Direction: shell -> app
 */
export const tAuthTokenRefreshRes = msg('auth:token.refresh.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(
		T.struct({
			token: T.string,
			tokenLifetime: T.optional(T.number)
		})
	),
	error: T.optional(T.string)
})
export type AuthTokenRefreshRes = T.TypeOf<typeof tAuthTokenRefreshRes>

/**
 * App requests a READ-only token for its own document (`file:<fileId>:R`), e.g. to
 * hand to a Presentation API receiver. Never relayed for embeds; share-link guests
 * are refused (their token cannot be narrowed).
 * Direction: app -> shell
 */
export const tAuthTokenReadReq = msg('auth:token.read.req', {
	id: T.number
})
export type AuthTokenReadReq = T.TypeOf<typeof tAuthTokenReadReq>

/**
 * Shell responds with the read-only token
 * Direction: shell -> app
 */
export const tAuthTokenReadRes = msg('auth:token.read.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(
		T.struct({
			token: T.string,
			tokenLifetime: T.optional(T.number)
		})
	),
	error: T.optional(T.string)
})
export type AuthTokenReadRes = T.TypeOf<typeof tAuthTokenReadRes>

/**
 * Shell proactively pushes token update to app
 * Direction: shell -> app (notification, no response expected)
 */
export const tAuthTokenPush = msg('auth:token.push', {
	payload: T.struct({
		token: T.string,
		tokenLifetime: T.optional(T.number)
	})
})
export type AuthTokenPush = T.TypeOf<typeof tAuthTokenPush>

/**
 * Shell proactively pushes initialization data to app
 * Direction: shell -> app (notification, no response expected)
 *
 * Used when shell initializes app before app requests init.
 */
export const tAuthInitPush = msg('auth:init.push', {
	payload: T.struct({
		idTag: T.optional(T.string),
		/** See `tAuthInitRes` — a guest's `idTag` is the owner's, this is not. */
		authenticated: T.optional(T.boolean),
		tnId: T.optional(T.id),
		roles: T.optional(T.array(T.string)),
		theme: T.string,
		darkMode: T.optional(T.boolean),
		/** Manifest glyphs and placeholders, so an iframe can draw other apps' icons */
		appVisuals: T.optional(T.nullable(T.unknown)),
		/**
		 * OpalUI `--color-neutral` seed for the active context; the shell always sends it,
		 * absent only from an older shell → app keeps its own
		 */
		neutral: T.optional(T.string),
		language: T.optional(T.string),
		token: T.optional(T.string),
		access: T.optional(T.literal('read', 'comment', 'write').catch('unknown')),
		tokenLifetime: T.optional(T.number),
		displayName: T.optional(T.string),
		navState: T.optional(T.string),
		ancestors: T.optional(T.array(T.string)),
		params: T.optional(T.string)
	})
})
export type AuthInitPush = T.TypeOf<typeof tAuthInitPush>

// ============================================
// APP LIFECYCLE MESSAGES
// ============================================

/**
 * Loading stage for app ready notification
 */
export const tAppReadyStage = T.literal('auth', 'synced', 'ready')
export type AppReadyStage = T.TypeOf<typeof tAppReadyStage>

/**
 * App notifies shell it has reached a loading stage
 * Direction: app -> shell (notification, no response expected)
 *
 * Used to inform shell about app loading progress so it can
 * hide loading indicators at the right time.
 *
 * Stages:
 * - 'auth': App has received and processed auth data
 * - 'synced': CRDT/data sync is complete
 * - 'ready': App is fully interactive (default if no stage specified)
 */
export const tAppReadyNotify = msg('app:ready.notify', {
	...tRelayed,
	payload: T.struct({
		stage: T.optional(tAppReadyStage)
	})
})
export type AppReadyNotify = T.TypeOf<typeof tAppReadyNotify>

/**
 * App notifies shell of an error (e.g., CRDT connection failure)
 * Direction: app -> shell (notification, no response expected)
 *
 * Used to inform the shell that a critical error occurred so it can
 * display an error UI overlay instead of showing an empty document.
 */
export const tAppErrorNotify = msg('app:error.notify', {
	...tRelayed,
	payload: T.struct({
		code: T.number,
		message: T.string
	})
})
export type AppErrorNotify = T.TypeOf<typeof tAppErrorNotify>

/**
 * App pushes its current document title (and dirty flag) to the shell
 * Direction: app -> shell (notification, no response expected)
 *
 * Lets an app refine the breadcrumb title shown in the shell header beyond
 * the file name the shell pre-fetches. `dirty` marks unsaved changes so the
 * shell can show a leading `*` on the document segment.
 */
export const tAppTitlePush = msg('app:title.push', {
	payload: T.struct({
		// Omit `title` to keep the shell's prefetched file name and only update
		// the dirty flag; provide it to override the displayed title.
		title: T.optional(T.string),
		dirty: T.optional(T.boolean)
	})
})
export type AppTitlePush = T.TypeOf<typeof tAppTitlePush>

// ============================================
// STORAGE MESSAGES
// ============================================

/**
 * Storage operation types
 */
export const tStorageOp = T.literal('get', 'set', 'delete', 'list', 'clear', 'quota')
export type StorageOp = T.TypeOf<typeof tStorageOp>

/**
 * App requests storage operation
 * Direction: app -> shell
 */
export const tStorageOpReq = msg('storage:op.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		op: tStorageOp,
		ns: T.string,
		key: T.optional(T.string),
		value: T.optional(T.unknown),
		prefix: T.optional(T.string)
	})
})
export type StorageOpReq = T.TypeOf<typeof tStorageOpReq>

/**
 * Shell responds to storage operation
 * Direction: shell -> app
 */
export const tStorageOpRes = msg('storage:op.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(T.unknown),
	error: T.optional(T.string)
})
export type StorageOpRes = T.TypeOf<typeof tStorageOpRes>

// ============================================
// MEDIA PICKER MESSAGES
// ============================================

/**
 * Cropping aspect ratio presets
 */
export const tCropAspect = T.literal('16:9', '4:3', '3:2', '1:1', 'circle', 'free')
export type CropAspect = T.TypeOf<typeof tCropAspect>

/**
 * App requests media picker from shell
 * Direction: app -> shell
 */
export const tMediaPickReq = msg('media:pick.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		// Session ID for correlating ACK and result (generated by app)
		sessionId: T.string,
		// Filter by media type (MIME pattern: 'image/*', 'video/*', 'audio/*', 'application/pdf')
		mediaType: T.optional(T.string),
		// Explicit visibility level for comparison
		documentVisibility: T.optional(tFileVisibility),
		// Alternatively, fetch visibility from this file ID
		documentFileId: T.optional(T.string),
		// Site sources: only Public files may be picked at all. The picker disables
		// everything else and offers "Make public" instead of "Grant document access" —
		// a share grants the document, and a published page's reader is anonymous.
		requirePublic: T.optional(T.boolean),
		// Enable image cropping (images only)
		enableCrop: T.optional(T.boolean),
		// Allowed crop aspect ratios
		cropAspects: T.optional(T.array(tCropAspect)),
		// Dialog title override
		title: T.optional(T.string)
	})
})
export type MediaPickReq = T.TypeOf<typeof tMediaPickReq>

/**
 * Shell acknowledges media picker request (dialog is opening)
 * Direction: shell -> app
 *
 * This is sent immediately when the picker starts opening.
 * The actual result comes later via media:pick.result push.
 */
export const tMediaPickAck = msg('media:pick.ack', {
	replyTo: T.number,
	ok: T.boolean,
	// Optional session ID for correlating with result
	data: T.optional(
		T.struct({
			sessionId: T.string
		})
	),
	error: T.optional(T.string)
})
export type MediaPickAck = T.TypeOf<typeof tMediaPickAck>

/**
 * Shell pushes media picker result to app
 * Direction: shell -> app (notification, no response expected)
 *
 * Sent when user completes selection or cancels the picker.
 * This is a push notification, not a response, so there's no timeout.
 */
export const tMediaPickResultPush = msg('media:pick.result', {
	payload: T.struct({
		// Session ID to correlate with the original request
		sessionId: T.string,
		// Whether user selected something (false = cancelled)
		selected: T.boolean,
		// Selection data (only present if selected = true)
		fileId: T.optional(T.string),
		fileName: T.optional(T.string),
		contentType: T.optional(T.string),
		// Image dimensions [width, height] (for images only)
		dim: T.optional(T.tuple(T.number, T.number)),
		// Visibility of selected media
		visibility: T.optional(tFileVisibility),
		// Whether user acknowledged visibility warning
		visibilityAcknowledged: T.optional(T.boolean),
		// Cropped variant ID if cropping was applied
		croppedVariantId: T.optional(T.string)
	})
})
export type MediaPickResultPush = T.TypeOf<typeof tMediaPickResultPush>

/**
 * Shell pushes file ID resolution to app
 * Direction: shell -> app (notification, no response expected)
 *
 * Sent when a temp file ID (e.g., @123) is resolved to its final
 * content-addressed ID (e.g., f1~abc123...) after variant processing.
 */
export const tMediaFileResolvedPush = msg('media:file.resolved', {
	payload: T.struct({
		// The temporary file ID (e.g., @123)
		tempId: T.string,
		// The final content-addressed file ID (e.g., f1~abc123...)
		finalId: T.string
	})
})
export type MediaFileResolvedPush = T.TypeOf<typeof tMediaFileResolvedPush>

// ============================================
// DOCUMENT PICKER MESSAGES
// ============================================

/**
 * App requests document picker from shell
 * Direction: app -> shell
 */
export const tDocPickReq = msg('doc:pick.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		sessionId: T.string,
		fileType: T.optional(T.string),
		contentType: T.optional(T.string),
		sourceFileId: T.optional(T.string),
		// Site sources: only Public documents may be embedded — see tMediaPickReq
		requirePublic: T.optional(T.boolean),
		title: T.optional(T.string),
		// Change view: open the picker straight on this already-linked file, at `nav`
		fileId: T.optional(T.string),
		nav: T.optional(T.string.maxLength(1024))
	})
})
export type DocPickReq = T.TypeOf<typeof tDocPickReq>

/**
 * Shell acknowledges document picker request (dialog is opening)
 * Direction: shell -> app
 */
export const tDocPickAck = msg('doc:pick.ack', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(
		T.struct({
			sessionId: T.string
		})
	),
	error: T.optional(T.string)
})
export type DocPickAck = T.TypeOf<typeof tDocPickAck>

/**
 * Shell pushes document picker result to app
 * Direction: shell -> app (notification, no response expected)
 */
export const tDocPickResultPush = msg('doc:pick.result', {
	payload: T.struct({
		sessionId: T.string,
		selected: T.boolean,
		fileId: T.optional(T.string),
		fileName: T.optional(T.string),
		contentType: T.optional(T.string),
		fileType: T.optional(T.string),
		appId: T.optional(T.string),
		nav: T.optional(T.string.maxLength(1024))
	})
})
export type DocPickResultPush = T.TypeOf<typeof tDocPickResultPush>

/**
 * App asks the shell to turn a pasted `cl:` ref into an embed target. The shell
 * resolves it, shows the permission disclosure and grants the file-link share
 * (same path as doc:pick). Waits on the user, so the app uses a long timeout.
 * Direction: app -> shell
 */
export const tDocLinkReq = msg('doc:link.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		ref: T.string,
		sourceFileId: T.string
	})
})
export type DocLinkReq = T.TypeOf<typeof tDocLinkReq>

/**
 * Shell responds to a link request; `ok` with no data means the user cancelled
 * Direction: shell -> app
 */
export const tDocLinkRes = msg('doc:link.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(
		T.struct({
			fileId: T.string,
			contentType: T.string,
			appId: T.optional(T.string),
			fileName: T.string,
			nav: T.optional(T.string)
		})
	),
	error: T.optional(T.string)
})
export type DocLinkRes = T.TypeOf<typeof tDocLinkRes>

/**
 * App asks the shell to set the file-link share that lets its own document
 * (`sourceFileId`) open the embedded `targetFileId` with `access`. Used by an
 * embed's "Allow editing" toggle.
 * Direction: app -> shell
 */
export const tDocGrantReq = msg('doc:grant.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		targetFileId: T.string,
		sourceFileId: T.string,
		access: T.literal('read', 'write')
	})
})
export type DocGrantReq = T.TypeOf<typeof tDocGrantReq>

/**
 * Shell responds to a grant request
 * Direction: shell -> app
 */
export const tDocGrantRes = msg('doc:grant.res', {
	replyTo: T.number,
	ok: T.boolean,
	error: T.optional(T.string)
})
export type DocGrantRes = T.TypeOf<typeof tDocGrantRes>

/**
 * App asks the shell to open a document (an embed's "Open source"). `ref` is a
 * `cl:<appId>/<owner>:<fileId>[?nav=…]` doc ref; anything else is ignored.
 * Direction: app -> shell
 */
export const tDocOpenPush = msg('doc:open.push', {
	payload: T.struct({
		ref: T.string
	})
})
export type DocOpenPush = T.TypeOf<typeof tDocOpenPush>

/**
 * App asks the shell to open a person's profile or a DM with them (person card
 * actions). Fire-and-forget; gated by the shell like `doc:open.push`.
 * Direction: app -> shell
 */
export const tPersonOpenPush = msg('person:open.push', {
	payload: T.struct({
		idTag: T.string,
		target: T.literal('profile', 'messages')
	})
})
export type PersonOpenPush = T.TypeOf<typeof tPersonOpenPush>

// ============================================
// DOCUMENT INFO MESSAGES
// ============================================

/** The tenant owning a document's content. */
export const tDocOwner = T.struct({
	idTag: T.string,
	name: T.optional(T.string),
	profilePic: T.optional(T.string),
	type: T.optional(T.literal('person', 'community'))
})
export type DocOwner = T.TypeOf<typeof tDocOwner>

/**
 * Everything an app needs to name and attribute the document it is showing.
 *
 * Resolved by the shell, never by the app: a sandboxed app holds exactly one
 * token for exactly one node, while a pinned or placed foreign-owned document
 * has a row on the viewing context's node *and* an origin on the owner's node.
 *
 * Deliberately narrow — add a field back together with the UI that renders it,
 * not before.
 */
export const tDocInfo = T.struct({
	/** '<ownerTag>:<fileId>' — lets the app discard a stale push after navigation. */
	resId: T.string,
	fileId: T.string,
	state: T.literal('loading', 'ready', 'unavailable'),
	fileName: T.optional(T.string),
	/** The tenant owning the CONTENT — differs from the serving context for pinned/placed docs. */
	owner: T.optional(tDocOwner),
	/** true → the content owner is not the viewer, so the owner chip is shown. NOT a provenance
	 *  signal: a community's own document is served by the context it belongs to and still sets
	 *  this. Apps must not infer `FileView.upstream` from it. */
	isCrossOwner: T.boolean,
	canRename: T.boolean,
	/** The viewer may share this document to their feed: a signed-in identity plus write access
	 *  to a local row that ORIGINATES here. Deliberately not the `canRename` rule — rename is
	 *  record authority and reaches a mirrored copy, while a post is a claim about what the
	 *  audience can reach, and a mirror is a link the author cannot widen. False for a
	 *  share-link guest. Optional so a DocInfo from an older shell still decodes; every shell
	 *  producer sets it explicitly. */
	canPost: T.optional(T.boolean),
	/** The viewer may convert this document by swap, which needs more than write access. Absent:
	 *  the shell cannot tell, or is older; the server decides then. */
	canConvert: T.optional(T.boolean),
	/** Approximate size in bytes, measured some time after an edit. Absent: not known. */
	size: T.optional(T.number)
})
export type DocInfo = T.TypeOf<typeof tDocInfo>

/**
 * App requests document info from shell
 * Direction: app -> shell
 */
export const tDocInfoReq = msg('doc:info.req', {
	...tRelayed,
	id: T.number
})
export type DocInfoReq = T.TypeOf<typeof tDocInfoReq>

/**
 * Shell responds with document info
 * Direction: shell -> app
 */
export const tDocInfoRes = msg('doc:info.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(tDocInfo),
	error: T.optional(T.string)
})
export type DocInfoRes = T.TypeOf<typeof tDocInfoRes>

/**
 * Shell pushes document info to app
 * Direction: shell -> app (notification, no response expected)
 *
 * Sent unprompted on resolve and on every subsequent change (rename, pin,
 * access change), so an app never has to poll.
 */
export const tDocInfoPush = msg('doc:info.push', {
	payload: tDocInfo
})
export type DocInfoPush = T.TypeOf<typeof tDocInfoPush>

/**
 * App requests a rename of the document it is showing
 * Direction: app -> shell
 *
 * Deliberately carries NO fileId: the shell derives the target from the
 * connection's resId, so an app cannot aim a rename at another file. Do not add
 * one — `__tests__/message-bus/docinfo.test.ts` guards this.
 */
export const tDocRenameReq = msg('doc:rename.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		fileName: T.string
	})
})
export type DocRenameReq = T.TypeOf<typeof tDocRenameReq>

/**
 * Shell responds to a rename request
 * Direction: shell -> app
 */
export const tDocRenameRes = msg('doc:rename.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(
		T.struct({
			fileName: T.string
		})
	),
	error: T.optional(T.string)
})
export type DocRenameRes = T.TypeOf<typeof tDocRenameRes>

// Deliberately no `profile:get` message pair: apps resolve collaborator profiles
// themselves, straight from the DOCUMENT's node, via `api.profiles.getBatch()`
// (shape: `PublicProfile` in `api-types.ts`). A shell round-trip could only ever
// answer from the VIEWER's own mirror, which does not know a stranger.

// ============================================
// THEME MESSAGES
// ============================================

/**
 * Shell pushes a live theme change to all initialized apps
 * Direction: shell -> app (notification, no response expected)
 */
export const tThemeUpdate = msg('theme:update', {
	payload: T.struct({
		/** Theme name; optional so older shells still decode */
		theme: T.optional(T.string),
		darkMode: T.boolean,
		/** See `tAuthInitRes` */
		neutral: T.optional(T.string),
		/** UI language; optional so older shells still decode */
		language: T.optional(T.string)
	})
})
export type ThemeUpdate = T.TypeOf<typeof tThemeUpdate>

// ============================================
// EMBED MESSAGES
// ============================================

/**
 * App requests to open an embedded document
 * Direction: app -> shell
 */
export const tEmbedOpenReq = msg('embed:open.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		targetFileId: T.string,
		targetContentType: T.string,
		sourceFileId: T.string,
		access: T.optional(T.literal('read', 'comment', 'write')),
		navState: T.optional(T.string),
		params: T.optional(T.string),
		ancestors: T.optional(T.array(T.string)),
		mode: T.optional(tEmbedMode)
	})
})
export type EmbedOpenReq = T.TypeOf<typeof tEmbedOpenReq>

export const tEmbedViewKind = T.literal('fixed', 'reflow')
export type EmbedViewKind = T.TypeOf<typeof tEmbedViewKind>

export const tEmbedSizing = T.literal('fit-width', 'actual', 'box')
export type EmbedSizing = T.TypeOf<typeof tEmbedSizing>

/**
 * Embedded app reports the view it shows and that view's natural size
 * Direction: app -> shell (notification, relayed up to the host)
 *
 * `natural.w` of a reflow view is the width it was measured at.
 */
export const tEmbedViewReport = msg('embed:view.report', {
	...tRelayed,
	payload: T.struct({
		nav: T.optional(T.string.maxLength(1024)),
		viewId: T.optional(T.string.maxLength(1024)),
		named: T.optional(T.boolean),
		kind: tEmbedViewKind,
		// Bounds (`MAX_NATURAL` in `embed-view.ts`) are checked only by `T.validateSync`
		natural: T.struct({
			w: T.number.between(0, 20000),
			h: T.number.between(0, 20000)
		}),
		title: T.optional(T.string.maxLength(256)),
		a11yLabel: T.optional(T.string.maxLength(256)),
		drifted: T.optional(T.boolean),
		missing: T.optional(T.boolean)
	})
})
export type EmbedViewReport = T.TypeOf<typeof tEmbedViewReport>
export type EmbedViewReportPayload = EmbedViewReport['payload']

/**
 * Host tells the embedded app how its frame is sized and the scale to render at
 * Direction: shell -> app (notification). Sent only when the host's inputs change,
 * never in response to a report.
 */
export const tEmbedViewLayout = msg('embed:view.layout', {
	// Bounds are checked only by `T.validateSync` (the app-bus `embed:view.layout` handler)
	payload: T.struct({
		sizing: tEmbedSizing,
		availW: T.number.between(0, 20000),
		availH: T.optional(T.number.between(0, 20000)),
		scale: T.number.between(0.05, 20),
		textScale: T.optional(T.number.between(0.05, 20)),
		interactive: T.boolean
	})
})
export type EmbedViewLayout = T.TypeOf<typeof tEmbedViewLayout>
export type EmbedViewLayoutPayload = EmbedViewLayout['payload']

/**
 * Host tells the embedded app to show a view (opaque `nav`; absent = default view)
 * Direction: shell -> app (notification)
 */
export const tEmbedViewSet = msg('embed:view.set', {
	payload: T.struct({
		nav: T.optional(T.string)
	})
})
export type EmbedViewSet = T.TypeOf<typeof tEmbedViewSet>

/**
 * Embedded app asks its host to leave interact mode (Esc nobody else handled)
 * Direction: app -> host app (notification, consumed by the host's relay, never forwarded)
 */
export const tEmbedViewExit = msg('embed:view.exit', {
	payload: T.struct({})
})
export type EmbedViewExit = T.TypeOf<typeof tEmbedViewExit>

/**
 * Embedded app tells its host whether it, or an embed in it, holds edits that exist nowhere else
 * Direction: app -> host app (notification, consumed by the host's relay, never forwarded)
 */
export const tEmbedUnsavedNotify = msg('embed:unsaved.notify', {
	payload: T.struct({
		unsaved: T.boolean
	})
})
export type EmbedUnsavedNotify = T.TypeOf<typeof tEmbedUnsavedNotify>

/**
 * A host app tore down an embed's relay: the shell may drop that embed's stored token
 * Direction: app -> shell (notification; relayed upward from nested hosts)
 */
export const tEmbedCloseNotify = msg('embed:close.notify', {
	...tRelayed,
	payload: T.struct({
		/** The embed's `_embed:<nonce>` key */
		key: T.string
	})
})
export type EmbedCloseNotify = T.TypeOf<typeof tEmbedCloseNotify>

/**
 * Host asks an embed booted in `mode: 'render'` for a static SVG of a view
 * Direction: shell -> app (notification; sent by the host's relay)
 *
 * `page` is in CSS px at 96 dpi; without it the source returns one SVG at the view's
 * natural size. `deadline` is epoch ms.
 */
export const tEmbedRenderReq = msg('embed:render.req', {
	payload: T.struct({
		reqId: T.string.maxLength(64),
		nav: T.optional(T.string.maxLength(1024)),
		page: T.optional(
			T.struct({
				w: T.number.between(1, 20000),
				h: T.number.between(1, 20000),
				repeatHead: T.optional(T.boolean)
			})
		),
		deadline: T.number
	})
})
export type EmbedRenderReq = T.TypeOf<typeof tEmbedRenderReq>
export type EmbedRenderReqPayload = EmbedRenderReq['payload']

/**
 * Render-mode embed answers `embed:render.req`: one SVG string per page
 * Direction: app -> host app (notification, consumed by the host's relay, never forwarded)
 */
export const tEmbedRenderRes = msg('embed:render.res', {
	payload: T.struct({
		reqId: T.string.maxLength(64),
		ok: T.boolean,
		pages: T.optional(
			T.array(T.string.maxLength(MAX_RENDER_SVG_SIZE)).maxLength(MAX_RENDER_PAGES)
		),
		natural: T.optional(
			T.struct({
				w: T.number.between(0, 20000),
				h: T.number.between(0, 20000)
			})
		),
		error: T.optional(T.string.maxLength(1024))
	})
})
export type EmbedRenderRes = T.TypeOf<typeof tEmbedRenderRes>
export type EmbedRenderResPayload = EmbedRenderRes['payload']

/** `embed:migrate.res` limits: warning lines, and characters in each */
export const MAX_MIGRATE_WARNINGS = 20
export const MAX_MIGRATE_WARNING_LENGTH = 200

/**
 * Migrate-mode embed is done: the migrated document is stored on the server, or the migration has
 * failed. There is no request message; the app starts on its own once synced.
 * Direction: app -> shell (notification)
 */
export const tEmbedMigrateRes = msg('embed:migrate.res', {
	payload: T.struct({
		ok: T.boolean,
		/** Stamped `m.schema`, read back after the migration */
		schema: T.optional(T.number),
		error: T.optional(T.string.maxLength(1024)),
		/** Failed because somebody else has the document open; a forced run may succeed */
		inUse: T.optional(T.boolean),
		/** Failed because the document was replaced meanwhile; retry in a fresh frame */
		replaced: T.optional(T.boolean),
		/** What the conversion could not carry over */
		warnings: T.optional(
			T.array(T.string.maxLength(MAX_MIGRATE_WARNING_LENGTH)).maxLength(MAX_MIGRATE_WARNINGS)
		)
	})
})
export type EmbedMigrateRes = T.TypeOf<typeof tEmbedMigrateRes>
export type EmbedMigrateResPayload = EmbedMigrateRes['payload']

/** `embed:open.res` errors for an embed that would nest too deep or contain itself */
export const EMBED_ERR_DEPTH = 'Embed depth limit exceeded'
export const EMBED_ERR_CYCLE = 'Circular embed detected'
/** `embed:open.res` error for a `requiresTrusted` target the shell cannot frame trusted */
export const EMBED_ERR_TRUST = 'App needs trusted mode'

/**
 * Shell responds with embed URL and nonce for token isolation
 * Direction: shell -> app
 */
export const tEmbedOpenRes = msg('embed:open.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(
		T.struct({
			embedUrl: T.string,
			nonce: T.string,
			resId: T.optional(T.string),
			// The shell framed a trusted (bundled) app: use `appSandbox(trusted)`
			trusted: T.optional(T.boolean),
			// Write access was asked for and refused by the shell: the host's app version is not
			// known yet, or differs from ours
			readOnlyReason: T.optional(tEmbedReadOnlyReason)
		})
	),
	error: T.optional(T.string)
})
export type EmbedOpenRes = T.TypeOf<typeof tEmbedOpenRes>

/**
 * Shell responds with selected media (DEPRECATED - kept for backwards compatibility)
 * Direction: shell -> app
 *
 * @deprecated Use media:pick.ack + media:pick.result pattern instead.
 * This response type had a fixed timeout which caused issues with
 * user-interactive dialogs. The new pattern separates the "dialog opened"
 * acknowledgment from the "user made a choice" result.
 */
export const tMediaPickRes = msg('media:pick.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(
		T.struct({
			fileId: T.string,
			fileName: T.string,
			contentType: T.string,
			// Visibility of selected media
			visibility: T.optional(tFileVisibility),
			// Whether user acknowledged visibility warning
			visibilityAcknowledged: T.optional(T.boolean),
			// Cropped variant ID if cropping was applied
			croppedVariantId: T.optional(T.string)
		})
	),
	error: T.optional(T.string)
})
export type MediaPickRes = T.TypeOf<typeof tMediaPickRes>

// ============================================
// SETTINGS MESSAGES
// ============================================

/**
 * App requests to get a setting value
 * Direction: app -> shell
 */
export const tSettingsGetReq = msg('settings:get.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		key: T.string
	})
})
export type SettingsGetReq = T.TypeOf<typeof tSettingsGetReq>

/**
 * Shell responds with setting value
 * Direction: shell -> app
 */
export const tSettingsGetRes = msg('settings:get.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(T.unknown),
	error: T.optional(T.string)
})
export type SettingsGetRes = T.TypeOf<typeof tSettingsGetRes>

/**
 * App requests to set a setting value
 * Direction: app -> shell
 */
export const tSettingsSetReq = msg('settings:set.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		key: T.string,
		value: T.unknown
	})
})
export type SettingsSetReq = T.TypeOf<typeof tSettingsSetReq>

/**
 * Shell responds to set operation
 * Direction: shell -> app
 */
export const tSettingsSetRes = msg('settings:set.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(T.unknown),
	error: T.optional(T.string)
})
export type SettingsSetRes = T.TypeOf<typeof tSettingsSetRes>

/**
 * App requests to list settings with optional prefix filter
 * Direction: app -> shell
 */
export const tSettingsListReq = msg('settings:list.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		prefix: T.optional(T.string)
	})
})
export type SettingsListReq = T.TypeOf<typeof tSettingsListReq>

/**
 * Shell responds with list of settings
 * Direction: shell -> app
 */
export const tSettingsListRes = msg('settings:list.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(
		T.array(
			T.struct({
				key: T.string,
				value: T.unknown
			})
		)
	),
	error: T.optional(T.string)
})
export type SettingsListRes = T.TypeOf<typeof tSettingsListRes>

// ============================================
// CRDT MESSAGES
// ============================================

/**
 * App requests a reusable clientId for a Yjs document
 * Direction: app -> shell
 *
 * The shell manages a pool of clientIds in IndexedDB and uses
 * Web Locks to ensure no two tabs use the same clientId for the
 * same document simultaneously.
 */
export const tCrdtClientIdReq = msg('crdt:clientid.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		docId: T.string
	})
})
export type CrdtClientIdReq = T.TypeOf<typeof tCrdtClientIdReq>

/**
 * Shell responds with a reusable clientId
 * Direction: shell -> app
 */
export const tCrdtClientIdRes = msg('crdt:clientid.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(
		T.struct({
			clientId: T.number
		})
	),
	error: T.optional(T.string)
})
export type CrdtClientIdRes = T.TypeOf<typeof tCrdtClientIdRes>

/**
 * App appends a CRDT update to the cache + updates the clock
 * Direction: app -> shell
 */
export const tCrdtCacheAppendReq = msg('crdt:cache.append.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		docId: T.string,
		update: T.unknown, // Uint8Array (structured clone)
		clientId: T.number,
		clock: T.number,
		/** Of apps that send no `mark`: the edit was made without a connection */
		offline: T.optional(T.boolean),
		/** Own edit, unsynced until `crdt:cache.confirm.req` names this `<epoch>:sent:<own id>` */
		mark: T.optional(T.string),
		/** Epoch (`m.epoch`) of the caller's document; absent = `none` */
		epoch: T.optional(T.string)
	})
})
export type CrdtCacheAppendReq = T.TypeOf<typeof tCrdtCacheAppendReq>

/**
 * App reads the cached state for a document
 * Direction: app -> shell
 */
export const tCrdtCacheReadReq = msg('crdt:cache.read.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		docId: T.string,
		/** Return the cache of this epoch; absent = of the one a cold open reads */
		epoch: T.optional(T.string)
	})
})
export type CrdtCacheReadReq = T.TypeOf<typeof tCrdtCacheReadReq>

/**
 * The answer to a read: an array, as older apps expect, with properties that `postMessage` keeps.
 * `dirty`: the cache holds edits the server may not have. `marks`: what to confirm once the server
 * has these updates; empty when some could not be read. An older shell sends neither.
 * `refused`: this app may not use the cache, so it should not try; the other two are missing then.
 */
export type CrdtCacheData = Uint8Array[] & {
	dirty?: boolean
	marks?: string[]
	refused?: boolean
}

/**
 * App compacts the cache for a document
 * Direction: app -> shell
 */
export const tCrdtCacheCompactReq = msg('crdt:cache.compact.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		docId: T.string,
		state: T.unknown, // Uint8Array (structured clone)
		/** Of apps that know no marks: clear the flag that `offline` appends have set */
		clearDirty: T.optional(T.boolean),
		/** Epoch (`m.epoch`) of the caller's document; absent = `none` */
		epoch: T.optional(T.string),
		/** The first compact after this tab's server sync: a cold open reads this epoch from now on */
		synced: T.optional(T.boolean)
	})
})
export type CrdtCacheCompactReq = T.TypeOf<typeof tCrdtCacheCompactReq>

/**
 * App drops the cache of a replaced document
 * Direction: app -> shell
 */
export const tCrdtCacheDropReq = msg('crdt:cache.drop.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		docId: T.string,
		/** The caller's own old epoch, the only one dropped; absent = `none` */
		epoch: T.optional(T.string)
	})
})
export type CrdtCacheDropReq = T.TypeOf<typeof tCrdtCacheDropReq>

/**
 * The server has the edits with these marks
 * Direction: app -> shell
 */
export const tCrdtCacheConfirmReq = msg('crdt:cache.confirm.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		docId: T.string,
		/** Appended by this app, or got from a read */
		marks: T.array(T.string)
	})
})
export type CrdtCacheConfirmReq = T.TypeOf<typeof tCrdtCacheConfirmReq>

/**
 * Generic CRDT cache response
 * Direction: shell -> app
 */
export const tCrdtCacheRes = msg('crdt:cache.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(T.unknown),
	error: T.optional(T.string)
})
export type CrdtCacheRes = T.TypeOf<typeof tCrdtCacheRes>

// ============================================
// SENSOR MESSAGES
// ============================================

/**
 * App requests to subscribe/unsubscribe to compass heading updates
 * Direction: app -> shell
 */
export const tSensorCompassSub = msg('sensor:compass.sub', {
	id: T.number,
	payload: T.struct({
		/** true = subscribe, false = unsubscribe */
		enabled: T.boolean
	})
})
export type SensorCompassSub = T.TypeOf<typeof tSensorCompassSub>

/**
 * Shell responds to compass subscription request
 * Direction: shell -> app
 */
export const tSensorCompassSubRes = msg('sensor:compass.sub.res', {
	replyTo: T.number,
	ok: T.boolean,
	error: T.optional(T.string)
})
export type SensorCompassSubRes = T.TypeOf<typeof tSensorCompassSubRes>

/**
 * Shell pushes compass heading to subscribed app
 * Direction: shell -> app (notification, no response expected)
 */
export const tSensorCompassPush = msg('sensor:compass.push', {
	payload: T.struct({
		/** Compass heading in degrees (0=N, 90=E, 180=S, 270=W) */
		heading: T.number,
		/** Whether the heading is from an absolute sensor */
		absolute: T.boolean
	})
})
export type SensorCompassPush = T.TypeOf<typeof tSensorCompassPush>

// ============================================
// CAMERA CAPTURE MESSAGES
// ============================================

/**
 * App requests camera capture from shell
 * Direction: app -> shell
 */
export const tCameraCaptureReq = msg('camera:capture.req', {
	id: T.number,
	payload: T.struct({
		sessionId: T.string,
		facing: T.optional(T.literal('user', 'environment')),
		maxResolution: T.optional(T.number)
	})
})
export type CameraCaptureReq = T.TypeOf<typeof tCameraCaptureReq>

/**
 * Shell acknowledges camera capture request (camera is opening)
 * Direction: shell -> app
 */
export const tCameraCaptureAck = msg('camera:capture.ack', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(
		T.struct({
			sessionId: T.string
		})
	),
	error: T.optional(T.string)
})
export type CameraCaptureAck = T.TypeOf<typeof tCameraCaptureAck>

/**
 * Shell pushes camera capture result to app
 * Direction: shell -> app (notification, no response expected)
 */
export const tCameraCaptureResultPush = msg('camera:capture.result', {
	payload: T.struct({
		sessionId: T.string,
		captured: T.boolean,
		imageData: T.optional(T.string),
		width: T.optional(T.number),
		height: T.optional(T.number)
	})
})
export type CameraCaptureResultPush = T.TypeOf<typeof tCameraCaptureResultPush>

// ============================================
// CAMERA PREVIEW MESSAGES
// ============================================

/**
 * App requests to start receiving preview frames from the active camera
 * Direction: app -> shell (notification, no response expected)
 */
export const tCameraPreviewStart = msg('camera:preview.start', {
	payload: T.struct({
		sessionId: T.string,
		width: T.optional(T.number),
		height: T.optional(T.number),
		fps: T.optional(T.number)
	})
})
export type CameraPreviewStart = T.TypeOf<typeof tCameraPreviewStart>

/**
 * App requests to stop receiving preview frames
 * Direction: app -> shell (notification, no response expected)
 */
export const tCameraPreviewStop = msg('camera:preview.stop', {
	payload: T.struct({
		sessionId: T.string
	})
})
export type CameraPreviewStop = T.TypeOf<typeof tCameraPreviewStop>

/**
 * Shell pushes a low-res preview frame to the app
 * Direction: shell -> app (notification, no response expected)
 */
export const tCameraPreviewFrame = msg('camera:preview.frame', {
	payload: T.struct({
		sessionId: T.string,
		seq: T.number,
		imageData: T.string,
		width: T.number,
		height: T.number
	})
})
export type CameraPreviewFrame = T.TypeOf<typeof tCameraPreviewFrame>

/**
 * Overlay shape item for rendering on camera preview
 */
export const tOverlayItem = T.struct({
	type: T.literal('polygon', 'polyline', 'rect', 'circle', 'text'),
	points: T.optional(T.array(T.tuple(T.number, T.number))),
	stroke: T.optional(T.string),
	strokeWidth: T.optional(T.number),
	fill: T.optional(T.string),
	confidence: T.optional(T.number)
})
export type OverlayItem = T.TypeOf<typeof tOverlayItem>

/**
 * App sends overlay shapes to render on camera preview
 * Direction: app -> shell (notification, no response expected)
 */
export const tCameraOverlayUpdate = msg('camera:overlay.update', {
	payload: T.struct({
		sessionId: T.string,
		frameSeq: T.number,
		overlays: T.array(tOverlayItem)
	})
})
export type CameraOverlayUpdate = T.TypeOf<typeof tCameraOverlayUpdate>

// ============================================
// SHARE LINK CREATION MESSAGES
// ============================================

/**
 * App requests to create a share link
 * Direction: app -> shell
 *
 * Uses ACK + push pattern (same as media:pick):
 * 1. App sends request, shell sends ACK (dialog opening)
 * 2. User confirms in shell dialog, shell sends result push
 */
export const tShareCreateReq = msg('share:create.req', {
	id: T.number,
	payload: T.struct({
		sessionId: T.string,
		accessLevel: T.optional(T.literal('read', 'comment', 'write')),
		description: T.optional(T.string),
		expiresAt: T.optional(T.number),
		count: T.optional(T.number),
		params: T.optional(T.string),
		reuse: T.optional(T.boolean)
	})
})
export type ShareCreateReq = T.TypeOf<typeof tShareCreateReq>

/**
 * Shell acknowledges share link creation dialog is opening
 * Direction: shell -> app
 */
export const tShareCreateAck = msg('share:create.ack', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(
		T.struct({
			sessionId: T.string
		})
	),
	error: T.optional(T.string)
})
export type ShareCreateAck = T.TypeOf<typeof tShareCreateAck>

/**
 * Shell pushes share link creation result
 * Direction: shell -> app (notification, no response expected)
 */
export const tShareCreateResultPush = msg('share:create.result', {
	payload: T.struct({
		sessionId: T.string,
		created: T.boolean,
		refId: T.optional(T.string),
		url: T.optional(T.string),
		error: T.optional(T.string)
	})
})
export type ShareCreateResultPush = T.TypeOf<typeof tShareCreateResultPush>

// ============================================
// SITE PUBLISH MESSAGES
// ============================================

/**
 * App hands the shell a finished site container to upload and commit
 * Direction: app -> shell
 *
 * The app owns the document format and the RTDB connection, so it builds the
 * container; its token is scoped `file:<fileId>` and cannot create a file or
 * write the site record, so the shell and the backend own the commit.
 *
 * Plain request/response rather than the ACK + push pattern `share:create` uses:
 * there is no dialog to open, only a wait. The wait can be long — an upload plus
 * a server-side commit — so the caller overrides the 10s default timeout.
 */
export const tSitePublishReq = msg('site:publish.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		// The container zip. `T.unknown` because a Blob survives the structured
		// clone unexamined, the same way `crdt:cache.append.req` carries a
		// Uint8Array. There is no encoding layer on this bus.
		blob: T.unknown, // Blob (structured clone)
		// The Notillo document the container was built from. The backend keys the
		// `site_doc` row on it.
		docFileId: T.string
	})
})
export type SitePublishReq = T.TypeOf<typeof tSitePublishReq>

/**
 * Shell reports the outcome of a publish
 * Direction: shell -> app
 */
export const tSitePublishRes = msg('site:publish.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(
		T.struct({
			// The managed file the container was uploaded as.
			containerFileId: T.string
		})
	),
	error: T.optional(T.string)
})
export type SitePublishRes = T.TypeOf<typeof tSitePublishRes>

/**
 * App asks where its document is mounted on the site
 * Direction: app -> shell
 *
 * A container bakes absolute site paths at build time, so the publisher must know
 * its own mount path *before* it builds. It cannot read it: the mount
 * table is `/api/site`, which is `require_leader`, and the app's token is scoped
 * `file:<fileId>`. So the shell answers, from the same site config the settings
 * page edits.
 *
 * A separate round trip rather than a field on `site:publish.res`, because the
 * answer is needed before the build and the publish response arrives after it.
 * The publish dialog reads it too, to tell the author where their links will
 * point.
 */
export const tSiteMountReq = msg('site:mount.req', {
	...tRelayed,
	id: T.number,
	payload: T.struct({
		// Checked against the connection's own `resId`, exactly as in
		// `site:publish.req` — an app may only ask about the document it was
		// opened on.
		docFileId: T.string
	})
})
export type SiteMountReq = T.TypeOf<typeof tSiteMountReq>

/**
 * Shell reports the document's configured mount path
 * Direction: shell -> app
 */
export const tSiteMountRes = msg('site:mount.res', {
	replyTo: T.number,
	ok: T.boolean,
	data: T.optional(
		T.struct({
			// The **configured** path (`site_doc.mount_path`), not the one the
			// live container was built for. Publishing is what makes the two
			// agree, and this call is the first half of that.
			mountPath: T.string,
			// `false` when the document has no mount row at all. `mountPath` is
			// then the default `/`, which is what publishing it would claim.
			mounted: T.boolean
		})
	),
	error: T.optional(T.string)
})
export type SiteMountRes = T.TypeOf<typeof tSiteMountRes>

// ============================================
// IMPORT MESSAGES
// ============================================

/**
 * Shell pushes import data to app after CRDT sync
 * Direction: shell -> app (notification, no response expected)
 *
 * Sent when a document was created via file import/conversion.
 * The app should parse the data and populate the CRDT document.
 * Data is base64-encoded since postMessage can't transfer
 * ArrayBuffer to opaque-origin iframes.
 */
export const tImportDataPush = msg('import:data.push', {
	payload: T.struct({
		sourceMimeType: T.string,
		fileName: T.string,
		data: T.string
	})
})
export type ImportDataPush = T.TypeOf<typeof tImportDataPush>

/**
 * App notifies shell that import is complete
 * Direction: app -> shell (notification, no response expected)
 */
export const tImportCompleteNotify = msg('import:complete.notify', {
	payload: T.struct({
		success: T.boolean,
		error: T.optional(T.string)
	})
})
export type ImportCompleteNotify = T.TypeOf<typeof tImportCompleteNotify>

// ============================================
// FEED POST MESSAGES
// ============================================

/**
 * App asks the shell to share the document it is showing as a feed post
 * Direction: app -> shell
 *
 * Plain request/response rather than the ACK + push pattern `share:create` uses:
 * fulfilling this navigates the shell to the feed, which unmounts the requesting
 * iframe — there would be nobody left to receive a push.
 *
 * Deliberately carries NO fileId: the shell derives the document from the
 * connection's resId, the same rule `doc:rename.req` states. And deliberately no
 * `...tRelayed`, as `share:create.req`, so an embedded document cannot post on
 * its host's behalf.
 */
export const tFeedPostReq = msg('feed:post.req', {
	id: T.number
})
export type FeedPostReq = T.TypeOf<typeof tFeedPostReq>

/**
 * Shell reports whether the composer was opened
 * Direction: shell -> app
 */
export const tFeedPostRes = msg('feed:post.res', {
	replyTo: T.number,
	ok: T.boolean,
	error: T.optional(T.string)
})
export type FeedPostRes = T.TypeOf<typeof tFeedPostRes>

// ============================================
// UNION OF ALL MESSAGES
// ============================================

/**
 * Union of all message types for validation
 */
export const tCloudilloMessage = T.taggedUnion('type')({
	// Auth messages
	'auth:init.req': tAuthInitReq,
	'auth:init.res': tAuthInitRes,
	'auth:init.push': tAuthInitPush,
	'auth:token.refresh.req': tAuthTokenRefreshReq,
	'auth:token.refresh.res': tAuthTokenRefreshRes,
	'auth:token.read.req': tAuthTokenReadReq,
	'auth:token.read.res': tAuthTokenReadRes,
	'auth:token.push': tAuthTokenPush,

	// App lifecycle messages
	'app:ready.notify': tAppReadyNotify,
	'app:error.notify': tAppErrorNotify,
	'app:title.push': tAppTitlePush,

	// Storage messages
	'storage:op.req': tStorageOpReq,
	'storage:op.res': tStorageOpRes,

	// Media picker messages
	'media:pick.req': tMediaPickReq,
	'media:pick.ack': tMediaPickAck,
	'media:pick.result': tMediaPickResultPush,
	'media:pick.res': tMediaPickRes, // Deprecated
	'media:file.resolved': tMediaFileResolvedPush,

	// Document picker messages
	'doc:pick.req': tDocPickReq,
	'doc:pick.ack': tDocPickAck,
	'doc:pick.result': tDocPickResultPush,
	'doc:link.req': tDocLinkReq,
	'doc:link.res': tDocLinkRes,
	'doc:grant.req': tDocGrantReq,
	'doc:grant.res': tDocGrantRes,
	'doc:open.push': tDocOpenPush,
	'person:open.push': tPersonOpenPush,

	// Document info messages
	'doc:info.req': tDocInfoReq,
	'doc:info.res': tDocInfoRes,
	'doc:info.push': tDocInfoPush,
	'doc:rename.req': tDocRenameReq,
	'doc:rename.res': tDocRenameRes,

	// Theme messages
	'theme:update': tThemeUpdate,

	// Embed messages
	'embed:open.req': tEmbedOpenReq,
	'embed:open.res': tEmbedOpenRes,
	'embed:view.report': tEmbedViewReport,
	'embed:view.layout': tEmbedViewLayout,
	'embed:view.set': tEmbedViewSet,
	'embed:view.exit': tEmbedViewExit,
	'embed:unsaved.notify': tEmbedUnsavedNotify,
	'embed:close.notify': tEmbedCloseNotify,
	'embed:render.req': tEmbedRenderReq,
	'embed:render.res': tEmbedRenderRes,
	'embed:migrate.res': tEmbedMigrateRes,

	// Settings messages
	'settings:get.req': tSettingsGetReq,
	'settings:get.res': tSettingsGetRes,
	'settings:set.req': tSettingsSetReq,
	'settings:set.res': tSettingsSetRes,
	'settings:list.req': tSettingsListReq,
	'settings:list.res': tSettingsListRes,

	// CRDT messages
	'crdt:clientid.req': tCrdtClientIdReq,
	'crdt:clientid.res': tCrdtClientIdRes,
	'crdt:cache.append.req': tCrdtCacheAppendReq,
	'crdt:cache.read.req': tCrdtCacheReadReq,
	'crdt:cache.compact.req': tCrdtCacheCompactReq,
	'crdt:cache.drop.req': tCrdtCacheDropReq,
	'crdt:cache.confirm.req': tCrdtCacheConfirmReq,
	'crdt:cache.res': tCrdtCacheRes,

	// Sensor messages
	'sensor:compass.sub': tSensorCompassSub,
	'sensor:compass.sub.res': tSensorCompassSubRes,
	'sensor:compass.push': tSensorCompassPush,

	// Camera capture messages
	'camera:capture.req': tCameraCaptureReq,
	'camera:capture.ack': tCameraCaptureAck,
	'camera:capture.result': tCameraCaptureResultPush,

	// Camera preview messages
	'camera:preview.start': tCameraPreviewStart,
	'camera:preview.stop': tCameraPreviewStop,
	'camera:preview.frame': tCameraPreviewFrame,
	'camera:overlay.update': tCameraOverlayUpdate,

	// Share link creation messages
	'share:create.req': tShareCreateReq,
	'share:create.ack': tShareCreateAck,
	'share:create.result': tShareCreateResultPush,

	// Site publish messages
	'site:publish.req': tSitePublishReq,
	'site:publish.res': tSitePublishRes,
	'site:mount.req': tSiteMountReq,
	'site:mount.res': tSiteMountRes,

	// Feed post messages
	'feed:post.req': tFeedPostReq,
	'feed:post.res': tFeedPostRes,

	// Import messages
	'import:data.push': tImportDataPush,
	'import:complete.notify': tImportCompleteNotify
})
export type CloudilloMessage = T.TypeOf<typeof tCloudilloMessage>

/**
 * All valid message type strings
 */
export type MessageType = CloudilloMessage['type']

// ============================================
// HELPER TYPES
// ============================================

/**
 * Extract request message types (those with id field)
 */
export type RequestMessage = Extract<CloudilloMessage, { id: number }>
export type RequestType = RequestMessage['type']

/**
 * Extract response message types (those with replyTo field)
 */
export type ResponseMessage = Extract<CloudilloMessage, { replyTo: number }>
export type ResponseType = ResponseMessage['type']

/**
 * Extract notification message types (those with payload but no id/replyTo)
 */
export type NotifyMessage = Exclude<CloudilloMessage, RequestMessage | ResponseMessage>
export type NotifyType = NotifyMessage['type']

/**
 * Request type -> the type of the message that answers it.
 *
 * Must NOT extend `Partial<Record<RequestType, ResponseType>>`: that would put
 * every request type into `keyof` and turn an unmapped one into
 * `ResponseType | undefined` instead of {@link ResponseFor}'s `never`.
 */
interface ResponseForMap {
	'auth:init.req': 'auth:init.res'
	'auth:token.refresh.req': 'auth:token.refresh.res'
	'auth:token.read.req': 'auth:token.read.res'
	'storage:op.req': 'storage:op.res'
	'media:pick.req': 'media:pick.ack'
	'doc:pick.req': 'doc:pick.ack'
	'doc:link.req': 'doc:link.res'
	'doc:grant.req': 'doc:grant.res'
	'doc:info.req': 'doc:info.res'
	'doc:rename.req': 'doc:rename.res'
	'embed:open.req': 'embed:open.res'
	'settings:get.req': 'settings:get.res'
	'settings:set.req': 'settings:set.res'
	'settings:list.req': 'settings:list.res'
	'crdt:clientid.req': 'crdt:clientid.res'
	'sensor:compass.sub': 'sensor:compass.sub.res'
	'camera:capture.req': 'camera:capture.ack'
	'share:create.req': 'share:create.ack'
	'sw:apikey.get.req': 'sw:apikey.get.res'
}

/**
 * Message type to response type mapping
 */
export type ResponseFor<T extends RequestType> = T extends keyof ResponseForMap
	? ResponseForMap[T]
	: never

/**
 * Extract the data type from a response message
 */
export type ResponseData<T extends ResponseType> =
	Extract<CloudilloMessage, { type: T }> extends { data?: infer D } ? D : never

// vim: ts=4
