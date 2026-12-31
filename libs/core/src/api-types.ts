// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	type BadgeLevel,
	type BadgeSlot,
	type CommunityRole,
	isBadge,
	tIsoTime
} from '@cloudillo/types'
import * as T from '@symbion/runtype'

// ============================================================================
// ERROR TYPES
// ============================================================================

/**
 * API error response
 */
export const tApiError = T.struct({
	error: T.struct({
		code: T.string,
		message: T.string
	})
})
export type ApiError = T.TypeOf<typeof tApiError>

// Import types from @cloudillo/types
// Re-export shared types (wire contract) from @cloudillo/types
export * from '@cloudillo/types'

// Import types used locally by the validators below
import {
	type ActionFlags,
	type ActionVisibility,
	type ProfileTrust,
	tActionView,
	tProfile,
	tReaderState
} from '@cloudillo/types'

// ============================================================================
// SHARED ENUMS
// ============================================================================

// File visibility words (FileView, PATCH /files/{id}). Read sites `.catch('unknown')`: an unknown
// word displays as Direct and `visibilityRank()` gives it -1.
export const tFileVisibility = T.literal(
	'public',
	'verified',
	'followers',
	'connected',
	'subscribed',
	'direct'
)
export type FileVisibility = T.TypeOf<typeof tFileVisibility>

// ============================================================================
// AUTH ENDPOINTS
// ============================================================================

// Request types (TypeScript interfaces only - compile-time validation)
/** Ask the server for a device API key along with the session (`LoginResult.apiKey`) */
export interface RememberRequest {
	remember?: boolean
	deviceName?: string
}

export interface LoginRequest extends RememberRequest {
	idTag: string
	password: string
}

export interface RegisterRequest {
	type: 'idp' | 'domain'
	idTag: string
	appDomain?: string
	email: string
	token: string
}

export interface RegisterVerifyRequest {
	type: 'ref' | 'idp' | 'domain'
	idTag: string
	appDomain?: string
	token: string
}

/**
 * Unified profile verification request (replaces RegisterVerifyRequest and VerifyCommunityRequest)
 * Used for both user registration and community creation verification
 */
export interface VerifyProfileRequest {
	type: 'ref' | 'idp' | 'domain'
	idTag: string
	appDomain?: string
	token?: string // Optional for community creation
}

export interface PasswordChangeRequest extends RememberRequest {
	currentPassword: string
	newPassword: string
}

export interface SetPasswordRequest extends RememberRequest {
	refId: string
	newPassword: string
}

export interface ForgotPasswordRequest {
	email: string
}

export interface OnboardingCompleteRequest {
	refId: string
}

// Response types (with runtype validators - runtime validation)
export const tLoginResult = T.struct({
	tnId: T.number,
	idTag: T.string,
	roles: T.optional(T.array(T.string)),
	token: T.string,
	name: T.string,
	profilePic: T.string,
	swEncryptionKey: T.optional(T.string),
	/** Plaintext device key; only when `remember` was asked for and the tenant allows it */
	apiKey: T.optional(T.string)
})
export type LoginResult = T.TypeOf<typeof tLoginResult>

// TOTP MFA (backend `cloudillo-auth` handler.rs `LoginRes`, totp.rs `MfaChallenge`)
export const tMfaRequired = T.struct({
	mfaRequired: T.literal(true),
	mfaToken: T.string
})
export type MfaRequired = T.TypeOf<typeof tMfaRequired>

/** Forced enrollment: `auth.mfa` is `required` and the user has no TOTP yet */
export const tMfaEnroll = T.struct({
	mfaEnroll: T.literal(true),
	mfaToken: T.string,
	secret: T.string,
	otpauthUri: T.string
})
export type MfaEnroll = T.TypeOf<typeof tMfaEnroll>

/** POST /auth/login: a session, or a TOTP step to finish via POST /auth/login/mfa */
export const tLoginResponse = T.union(tLoginResult, tMfaRequired, tMfaEnroll)
export type LoginResponse = T.TypeOf<typeof tLoginResponse>

export interface LoginMfaRequest extends RememberRequest {
	mfaToken: string
	code: string
}

export const tTotpMode = T.literal('off', 'optional', 'required')
export type TotpMode = T.TypeOf<typeof tTotpMode>

export const tTotpStatus = T.struct({
	mode: tTotpMode.catch('unknown'), // 'unknown' is treated as 'required' (cannot disable)
	enrolled: T.boolean
})
export type TotpStatus = T.TypeOf<typeof tTotpStatus>

export const tTotpEnrollResult = T.struct({
	secret: T.string,
	otpauthUri: T.string
})
export type TotpEnrollResult = T.TypeOf<typeof tTotpEnrollResult>

export const tAccessTokenResult = T.struct({
	token: T.string
})
export type AccessTokenResult = T.TypeOf<typeof tAccessTokenResult>

export const tProxyTokenResult = T.struct({
	token: T.string,
	roles: T.optional(T.array(T.string)),
	hat: T.optional(T.string), // Hat community the session was entered with (`?hat=` only)
	role: T.optional(T.string) // Local role the target mapped the hat to (`?hat=` only)
})
export type ProxyTokenResult = T.TypeOf<typeof tProxyTokenResult>

export const tIdTagResult = T.struct({
	idTag: T.string
})
export type IdTagResult = T.TypeOf<typeof tIdTagResult>

export const tGetVapidResult = T.struct({
	vapidPublicKey: T.string
})
export type GetVapidResult = T.TypeOf<typeof tGetVapidResult>

// Admin email test response. Backend (crates/cloudillo-admin/src/email.rs:126-159)
// only returns this on HTTP 200 with success: true; all failures return non-2xx
// ErrorResponse and flow through the standard error path. The `error` field on
// the Rust side is `#[skip_serializing_none]` and never set on success, so it
// is intentionally absent here.
export const tTestEmailResult = T.struct({
	success: T.literal(true),
	message: T.string
})
export type TestEmailResult = T.TypeOf<typeof tTestEmailResult>

// Structured SMTP failure diagnostic. Set on the ErrorResponse.details field
// for POST /admin/email/test failures (HTTP 503 SMTP_SEND_FAILED). Mirrors
// SmtpDiagnostic in cloudillo-rs/crates/cloudillo-email/src/sender.rs — only
// server-derived data (no host/port/tls_mode echo).
export const tSmtpDiagnostic = T.struct({
	category: T.literal('auth', 'connection', 'tls', 'transient', 'permanent', 'other').catch(
		'unknown'
	),
	message: T.string,
	smtpCode: T.optional(T.number),
	smtpResponse: T.optional(T.string),
	raw: T.string
})
export type SmtpDiagnostic = T.TypeOf<typeof tSmtpDiagnostic>

// Same variants as login: a session, or a TOTP step (backend `post_set_password`)
export const tSetPasswordResult = tLoginResponse
export type SetPasswordResult = T.TypeOf<typeof tSetPasswordResult>

export const tRegisterVerifyResult = T.struct({
	address: T.array(T.string),
	identityProviders: T.array(T.string),
	idTagError: T.optional(
		T.union(T.literal('invalid', 'used', 'nodns', 'address'), T.literal('')).catch('unknown')
	),
	appDomainError: T.optional(
		T.union(T.literal('invalid', 'used', 'nodns', 'address'), T.literal('')).catch('unknown')
	),
	apiAddress: T.optional(T.string),
	apiAddressType: T.optional(T.string),
	appAddress: T.optional(T.string),
	appAddressType: T.optional(T.string)
})
export type RegisterVerifyResult = T.TypeOf<typeof tRegisterVerifyResult>

// Registration result (201). The user must verify email and set a password before logging in.
export const tRegisterResult = T.struct({
	idTag: T.string
})
export type RegisterResult = T.TypeOf<typeof tRegisterResult>

/**
 * Unified profile verification result (replaces RegisterVerifyResult and CommunityVerifyResult)
 * Used for both user registration and community creation verification
 */
export const tVerifyProfileResult = T.struct({
	address: T.array(T.string),
	identityProviders: T.array(T.string),
	idTagError: T.optional(
		T.union(T.literal('invalid', 'used', 'nodns', 'address'), T.literal('')).catch('unknown')
	),
	appDomainError: T.optional(
		T.union(T.literal('invalid', 'used', 'nodns', 'address'), T.literal('')).catch('unknown')
	),
	apiAddress: T.optional(T.string),
	apiAddressType: T.optional(T.string),
	appAddress: T.optional(T.string),
	appAddressType: T.optional(T.string)
})
export type VerifyProfileResult = T.TypeOf<typeof tVerifyProfileResult>

// Identity Provider info (fetched from provider's /api/idp/info endpoint)
export const tIdpInfo = T.struct({
	domain: T.string,
	name: T.string,
	info: T.string,
	url: T.optional(T.string)
})
export type IdpInfo = T.TypeOf<typeof tIdpInfo>

// IDP Activation request/response
export const tIdpActivateRequest = T.struct({
	refId: T.string
})
export type IdpActivateRequest = T.TypeOf<typeof tIdpActivateRequest>

export const tIdpActivateResult = T.struct({
	idTag: T.string,
	status: T.string
})
export type IdpActivateResult = T.TypeOf<typeof tIdpActivateResult>

// Live IDP identity status pulled by the tenant home for the active tenant
// Returned by GET /api/me/idp-status
export const tIdpStatus = T.literal('pending', 'active', 'suspended')
export type IdpStatus = T.TypeOf<typeof tIdpStatus>

export const tIdpStatusResponse = T.struct({
	status: tIdpStatus,
	// Deletion deadline. Always present for status=pending; may be omitted by
	// the backend once the identity has activated and the value is no longer
	// load-bearing.
	expiresAt: T.optional(T.string),
	// Display name of the IDP, surfaced for the verify-idp UI. Carried on the
	// authenticated idp-status response (not /me) so the recovery email does
	// not leak to federation clients fetching the public profile.
	providerName: T.optional(T.string),
	// Recovery email captured at registration. Optional — communities don't
	// have a recovery email at all.
	email: T.optional(T.string),
	// When the tenant home advanced ui.onboarding to the next step in this same
	// request, the new value is echoed back so the client can release the gate
	// without an extra round-trip to /api/settings.
	onboarding: T.optional(T.nullable(T.string))
})
export type IdpStatusResponse = T.TypeOf<typeof tIdpStatusResponse>

// GET /api/me/storage, in bytes; 403 for callers who cannot create content in the active tenant
export const tStorageUsage = T.struct({
	used: T.number,
	quota: T.number,
	// Only for the owner and community leaders
	breakdown: T.optional(
		T.struct({
			files: T.number,
			documents: T.number,
			versions: T.number,
			trash: T.number
		})
	)
})
export type StorageUsage = T.TypeOf<typeof tStorageUsage>

// Returned by POST /api/me/idp/resend
export const tResendActivationResponse = T.struct({
	expiresAt: T.string
})
export type ResendActivationResponse = T.TypeOf<typeof tResendActivationResponse>

// ============================================================================
// IDP MANAGEMENT TYPES (for identity provider administrators)
// ============================================================================

// IDP Identity status
export const tIdpIdentityStatus = T.literal('pending', 'active', 'suspended')
export type IdpIdentityStatus = T.TypeOf<typeof tIdpIdentityStatus>

// IDP Identity address type
export const tIdpAddressType = T.literal('ipv4', 'ipv6', 'hostname')
export type IdpAddressType = T.TypeOf<typeof tIdpAddressType>

// IDP Identity
export const tIdpIdentity = T.struct({
	idTag: T.string,
	email: T.optional(T.string),
	registrarIdTag: T.string,
	ownerIdTag: T.optional(T.string),
	address: T.optional(T.string),
	addressUpdatedAt: T.optional(T.string),
	dyndns: T.boolean,
	status: tIdpIdentityStatus.catch('unknown'),
	createdAt: T.string,
	updatedAt: T.string,
	expiresAt: T.string,
	apiKey: T.optional(T.string)
})
export type IdpIdentity = T.TypeOf<typeof tIdpIdentity>

export const tIdpIdentityList = T.array(tIdpIdentity)
export type IdpIdentityList = T.TypeOf<typeof tIdpIdentityList>

// IDP API Key (list item - no plaintext key)
export const tIdpApiKey = T.struct({
	id: T.string,
	idTag: T.string,
	keyPrefix: T.string,
	name: T.optional(T.string),
	createdAt: T.string,
	lastUsedAt: T.optional(T.string),
	expiresAt: T.optional(T.string)
})
export type IdpApiKey = T.TypeOf<typeof tIdpApiKey>

export const tIdpApiKeyList = T.array(tIdpApiKey)
export type IdpApiKeyList = T.TypeOf<typeof tIdpApiKeyList>

// IDP API Key creation result (includes plaintext key shown only once)
export const tIdpCreateApiKeyResult = T.struct({
	apiKey: tIdpApiKey,
	plaintextKey: T.string
})
export type IdpCreateApiKeyResult = T.TypeOf<typeof tIdpCreateApiKeyResult>

// IDP Identity creation result is the same as IdpIdentity (apiKey field is included when created)
export const tIdpCreateIdentityResult = tIdpIdentity
export type IdpCreateIdentityResult = IdpIdentity

// Request types for IDP management
export interface CreateIdpIdentityRequest {
	idTag: string
	email?: string
	ownerIdTag?: string
	address?: string
	dyndns?: boolean
	sendActivationEmail?: boolean
	createApiKey?: boolean
	apiKeyName?: string
}

export interface CreateIdpApiKeyRequest {
	idTag: string
	name?: string
	expiresAt?: string // ISO
}

export interface ListIdpIdentitiesQuery {
	q?: string
	status?: string
	cursor?: string
	limit?: number
}

// ============================================================================
// WEBAUTHN ENDPOINTS
// ============================================================================

// WebAuthn credential info
export const tWebAuthnCredential = T.struct({
	credentialId: T.string,
	description: T.string
})
export type WebAuthnCredential = T.TypeOf<typeof tWebAuthnCredential>

export const tWebAuthnCredentialList = T.array(tWebAuthnCredential)
export type WebAuthnCredentialList = T.TypeOf<typeof tWebAuthnCredentialList>

// WebAuthn registration challenge response
export const tWebAuthnRegChallengeResult = T.struct({
	options: T.unknown, // CreationChallengeResponse from webauthn-rs
	token: T.string
})
export type WebAuthnRegChallengeResult = T.TypeOf<typeof tWebAuthnRegChallengeResult>

// WebAuthn login challenge response
export const tWebAuthnLoginChallengeResult = T.struct({
	options: T.unknown, // RequestChallengeResponse from webauthn-rs
	token: T.string
})
export type WebAuthnLoginChallengeResult = T.TypeOf<typeof tWebAuthnLoginChallengeResult>

// WebAuthn registration request
export interface WebAuthnRegisterRequest {
	token: string
	response: unknown // RegisterPublicKeyCredential
	description?: string
}

// WebAuthn login request
export interface WebAuthnLoginRequest extends RememberRequest {
	token: string
	response: unknown // PublicKeyCredential
}

/** Fresh re-authentication, required for unscoped API keys: password (+ TOTP code), or a
 *  passkey assertion from the login challenge */
export interface ReauthRequest {
	password?: string
	webauthn?: { token: string; response: unknown }
}

// ============================================================================
// SIGNING KEY ENDPOINTS
// ============================================================================

/**
 * Profile signing key. Known statuses: active (signs), verifyOnly, revoked.
 * A plain string so a future code from the server still decodes.
 */
export const tSigningKey = T.struct({
	keyId: T.string,
	status: T.string,
	createdAt: T.string, // ISO
	expiresAt: T.optional(T.string) // ISO
})
export type SigningKey = T.TypeOf<typeof tSigningKey>

export const tSigningKeyList = T.array(tSigningKey)

/** Key returned by rotate */
export const tAuthKey = T.struct({
	keyId: T.string,
	publicKey: T.string,
	expiresAt: T.optional(T.string)
})
export type AuthKey = T.TypeOf<typeof tAuthKey>

// ============================================================================
// DATA EXPORT ENDPOINTS
// ============================================================================

export const tExportStatus = T.struct({
	status: T.string, // 'pending' | 'ready' | 'failed'; open so a new server code still decodes
	createdAt: T.string, // ISO
	size: T.optional(T.number)
})
export type ExportStatus = T.TypeOf<typeof tExportStatus>

// ============================================================================
// API KEY ENDPOINTS
// ============================================================================

// API key list item
export const tApiKeyListItem = T.struct({
	id: T.string,
	keyPrefix: T.string,
	name: T.optional(T.string),
	scopes: T.optional(T.string),
	expiresAt: T.optional(tIsoTime),
	lastUsedAt: T.optional(tIsoTime),
	createdAt: tIsoTime,
	/** Member-bound keys: the leader the key acts as */
	sub: T.optional(T.string),
	/** 'user' | 'remember' | 'community' */
	kind: T.optional(T.string),
	/** The id_tag that minted the key (member and community keys) */
	createdBy: T.optional(T.string),
	/** Client IP of the last use (written at most once a minute) */
	lastUsedIp: T.optional(T.string),
	/** 'normal' | 'bulk' — the key's own rate bucket */
	rateTier: T.optional(T.string)
})
export type ApiKeyListItem = T.TypeOf<typeof tApiKeyListItem>

export const tApiKeyList = T.array(tApiKeyListItem)
export type ApiKeyList = T.TypeOf<typeof tApiKeyList>

// Create API key request
export interface CreateApiKeyRequest {
	name?: string
	scopes?: string
	expiresAt?: string // ISO
	rateTier?: ApiKeyRateTier
	reauth?: ReauthRequest
}

/** A key's rate bucket; 'bulk' is for indexers and sync (raising it counts as widening) */
export type ApiKeyRateTier = 'normal' | 'bulk'

// Create a community key (leader only): bound to the leader, or owned by the community
export interface CreateMemberApiKeyRequest {
	name?: string
	scopes: string
	expiresAt?: string // ISO; mandatory for owner 'community'
	owner?: 'member' | 'community'
	rateTier?: ApiKeyRateTier
}

// Update API key request (all fields optional; omitted = unchanged, null = clear)
export interface UpdateApiKeyRequest {
	name?: string | null
	scopes?: string | null
	expiresAt?: string | null // ISO
	rateTier?: ApiKeyRateTier
	reauth?: ReauthRequest
}

// Roll an API key's secret: same id, new secret, the old one dies at once
export interface RollApiKeyRequest {
	/** Required when the key is unscoped (full access) */
	reauth?: ReauthRequest
}

// Create API key result (includes plaintext key shown only once)
export const tCreateApiKeyResult = T.struct({
	id: T.string,
	keyPrefix: T.string,
	plaintextKey: T.string,
	name: T.optional(T.string),
	scopes: T.optional(T.string),
	expiresAt: T.optional(tIsoTime),
	createdAt: tIsoTime
})
export type CreateApiKeyResult = T.TypeOf<typeof tCreateApiKeyResult>

// ============================================================================
// ACTION ENDPOINTS
// ============================================================================

// Request types
export interface PublishActionRequest {
	publishAt?: string // ISO; scheduled publish (omit for immediate)
}

// PATCH /actions/:id body — drafts (status R) and scheduled (status S).
// Mirrors backend PatchActionRequest in crates/cloudillo-action/src/handler.rs.
// Schedule edits on existing drafts/scheduled actions can pass `publishAt`
// here (it updates the stored publish time without changing state). Use
// POST /actions/:actionId/publish to transition state (draft → scheduled
// or → published).
export interface PatchActionRequest {
	subType?: string
	content?: unknown // serde_json::Value on the wire
	attachments?: string[] | null
	visibility?: ActionVisibility | null // null / 'direct' = audience only
	flags?: ActionFlags | null // null = server defaults
	extra?: unknown // null clears
	publishAt?: string | null // ISO; updates scheduled publish time, null clears
	channel?: string | null // absolute `@tenant~name`; null = open floor (root drafts only)
}

export interface ListActionsQuery {
	type?: string | string[]
	status?: string | string[]
	issuerIdTag?: string
	audienceIdTag?: string
	audienceType?: 'personal' | 'community'
	involvedIdTag?: string
	parentId?: string
	rootId?: string
	container?: string // a conversation's rows: children, actions naming it, and itself
	subject?: string | string[]
	count?: boolean // when true, /actions returns only `total` (pre-visibility aggregate)
	createdAfter?: string // ISO, strict `>` bound
	createdBefore?: string // ISO, strict `<` bound
	attachments?: boolean // only actions that carry attachments
	sortDir?: 'asc' | 'desc' // sort order (default 'desc'); 'asc' for the Unread tab
	// Ordering column: 'created' (default, author time) or 'received' (local
	// ingestion time). The home feed passes 'received' so late-federated posts
	// order by arrival; also selects the column for cursor + createdAfter/Before.
	sort?: 'created' | 'received'
	subscribed?: boolean // filter: only threads the user has subscribed to
	excludeOwnIssuer?: boolean // drop the requester's own posts (unread probe)
	tag?: string
	q?: string
	visibility?: string | string[]
	cursor?: string // Cursor for pagination
	limit?: number // Items per page
	// Opt-in extras: `tokens` populates each action's raw signed JWS in `ActionView.token`
	// (engagement signature verification); `subject` hydrates each row's `subject`-referenced
	// action into `ActionView.subjectAction` (with full `stat`) — reposts and the group list.
	include?: ('tokens' | 'subject')[]
	channel?: string // Only actions posted in this room
	starred?: boolean // only actions the viewer starred
	subType?: string | string[] // OR-ed; token `none` = no sub-type
}

// Response types
/*
export const tListActionsResult = T.struct({
  actions: T.array(tActionView),
})
*/
export const tListActionsResult = T.array(tActionView).skipInvalid()
export type ListActionsResult = T.TypeOf<typeof tListActionsResult>

// ============================================================================
// READER STATE ENDPOINTS
// ============================================================================

export interface ListReaderStateQuery {
	kind?: string | string[] // e.g. 'P:MSG', 'A:CONV' (comma-joined on the wire)
	sort?: 'lastAt'
	limit?: number // 1..200, default 50
	cursor?: string // opaque `next` from the previous page
	include?: string | string[] // 'ref' (profile/action), 'last' (last activity)
}

// Items carry `profile` (P:* rows, include=ref) and `action` / `last` when included.
export const tListReaderStateResult = T.array(tReaderState).skipInvalid()
export type ListReaderStateResult = T.TypeOf<typeof tListReaderStateResult>

// PATCH body: absent = unchanged, null = reset. `readAt` is forward-only and
// never null (ISO 8601). Unknown fields are rejected (400).
export interface ReaderStatePatch {
	readAt?: string
	pinned?: boolean | null
	archived?: boolean | null
	ignoreAll?: boolean | null
	unreadFlag?: boolean | null
	notify?: 'all' | 'mentions' | 'none' | null
	notifyUntil?: string | null
}

export const tInboundAction = T.struct({
	token: T.string,
	related: T.optional(T.array(T.string))
})
export type InboundAction = T.TypeOf<typeof tInboundAction>

// ============================================================================
// FILE ENDPOINTS
// ============================================================================

// Request types
export interface CreateFileRequest {
	fileType: string // "CRDT", "RTDB", "BLOB", "FLDR", etc.
	contentType?: string
	fileName?: string // File name (required for FLDR)
	parentId?: string // Parent folder ID (null = root)
	rootId?: string // Document tree root file ID
	createdAt?: string // ISO
	tags?: string
	// Cross-context creation (Hand verbs: pin / place).
	// Two-step flow: callers must first POST to /files/{sourceFileId}/shares on
	// the source tenant to grant the destination idTag the desired permission
	// (R/C/W/A), then POST here on the destination. The server rejects requests
	// that include any access-level field.
	sourceFileId?: string // fileId from the source context to reference
	sourceIdTag?: string // owner idTag of the source content
	channel?: string // Room the file belongs to
}

export interface PatchFileRequest {
	fileName?: string
	parentId?: string | null // Move file to folder (null = root)
	visibility?: FileVisibility | null // File visibility level
	/** Cross-room move; only with `parentId: null` (else 400). Absent = stay in the entry's current
	 *  room, `null` = main room, `'@tenant~name'` = that room's root. A move into a folder sends
	 *  no `channel`: the folder's room is inherited. */
	channel?: string | null
}

export interface GetFileVariantSelector {
	variant?: string // "orig", "hd", "sd", "tn", "ic"
	minX?: number
	minY?: number
	minRes?: number // minimum resolution in kpx
}

export interface ListFilesQuery {
	contentId?: string // Entry id, or a content id with a single entry
	parentId?: string // Filter by folder: null=root, "__trash__"=trash, or folder id
	/** Room filter, root listing only: absent = all rooms, `''` = main room, `'@tenant~name'` = that room */
	channel?: string
	notParentId?: string // Exclude files inside this folder. Use with q/global search to find matches outside the current folder.
	rootId?: string // Filter by document tree root
	preset?: string
	tags?: string[] // Every listed tag must be present (AND). Comma-joined on the wire: safe, the backend forbids ',' in tag names
	recursive?: boolean // With parentId: list the whole subtree; without: the whole room
	/** Exposure filter, OR'ed */
	access?: ('private' | 'audience' | 'network' | 'people' | 'link' | 'public')[]
	status?: 'pending' | 'active'
	type?: string // File type: 'BLOB', 'CRDT', 'RTDB', 'FLDR'
	contentType?: string
	q?: string // Substring search in file name
	ownerIdTag?: string // Filter by owner idTag
	notOwnerIdTag?: string // Exclude files by this owner idTag
	localOnly?: boolean // Only locally originating files (upstream_tag IS NULL); excludes remote/federated copies
	openedAfter?: string // Caller's own last access (ISO)
	modifiedAfter?: string // Inclusive (ISO)
	modifiedBefore?: string // Exclusive (ISO)
	pinned?: boolean // Filter by pinned status (user-specific)
	starred?: boolean // Filter by starred status (user-specific)
	outdated?: boolean // Only CRDT documents below the document schema the node writes
	kept?: boolean // Only originals kept by a document conversion
	sort?: 'name' | 'created' | 'modified' | 'recent' | 'size' // Sort field
	foldersFirst?: boolean // Folders ahead of files (paging-safe, server-side)
	sortDir?: 'asc' | 'desc' // Sort direction
	cursor?: string // Cursor for pagination
	limit?: number // Items per page
	// `parent`: populate parentName on each item (one level); `path`: populate path[]
	// (root→parent), use with contentId for a single-file fetch; `folders`: bypass the type
	// filter for folder rows (keeps drill-down working in type-filtered pickers).
	include?: ('parent' | 'path' | 'folders')[]
}

// User-specific file data (pinned, starred, per-user timestamps)
export const tFileUserData = T.struct({
	accessedAt: T.optional(tIsoTime),
	modifiedAt: T.optional(tIsoTime),
	pinned: T.optional(T.boolean),
	starred: T.optional(T.boolean),
	// 'admin' is write, plus the right to manage the file's share set. It reaches this cached
	// copy from `file_user_data.access_level` ('A'), so it is not a shell-only concept.
	accessLevel: T.optional(T.literal('read', 'comment', 'write', 'admin', 'none').catch('unknown'))
})
export type FileUserData = T.TypeOf<typeof tFileUserData>

// tActionUserData / ActionUserData come through the `@cloudillo/types` re-export above

// Response types
export const tFileView = T.struct({
	id: T.string, // Entry (placement) id: navigation, rename/move/trash, star/pin, tags, shares
	contentId: T.nullable(T.string), // Content id: open, variants, resId; null for local folders, upstream id for a remote folder
	parentId: T.optional(T.string), // Parent folder id (null = root, "__trash__" = in trash)
	rootId: T.optional(T.string), // Document tree root file ID
	status: T.literal('active', 'pending', 'deleted').catch('unknown'),
	preset: T.optional(T.string),
	contentType: T.string,
	fileName: T.string,
	// Bytes: a blob's `orig` variant, or a live doc's last measured size (approximate); absent for
	// folders. For live docs older servers send none, or the size of a preview image
	size: T.optional(T.number),
	fileType: T.optional(T.string), // 'BLOB', 'CRDT', 'RTDB', 'FLDR'
	docSchema: T.optional(T.nullable(T.number)), // Document schema; absent = not CRDT, or not read yet
	keptFor: T.optional(T.string), // Read-only file kept by a conversion of this document: its original (tag `pre-upgrade`), or the discarded copy of a restore
	createdAt: tIsoTime,
	accessedAt: T.optional(tIsoTime), // Global access timestamp
	modifiedAt: T.optional(tIsoTime), // Global modification timestamp
	userData: T.optional(tFileUserData), // User-specific data (pinned, starred, etc.)
	tags: T.optional(T.array(T.string)),
	extra: T.optional(
		T.struct({
			dim: T.optional(T.tuple(T.number, T.number)) // Image dimensions [width, height]
		})
	),
	/** The profile with owner authority — record authority (rename/move/delete/tag) and, on a
	 *  locally originating row, Admin content access. Falls back to the serving tenant, so it is
	 *  effectively always present. NOT a cross-context signal — use `upstream`. */
	owner: T.optional(
		T.struct({
			idTag: T.string,
			name: T.optional(T.string),
			profilePic: T.optional(T.string),
			type: T.optional(T.literal('person', 'community').catch('unknown'))
		})
	),
	/** Where the canonical copy lives. Absent ⇒ the row originates on the serving node. The only
	 *  reliable cross-context test (backend `FileRef.upstream_id_tag`). */
	upstream: T.optional(
		T.struct({
			idTag: T.string,
			name: T.optional(T.string),
			profilePic: T.optional(T.string),
			type: T.optional(T.literal('person', 'community').catch('unknown'))
		})
	),
	// 'admin' = write, plus share management. The file owner, a community leader and an explicit
	// 'A' share grantee all resolve to it (backend `compute_file_access_levels`).
	accessLevel: T.optional(
		T.literal('read', 'comment', 'write', 'admin', 'none').catch('unknown')
	),
	visibility: tFileVisibility.catch('unknown'), // always present; 'unknown' displays as Direct and ranks -1: ComposePanel skips its widen notice, isNarrowerThan warns unless the doc is `direct`
	parentName: T.optional(T.string), // Immediate parent folder name (when withParent=true)
	path: T.optional(T.array(T.struct({ id: T.string, name: T.string }))), // root→parent chain (when withPath=true)
	brokenAt: T.optional(tIsoTime),
	brokenReason: T.optional(T.literal('revoked', 'deleted', 'unreachable').catch('unknown')),
	channel: T.optional(T.string) // Room the file belongs to
})
export type FileView = T.TypeOf<typeof tFileView>

/** `POST /files/:id/refresh` — the reconciled `FileView` (serde-flattened) plus an optional
 *  transient-outcome hint. `'unreachable'` means the source did not answer and NOTHING was
 *  reconciled: the row came back exactly as it was on disk. */
export const tFileRefreshResult = T.intersection(
	tFileView,
	T.struct({ refreshStatus: T.optional(T.string) })
)
export type FileRefreshResult = T.TypeOf<typeof tFileRefreshResult>

/*
export const tListFilesResult = T.struct({
  files: T.array(tFileView),
})
*/
export const tListFilesResult = T.array(tFileView).skipInvalid()
export type ListFilesResult = T.TypeOf<typeof tListFilesResult>

/**
 * Result of a blob upload: the new entry's `FileView` plus
 *
 * - `contentId`: content id (non-null); `@<f_id>` while processing, swapped by `fileIdGenerated`.
 * - `thumbnailVariantId`: variant id for the generated thumbnail, when one was produced.
 * - `existed`: true on a content-addressed dedup hit (200 instead of 201); no new bytes were stored.
 *
 * Image dimensions are at `extra.dim`; video/audio duration and resolution are not returned.
 */
export const tUploadFileResult = T.intersection(
	tFileView,
	T.struct({
		contentId: T.string,
		thumbnailVariantId: T.optional(T.string),
		existed: T.optional(T.boolean)
	})
)
export type UploadFileResult = T.TypeOf<typeof tUploadFileResult>

/** `PUT /files/:id/content` (202): the new content is still processing under `pendingFileId` */
export const tReplaceContentResult = T.struct({ entryId: T.string, pendingFileId: T.string })
export type ReplaceContentResult = T.TypeOf<typeof tReplaceContentResult>

/**
 * `GET /files/:fileId/descriptor` answers with a **string**, not an object:
 *
 *     d2,R=<rootId>;vis.sd:<variantId>:f=webp:s=12345:r=640x360;vis.md:…
 *
 * built by `descriptor::get_file_descriptor` in the backend's `cloudillo-file`
 * crate, and also sent as the `Cloudillo-Descriptor` header on `GET /api/files/{id}?include=descriptor`.
 * `parseFileDescriptor` in `urls.ts` is the reader. This was declared as an object
 * with an `unknown` `file` field and so never decoded a real answer.
 *
 * **Breaking change to a published type.** `FileDescriptor` was `{ file: unknown }`
 * and is now `string`; a consumer that read `d.file` should pass the whole value to
 * `parseFileDescriptor`. See `scripts/PUBLISH.md`.
 */
export const tFileDescriptor = T.string
export type FileDescriptor = T.TypeOf<typeof tFileDescriptor>

// Duplicate file request
export interface DuplicateFileRequest {
	fileName?: string
	parentId?: string
	fromVersion?: string // Content id from the entry's version history (BLOB only)
}

// One earlier content of a BLOB entry (GET /files/:id/versions)
export const tVersionView = T.struct({
	contentId: T.string,
	replacedAt: T.optional(tIsoTime), // absent on the current row
	// Older servers sent null, current ones omit absent fields
	replacedBy: T.optional(T.nullable(T.string)), // idTag of whoever replaced it
	size: T.optional(T.nullable(T.number)),
	// Optional so an older server (without named versions) still decodes
	savedBy: T.optional(T.nullable(T.string)), // idTag of whoever saved this content
	savedVia: T.optional(T.nullable(T.string)), // label of the API key that saved it
	savedAt: T.optional(T.nullable(tIsoTime)), // when this content was saved
	name: T.optional(T.nullable(T.string)), // version name ("named version" in the UI)
	namedBy: T.optional(T.nullable(T.string)),
	namedAt: T.optional(T.nullable(tIsoTime)),
	current: T.optional(T.boolean) // only on the current-content row (?current=true)
})
export type VersionView = T.TypeOf<typeof tVersionView>

export const tVersionList = T.array(tVersionView)
export type VersionList = T.TypeOf<typeof tVersionList>

// Version retention policy (GET /files/:id/version-policy)
export const tVersionPolicy = T.struct({
	keepCount: T.number,
	keepDays: T.number,
	maxSizeMb: T.number
})
export type VersionPolicy = T.TypeOf<typeof tVersionPolicy>

// Empty trash result
export const tEmptyTrashResult = T.struct({
	deletedCount: T.number
})
export type EmptyTrashResult = T.TypeOf<typeof tEmptyTrashResult>

// Update user-specific file data request
export interface UpdateFileUserDataRequest {
	pinned?: boolean
	starred?: boolean
}

// ============================================================================
// SHARE ENTRY ENDPOINTS
// ============================================================================

// Request types
export type SharePermission = 'read' | 'comment' | 'write' | 'admin'

export interface CreateShareEntryRequest {
	subjectType: 'user' | 'link' | 'file'
	subjectId: string
	/** 'admin' is only valid for subjectType 'user' — the backend rejects it otherwise. */
	permission: SharePermission
	expiresAt?: string // ISO timestamp
}

export interface UpdateShareEntryRequest {
	/** Omit = leave alone. `null` is rejected — DELETE the entry instead. */
	permission?: SharePermission
	expiresAt?: string | null // ISO timestamp; null = clear
}

// Response types
export const tShareEntry = T.struct({
	id: T.string,
	resourceType: T.string, // 'file'
	resourceId: T.string,
	subjectType: T.string, // 'user' | 'link' | 'file'; T.string so a newer value still decodes
	subjectId: T.string,
	// Deliberately T.string, not a literal union of SharePermission: one corrupt row would fail the
	// decode of the WHOLE share list. `toSharePerm` (shell/src/apps/files/utils.ts) normalizes
	// per entry instead, mirroring the backend's fail-safe `AccessLevel::from_perm_char`.
	permission: T.string,
	expiresAt: T.optional(tIsoTime),
	creatorIdTag: T.string,
	createdAt: tIsoTime,
	subjectFileName: T.optional(T.string),
	subjectContentType: T.optional(T.string),
	subjectFileType: T.optional(T.string)
})
export type ShareEntry = T.TypeOf<typeof tShareEntry>

// Strict on purpose: a skipped row is a grant the owner can neither see nor revoke.
// `permission` is already T.string (normalized by toSharePerm), so only genuinely corrupt rows fail.
export const tListShareEntriesResult = T.array(tShareEntry)
export type ListShareEntriesResult = T.TypeOf<typeof tListShareEntriesResult>

// GET /files/:entryId/access — effective access, shaped by the caller's level
/** Ancestor a grant is inherited from. Absent `inheritedFrom` = direct grant; grants are listed only
 *  up to the first ancestor the caller cannot read. */
export const tFileAccessSource = T.struct({
	entryId: T.string,
	fileName: T.string
})
export type FileAccessSource = T.TypeOf<typeof tFileAccessSource>

export const tFileAccessPerson = T.struct({
	idTag: T.string,
	// T.string like `tShareEntry.permission` (SharePermission): one bad row must not fail the decode.
	// Always sent: readers get `people: []` rather than people without a permission.
	permission: T.optional(T.string),
	expiresAt: T.optional(tIsoTime),
	inherited: T.boolean,
	inheritedFrom: T.optional(tFileAccessSource) // absent = direct
})
export type FileAccessPerson = T.TypeOf<typeof tFileAccessPerson>

export const tFileAccessLink = T.struct({
	refId: T.string,
	redacted: T.optional(T.literal(true)), // refId is a surrogate, not the stored hash
	/** The bearer credential; only when not redacted. `refId` is `sha256(code)`, never a link. */
	code: T.optional(T.string),
	accessLevel: T.literal('read', 'comment', 'write').catch('unknown'),
	expiresAt: T.optional(tIsoTime),
	inheritedFrom: T.optional(tFileAccessSource)
})
export type FileAccessLink = T.TypeOf<typeof tFileAccessLink>

export const tFileAccess = T.struct({
	owner: T.struct({ idTag: T.string }),
	audience: T.struct({
		kind: T.literal(
			'owner',
			'members',
			'room',
			'shared',
			// The file's visibility level, when it has one
			'public',
			'verified',
			'followers',
			'connections',
			'subscribers'
		).catch('unknown'),
		channel: T.optional(
			T.struct({
				name: T.string,
				title: T.optional(T.string),
				minRole: T.optional(T.string),
				closed: T.boolean,
				memberCount: T.optional(T.number)
			})
		)
	}),
	people: T.array(tFileAccessPerson),
	links: T.optional(
		T.struct({
			count: T.number,
			items: T.optional(T.array(tFileAccessLink)) // writers and up
		})
	), // absent for link guests
	callerLevel: T.literal('read', 'comment', 'write', 'admin').catch('unknown'),
	canManage: T.boolean
})
export type FileAccess = T.TypeOf<typeof tFileAccess>

// ============================================================================
// TAG ENDPOINTS
// ============================================================================

// Request types
export interface ListTagsQuery {
	prefix?: string
	include?: 'counts'[]
	limit?: number
	source?: 'files' | 'posts' // absent = files
}

// Response types
export const tTagInfo = T.struct({
	tag: T.string,
	count: T.optional(T.number)
})
export type TagInfo = T.TypeOf<typeof tTagInfo>

export const tListTagsResult = T.array(tTagInfo)
export type ListTagsResult = T.TypeOf<typeof tListTagsResult>

// ============================================================================
// SEARCH ENDPOINTS
// ============================================================================

// The query/hit types live in `@cloudillo/types` and are re-exported at the top of
// this file; only the index-maintenance responses are client-specific.

/**
 * Response of POST /search/reindex. The sweep runs on the server's scheduler, so
 * this only acknowledges that it was queued — nothing polls `taskId`.
 */
export const tReindexResult = T.struct({
	taskId: T.number,
	scope: T.string,
	indexRev: T.number
})
export type ReindexResult = T.TypeOf<typeof tReindexResult>

/**
 * Response of POST /admin/db/maintenance. Fire-and-forget like `tReindexResult`;
 * the outcome arrives later as a `dbMaintenanceDone` message on the WS bus.
 */
export const tDbMaintenanceResult = T.struct({ taskId: T.number })
export type DbMaintenanceResult = T.TypeOf<typeof tDbMaintenanceResult>

/** Response of POST /admin/gc: fire-and-forget, the outcome arrives as a `gcDone` WS bus message. */
export const tGcResult = T.struct({ taskId: T.number })
export type GcResult = T.TypeOf<typeof tGcResult>

/** Response of POST /profiles/resync: fire-and-forget, the outcome arrives as a
 *  `profileResyncDone` WS bus message. */
export const tProfileResyncResult = T.struct({ taskId: T.number })
export type ProfileResyncResult = T.TypeOf<typeof tProfileResyncResult>

/** Response of GET /admin/backup. Times are ISO; `last` is null before the first
 *  run since the server started; `snapshots` are newest first. */
export const tBackupStatus = T.struct({
	running: T.boolean,
	last: T.union(
		T.struct({
			at: tIsoTime,
			ok: T.boolean,
			bytes: T.number,
			error: T.optional(T.string)
		}),
		T.nullValue
	),
	snapshots: T.array(T.struct({ name: T.string, createdAt: tIsoTime, bytes: T.number }))
})
export type BackupStatus = T.TypeOf<typeof tBackupStatus>

// ============================================================================
// PROFILE ENDPOINTS
// ============================================================================

// Request types
export interface ProfilePatch {
	name?: string
	extra?: Record<string, string | null>
}

// Admin profile update (for role changes, status updates)
export interface AdminProfilePatch {
	name?: string
	roles?: string[]
	status?: 'active' | 'blocked' | 'suspended' | null
	hatRoles?: string | null // Role map `peer_role:local_role,…` for this peer's hat wearers; null clears
}

// PATCH /profiles/:idTag body. Only block/trust-style fields belong here:
// `following` flows through FOLLOW actions and `connected` through CONN actions,
// not over this endpoint.
export interface PatchProfileConnection {
	status?: 'active' | 'blocked' | 'muted' | 'suspended' | null
	trust?: ProfileTrust | null
	// Composition: hide/show a community in the merged home feed. `true` hides it,
	// `false` shows it (the backend normalizes `false` back to the NULL = shown default).
	hiddenInHome?: boolean
	// Hat communities this connection may wear toward us; null clears.
	hats?: string[] | null
}

// CHANNELS (rooms)
//***************************************************

// Porch status: `in`, `invitation-only` or `needs:<role>`.
export type PorchStatus = 'in' | 'invitation-only' | `needs:${string}`

export const tPorchEntry = T.struct({
	name: T.string,
	title: T.optional(T.nullable(T.string)),
	descr: T.optional(T.nullable(T.string)),
	status: T.string,
	visibility: T.optional(tFileVisibility.catch('unknown')), // admin only
	// Admins and readers with status `in`: minRole (null = public room), closed
	minRole: T.optional(T.union(T.string, T.nullValue)),
	closed: T.optional(T.boolean),
	memberCount: T.optional(T.number) // closed rooms only
})
export type PorchEntry = Omit<T.TypeOf<typeof tPorchEntry>, 'status'> & { status: PorchStatus }

export const tChannel = T.struct({
	name: T.string,
	title: T.optional(T.nullable(T.string)),
	descr: T.optional(T.nullable(T.string)),
	visibility: T.optional(tFileVisibility.catch('unknown')), // absent = Direct
	minRole: T.optional(T.union(T.string, T.nullValue)), // absent/null = public
	closed: T.boolean,
	createdAt: T.string,
	updatedAt: T.string
})
export type Channel = T.TypeOf<typeof tChannel>

export interface CreateChannelRequest {
	name: string
	title?: string
	descr?: string
	visibility?: FileVisibility // omitted = direct
	minRole?: string | null
	closed?: boolean
}

// Name is immutable; null clears a field.
export interface PatchChannelRequest {
	title?: string | null
	descr?: string | null
	visibility?: FileVisibility // 'direct' clears
	minRole?: string | null
	closed?: boolean
}

// PARTNERS
//***************************************************

export const tPartnerProfile = T.struct({
	idTag: T.string,
	name: T.string,
	type: T.literal('person', 'community').catch('unknown'),
	profilePic: T.optional(T.string)
})
export type PartnerProfile = T.TypeOf<typeof tPartnerProfile>

/** Decode a partner list per entry, dropping malformed or unknown-shaped ones */
export function decodePartners(v: unknown): PartnerProfile[] {
	if (!Array.isArray(v)) return []
	return v.flatMap((p) => {
		const r = T.decode(tPartnerProfile, p, { unknownFields: 'drop' })
		return T.isOk(r) ? [r.ok] : []
	})
}

export const tPartnerEdge = T.struct({
	community: T.string,
	partner: T.string
})
export type PartnerEdge = T.TypeOf<typeof tPartnerEdge>

// Home node's stored graph: ring 1 = my memberships, ring 2 = their partners.
export const tPartnerMap = T.struct({
	communities: T.array(tPartnerProfile).skipInvalid(),
	partners: T.array(tPartnerProfile).skipInvalid(),
	edges: T.array(tPartnerEdge).skipInvalid(),
	syncedAt: T.optional(T.union(tIsoTime, T.nullValue)), // ISO; null = never synced
	syncing: T.boolean
})
export type PartnerMap = T.TypeOf<typeof tPartnerMap>

export interface ListProfilesQuery {
	idTag?: string
	type?: 'person' | 'community'
	status?: ('active' | 'blocked' | 'muted' | 'suspended' | 'banned')[]
	connection?: 'connected' | 'none' | 'pending'
	following?: boolean
	follower?: boolean
	q?: string
	/** When true, returns only profiles with a non-null trust preference; when false, only profiles with no trust set. */
	trustSet?: boolean
	/** Page size; server default 50, max 100. */
	limit?: number
	/** Keyset cursor from the previous page's `meta.next`. */
	cursor?: string
	sort?: 'role' // Role rank (highest first by default), then idTag; members only
	sortDir?: 'asc' | 'desc' // Sort direction
	role?: Exclude<CommunityRole, 'public'> // Minimum role; members only (else empty)
}

// Response types
export const tProfileKey = T.struct({
	keyId: T.string,
	publicKey: T.string
})
export type ProfileKey = T.TypeOf<typeof tProfileKey>

export const tProfileKeys = T.struct({
	idTag: T.string,
	name: T.optional(T.string),
	type: T.optional(T.literal('person', 'community').catch('unknown')),
	profilePic: T.optional(T.string),
	coverPic: T.optional(T.string),
	keys: T.array(tProfileKey),
	settings: T.optional(
		T.struct({
			connectionMode: T.optional(T.literal('M', 'A', 'I').catch('unknown')),
			allowFollowers: T.optional(T.boolean),
			defaultRelation: T.optional(T.literal('connect', 'follow').catch('unknown'))
		})
	),
	extra: T.optional(T.record(T.string)),
	// A community's contracted (public) partners; decode per entry with `decodePartners`
	partners: T.optional(T.array(T.nullable(T.unknown))),
	// Raw JWS tokens of the badges the owner shows, in owner order; omitted when none.
	// Unchecked so one bad entry can't fail the whole profile; read with `decodeBadgeTokens`.
	badges: T.optional(T.unknown)
})
export type ProfileKeys = T.TypeOf<typeof tProfileKeys>

/** The string entries of `ProfileKeys.badges`; `[]` when it is not an array. */
export function decodeBadgeTokens(v: unknown): string[] {
	return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : []
}

/** One `POST /actions/verify` result, in request order. `status`: `verified | invalid | error |
 * unknown` (issuer not known on the home node, no `sync`); anything else counts as `error`. */
export const tVerifyTokenResult = T.struct({
	status: T.string,
	issuer: T.optional(
		T.struct({
			idTag: T.string,
			name: T.string,
			type: T.literal('person', 'community').catch('unknown'),
			profilePic: T.optional(T.string)
		})
	)
})
export type VerifyTokenResult = T.TypeOf<typeof tVerifyTokenResult>

export const tImageVariants = T.struct({
	hd: T.optional(T.string),
	sd: T.optional(T.string),
	tn: T.optional(T.string),
	ic: T.optional(T.string)
})
export type ImageVariants = T.TypeOf<typeof tImageVariants>

/*
export const tListProfilesResult = T.struct({
  profiles: T.array(tProfile),
  total: T.optional(T.number),
  limit: T.optional(T.number),
  offset: T.optional(T.number),
})
*/
export const tListProfilesResult = T.array(tProfile).skipInvalid()
export type ListProfilesResult = T.TypeOf<typeof tListProfilesResult>

/**
 * Result of POST /profiles/:idTag/refresh — the backend returns a `ProfileInfo`
 * (camelCase). Lenient: only the fields the frontend reconciles after a forced
 * mirror re-sync are required; `profilePic` carries the recovered picture.
 */
export const tProfileRefreshResult = T.struct({
	idTag: T.string,
	name: T.optional(T.string),
	type: T.optional(T.literal('person', 'community').catch('unknown')),
	profilePic: T.optional(T.string)
})
export type ProfileRefreshResult = T.TypeOf<typeof tProfileRefreshResult>

/**
 * The reduced, non-sensitive profile projection an app may display.
 *
 * Every field here is already readable without authentication at that profile's
 * own node (`GET /api/me`), which is what lets `GET /profiles/batch` serve it to
 * a file-scoped token. Deliberately carries none of the tenant's relationship
 * state (`status`, `connected`, `following`, `follower`, `trust`, read
 * watermarks) — see the batch route's doc comment in `cloudillo-rs`.
 *
 * The one exception is `badges`: the community badges this node has accepted for
 * the profile, sent only to the authenticated tenant owner (absent otherwise).
 * Decode per entry with `decodeBadges`.
 */
export const tPublicProfile = T.struct({
	idTag: T.string,
	name: T.optional(T.string),
	type: T.optional(T.literal('person', 'community').catch('unknown')),
	profilePic: T.optional(T.string),
	badges: T.optional(T.unknown)
})
export type PublicProfile = T.TypeOf<typeof tPublicProfile>

const tProfileBadge = T.struct({
	// Not `tPartnerProfile`: a community without a name or type must not drop the badge
	community: T.struct({
		idTag: T.string,
		name: T.optional(T.string),
		profilePic: T.optional(T.string)
	}),
	slot: T.string,
	level: T.string,
	exp: tIsoTime
})

/** One batch-served badge (cloudillo-rs `BadgeView`). */
export interface ProfileBadge {
	community: { idTag: string; name?: string; profilePic?: string }
	slot: BadgeSlot
	level: BadgeLevel
	/** Unix seconds */
	exp: number
}

/**
 * Decode `PublicProfile.badges` per entry, dropping malformed entries and
 * slots/levels outside the catalog — one bad entry must not fail the batch.
 */
export function decodeBadges(v: unknown): ProfileBadge[] {
	if (!Array.isArray(v)) return []
	return v.flatMap((b) => {
		const r = T.decode(tProfileBadge, b, { unknownFields: 'drop' })
		// `exp` arrives ISO; the FE badge model is Unix seconds, shared with badge JWS tokens.
		return T.isOk(r) && isBadge(r.ok.slot, r.ok.level)
			? [{ ...r.ok, exp: Math.floor(Date.parse(r.ok.exp) / 1000) } as ProfileBadge]
			: []
	})
}

/** Result of GET /profiles/batch — only the idTags this node has mirrored. */
export const tPublicProfileList = T.array(tPublicProfile).skipInvalid()
export type PublicProfileList = T.TypeOf<typeof tPublicProfileList>

// ============================================================================
// SETTINGS ENDPOINTS
// ============================================================================

// Request types
export interface ListSettingsQuery {
	prefix?: string[]
}

export interface PutSettingRequest {
	value: SettingValue
}

// Response types

// SettingValue can be boolean, integer, string, JSON array, JSON object, or
// null (unset). Order matters: runtype's union dispatches left-to-right, so
// primitives win before the JSON array/record fallback. Null is preserved as
// a distinct branch so consumers can narrow on "no override at this level".
export const tSettingValue = T.union(
	T.boolean,
	T.number,
	T.string,
	T.nullValue,
	T.array(T.unknown),
	T.record(T.unknown)
)
export type SettingValue = T.TypeOf<typeof tSettingValue>

// Individual setting response with metadata
export const tSettingResponse = T.struct({
	key: T.string,
	value: tSettingValue,
	scope: T.literal('system', 'global', 'tenant').catch('unknown'),
	permission: T.literal('system', 'admin', 'user').catch('unknown'),
	description: T.string
})
export type SettingResponse = T.TypeOf<typeof tSettingResponse>

// List all settings returns an array of SettingResponse objects
export const tListSettingsResult = T.array(tSettingResponse)
export type ListSettingsResult = T.TypeOf<typeof tListSettingsResult>

// Get single setting returns a SettingResponse
export const tGetSettingResult = tSettingResponse
export type GetSettingResult = T.TypeOf<typeof tGetSettingResult>

// ============================================================================
// REFERENCE ENDPOINTS
// ============================================================================

// Request types
//
// Refs (share links) never carry 'admin': a link is a bearer credential and share management is
// never delegable, so the backend's `parse_access_level` rejects it (cloudillo-rs
// crates/cloudillo-ref/src/handler.rs). Every accessLevel below is deliberately 3-valued.
export interface CreateRefRequest {
	type: string
	description?: string
	resourceId?: string // file ID for share.file
	accessLevel?: 'read' | 'comment' | 'write'
	expiresAt?: string // ISO 8601 timestamp (Date.toISOString())
	count?: number | null // max uses (null = unlimited, omit = default to 1)
	params?: string // Serialized query string for launch params (e.g., "mode=present&follow=some.id.tag")
}

// Patch payload for an existing ref. Omitted = leave unchanged, null = clear,
// value = set. Mirrors the Patch<T> deserializer on the backend.
export interface UpdateRefRequest {
	description?: string | null
	expiresAt?: string | null // ISO 8601 timestamp (Date.toISOString())
	count?: number | null
	// Deliberately not nullable: `update_ref` (cloudillo-rs crates/cloudillo-ref/src/handler.rs)
	// answers 400 "access_level cannot be cleared on share.file refs; DELETE the ref instead" for
	// an explicit null. Revoking a link is a DELETE, not a patch.
	accessLevel?: 'read' | 'comment' | 'write'
}

export interface ListRefsQuery {
	type?: string
	resourceId?: string
	/**
	 * Lifecycle filter. The server DEFAULTS to `'active'`, which hides both `expires_at <= now` and
	 * `count = 0` rows (adapters/meta-adapter-sqlite/src/reference.rs) — a management surface that
	 * must keep dead links reachable has to ask for `'all'` explicitly.
	 */
	status?: 'active' | 'used' | 'expired' | 'all'
	[key: string]: string | undefined
}

// Response types
export const tAppDomainResult = T.struct({ appDomain: T.string })
export type AppDomainResult = T.TypeOf<typeof tAppDomainResult>

export const tRef = T.struct({
	id: T.string,
	type: T.string,
	description: T.optional(T.string),
	resourceId: T.optional(T.string),
	accessLevel: T.optional(T.literal('read', 'comment', 'write').catch('unknown')),
	createdAt: tIsoTime,
	expiresAt: T.optional(tIsoTime),
	count: T.optional(T.number),
	params: T.optional(T.string),
	/** `true` when `id` has been replaced by an opaque digest because the caller is a share
	 *  reader but not a manager. Absent means `id` is the stored hash (`sha256(code)`), which
	 *  addresses the ref in `PATCH`/`DELETE /api/refs/{id}` but is never a link credential. */
	redacted: T.optional(T.boolean),
	/** The link credential (`/s/{code}`, `/register/{code}`). Only for re-copyable types
	 *  (share.file, register, profile.invite) and only to authorised viewers. */
	code: T.optional(T.string),
	/** idTag of the creator; absent on refs created before it was recorded. */
	createdBy: T.optional(T.string)
})
export type Ref = T.TypeOf<typeof tRef>

export const tRefResponse = T.struct({
	id: T.string,
	type: T.string,
	description: T.optional(T.string),
	resourceId: T.optional(T.string),
	accessLevel: T.optional(T.literal('read', 'comment', 'write').catch('unknown')),
	createdAt: T.optional(T.string),
	expiresAt: T.optional(T.string),
	count: T.optional(T.number),
	params: T.optional(T.string)
	// No `redacted`: only `list_refs` redacts. `get_ref`, this type's sole consumer, is deliberately
	// ungated: it is looked up BY the code and returns the stored hash as `id`.
})
export type RefResponse = T.TypeOf<typeof tRefResponse>

// Token exchange response for ref-based access
export const tRefAccessTokenResult = T.struct({
	token: T.string,
	resourceId: T.string,
	accessLevel: T.literal('read', 'comment', 'write').catch('unknown'),
	scope: T.optional(T.string),
	params: T.optional(T.string)
})
export type RefAccessTokenResult = T.TypeOf<typeof tRefAccessTokenResult>

export const tDeleteRefResult = T.union(T.struct({ refId: T.string }), T.nullValue)
export type DeleteRefResult = T.TypeOf<typeof tDeleteRefResult>

// ============================================================================
// COMMUNITY CREATION ENDPOINTS
// ============================================================================

// Request types
export interface CreateCommunityRequest {
	type: 'idp' | 'domain'
	name?: string
	appDomain?: string
	token: string
	inviteRef?: string
}

export interface VerifyCommunityRequest {
	type: 'idp' | 'domain'
	idTag: string
	appDomain?: string
}

// Response types
export const tCommunityProfileResponse = T.struct({
	idTag: T.string,
	name: T.string,
	type: T.literal('community'),
	createdAt: T.string,
	// Mirrors the community tenant's initial ui.onboarding value. For an IDP-
	// typed community this is 'verify-idp' until the IDP activation email is
	// clicked; the frontend uses this to show the activation banner and gate
	// content-creation CTAs in the community context.
	onboarding: T.optional(T.nullable(T.string))
})
export type CommunityProfileResponse = T.TypeOf<typeof tCommunityProfileResponse>

export const tCommunityVerifyResult = T.struct({
	address: T.array(T.string),
	identityProviders: T.array(T.string),
	idTagError: T.optional(
		T.union(T.literal('invalid', 'used', 'nodns', 'address'), T.literal('')).catch('unknown')
	),
	appDomainError: T.optional(
		T.union(T.literal('invalid', 'used', 'nodns', 'address'), T.literal('')).catch('unknown')
	)
})
export type CommunityVerifyResult = T.TypeOf<typeof tCommunityVerifyResult>

// Community invite types (SADM sends invite to connected user)
export interface InviteCommunityRequest {
	targetIdTag: string
	expiresInDays?: number
	message?: string
}

export const tInviteCommunityResult = T.struct({
	/** The invite CODE, not the stored hash: `api.refs.delete(refId)` would 404 on it. */
	refId: T.string,
	inviteUrl: T.string,
	targetIdTag: T.string,
	expiresAt: T.optional(tIsoTime)
})
export type InviteCommunityResult = T.TypeOf<typeof tInviteCommunityResult>

// ============================================================================
// ADMIN TENANT ENDPOINTS
// ============================================================================

// Request types
export interface ListTenantsQuery {
	status?: string
	q?: string
	limit?: number
	cursor?: string
}

// Response types
export const tTenantView = T.struct({
	tnId: T.number,
	idTag: T.string,
	name: T.string,
	type: T.literal('person', 'community').catch('unknown'),
	email: T.optional(T.string),
	status: T.optional(T.literal('active', 'suspended', 'purging').catch('unknown')),
	roles: T.optional(T.array(T.string)),
	profilePic: T.optional(T.string),
	createdAt: tIsoTime,
	suspendedAt: T.optional(tIsoTime), // absent = not suspended
	expiresAt: T.optional(tIsoTime), // absent = no expiry
	storageUsed: T.optional(T.number), // bytes
	storageQuota: T.optional(T.number), // bytes, effective quota
	storageQuotaOverride: T.optional(T.number) // bytes; absent = no per-tenant override
})
export type TenantView = T.TypeOf<typeof tTenantView>

export const tListTenantsResult = T.array(tTenantView)
export type ListTenantsResult = T.TypeOf<typeof tListTenantsResult>

export const tPasswordResetResponse = T.struct({
	message: T.string
})
export type PasswordResetResponse = T.TypeOf<typeof tPasswordResetResponse>

export const tPurgeTenantResponse = T.struct({
	tnId: T.number,
	idTag: T.string
})
export type PurgeTenantResponse = T.TypeOf<typeof tPurgeTenantResponse>

// ============================================================================
// AUDIT LOG ENDPOINTS (GET /auth/audit, GET /admin/audit, GET /admin/audit with Accept: text/csv)
// ============================================================================

/** Query for the tenant's own audit log. `createdAfter`/`createdBefore` are ISO bounds;
 *  `event` is a prefix match; `limit` 1..1000 (default 100). */
export interface AuditListQuery {
	createdAfter?: string
	createdBefore?: string
	category?: string
	event?: string
	outcome?: string
	limit?: number
	cursor?: string
	/** Only events about this API key (`details.keyId`) */
	keyId?: string | number
}

/** Site-admin query: the tenant filters plus tenant and actor scoping. */
export interface AdminAuditListQuery extends AuditListQuery {
	tnId?: number
	idTag?: string
	actorIdTag?: string
}

/** Categories a setting may enable; `auth` and `admin` are always logged. */
export const AUDIT_OPTIONAL_CATEGORIES = ['sharing', 'access'] as const

export const tAuditEvent = T.struct({
	id: T.number,
	ts: T.string,
	tnId: T.optional(T.number),
	actor: T.optional(T.string),
	event: T.string,
	/** 'auth' | 'admin' | 'sharing' | 'access' — kept open so a new category cannot break the list */
	category: T.string,
	ip: T.optional(T.string),
	outcome: T.string,
	details: T.optional(T.unknown)
})
export type AuditEvent = T.TypeOf<typeof tAuditEvent>

/** `GET /doc-schemas`: the document schema range a node supports, by content type. */
export const tDocSchemas = T.record(
	T.struct({ docSchema: T.number, minDocSchema: T.optional(T.number) })
)
export type DocSchemas = T.TypeOf<typeof tDocSchemas>

/** `GET /admin/doc-schemas`: one row per content type and schema in use. */
export const tDocSchemaCount = T.struct({
	contentType: T.string,
	/** A document the server has not read yet counts as 0; see `unreadCount` */
	docSchema: T.number,
	count: T.number,
	/** How many of `count` the server has not read yet, so their schema is not known */
	unreadCount: T.optional(T.number),
	currentDocSchema: T.optional(T.number),
	minDocSchema: T.optional(T.number)
})
export type DocSchemaCount = T.TypeOf<typeof tDocSchemaCount>

/** `GET /admin/memory`: what uses the server's memory, in bytes. A figure the server could
 *  not read is absent, never 0. */
export const tMemoryStatus = T.struct({
	/** When the server process started */
	startedAt: tIsoTime,
	total: T.optional(T.number),
	/** Highest `total` since `startedAt` */
	peak: T.optional(T.number),
	/** The tighter of the machine's memory and the container's limit */
	capacity: T.optional(
		T.struct({
			kind: T.literal('machine', 'container').catch('unknown'),
			bytes: T.number,
			available: T.number
		})
	),
	/** Absent when `capacity` is; `'unknown'` is treated the same */
	status: T.optional(T.literal('ok', 'low', 'critical').catch('unknown')),
	docCache: T.optional(T.struct({ bytes: T.number, files: T.number })),
	/** `bytes` is an estimate, as are `mainDb` and `smallCaches` */
	openDocs: T.struct({ bytes: T.number, count: T.number }),
	mainDb: T.optional(T.number),
	smallCaches: T.number,
	/** At most 5, the largest first */
	topAccounts: T.optional(
		T.array(
			T.struct({
				idTag: T.string,
				name: T.string,
				cacheBytes: T.number,
				openDocs: T.number
			})
		)
	)
})
export type MemoryStatus = T.TypeOf<typeof tMemoryStatus>

export const tAdminAuditListResult = T.array(tAuditEvent)
export type AdminAuditListResult = T.TypeOf<typeof tAdminAuditListResult>

export const tAuditListResult = T.struct({
	events: T.array(tAuditEvent),
	globalCategories: T.array(T.string),
	tenantCategories: T.array(T.string)
})
export type AuditListResult = T.TypeOf<typeof tAuditListResult>

// ============================================================================
// ADMIN PROXY SITE ENDPOINTS
// ============================================================================

export const tProxySiteStatus = T.literal('active', 'disabled').catch('unknown')
export type ProxySiteStatus = T.TypeOf<typeof tProxySiteStatus>

// Proxy site type
export const tProxySiteType = T.literal('basic', 'advanced')
export type ProxySiteType = T.TypeOf<typeof tProxySiteType>

// Proxy site configuration
export const tProxySiteConfig = T.struct({
	connectTimeoutSecs: T.optional(T.number),
	readTimeoutSecs: T.optional(T.number),
	preserveHost: T.optional(T.boolean),
	proxyProtocol: T.optional(T.boolean),
	customHeaders: T.optional(T.unknown),
	forwardHeaders: T.optional(T.boolean),
	websocket: T.optional(T.boolean)
})
export type ProxySiteConfig = T.TypeOf<typeof tProxySiteConfig>

// Proxy site data (returned by API)
export const tProxySiteData = T.struct({
	id: T.string,
	domain: T.string,
	backendUrl: T.string,
	status: tProxySiteStatus,
	type: tProxySiteType.catch('unknown'), // edit form maps 'unknown' to 'basic'
	certExpiresAt: T.optional(T.string),
	config: tProxySiteConfig,
	createdAt: T.string,
	updatedAt: T.string
})
export type ProxySiteData = T.TypeOf<typeof tProxySiteData>

// List proxy sites result
export const tListProxySitesResult = T.array(tProxySiteData)
export type ListProxySitesResult = T.TypeOf<typeof tListProxySitesResult>

// Delete proxy site result
export const tDeleteProxySiteResult = T.nullValue
export type DeleteProxySiteResult = T.TypeOf<typeof tDeleteProxySiteResult>

// Renew cert result
export const tRenewProxySiteCertResult = tProxySiteData
export type RenewProxySiteCertResult = T.TypeOf<typeof tRenewProxySiteCertResult>

// Request types for proxy site management
export interface CreateProxySiteRequest {
	domain: string
	backendUrl: string
	type?: 'basic' | 'advanced'
	config?: {
		connectTimeoutSecs?: number
		readTimeoutSecs?: number
		preserveHost?: boolean
		proxyProtocol?: boolean
		customHeaders?: Record<string, string>
		forwardHeaders?: boolean
		websocket?: boolean
	}
}

export interface UpdateProxySiteRequest {
	backendUrl?: string
	status?: 'active' | 'disabled'
	type?: 'basic' | 'advanced'
	config?: {
		connectTimeoutSecs?: number
		readTimeoutSecs?: number
		preserveHost?: boolean
		proxyProtocol?: boolean
		customHeaders?: Record<string, string>
		forwardHeaders?: boolean
		websocket?: boolean
	}
}

// ============================================================================
// LOGIN INIT (POST /auth/login/init, unauthenticated only)
// ============================================================================

export const tLoginInitResult = T.struct({
	qr: T.struct({
		sessionId: T.string,
		secret: T.string
	}),
	// Whether the tenant has a usable passkey — the challenge itself is minted at prompt
	// time by POST /auth/login/passkey/challenge, a pre-fetched one is 120 s dead.
	passkeys: T.boolean,
	maskedEmail: T.optional(T.string)
})
export type LoginInitResult = T.TypeOf<typeof tLoginInitResult>

// ============================================================================
// QR LOGIN ENDPOINTS
// ============================================================================

export const tQrLoginInitResult = T.struct({
	sessionId: T.string,
	secret: T.string
})
export type QrLoginInitResult = T.TypeOf<typeof tQrLoginInitResult>

export const tQrLoginStatusResult = T.struct({
	status: T.literal('pending', 'approved', 'denied', 'expired').catch('unknown'),
	login: T.optional(
		T.struct({
			tnId: T.optional(T.number),
			idTag: T.optional(T.string),
			roles: T.optional(T.array(T.string)),
			token: T.optional(T.string),
			name: T.optional(T.string),
			profilePic: T.optional(T.string),
			swEncryptionKey: T.optional(T.string)
		})
	)
})
export type QrLoginStatusResult = T.TypeOf<typeof tQrLoginStatusResult>

export const tQrLoginDetailsResult = T.struct({
	userAgent: T.optional(T.string),
	ipAddress: T.optional(T.string)
})
export type QrLoginDetailsResult = T.TypeOf<typeof tQrLoginDetailsResult>

export const tQrLoginRespondResult = T.struct({
	status: T.string
})
export type QrLoginRespondResult = T.TypeOf<typeof tQrLoginRespondResult>

export interface QrLoginRespondRequest {
	approved: boolean
}

// ============================================================================
// DEVICE PAIRING ENDPOINTS
// ============================================================================

export const tPairDetailsResult = T.struct({
	deviceName: T.string,
	userAgent: T.optional(T.nullable(T.string)),
	ipAddress: T.optional(T.nullable(T.string)),
	createdAt: tIsoTime
})
export type PairDetailsResult = T.TypeOf<typeof tPairDetailsResult>

export const tPairRespondResult = T.struct({
	status: T.string
})
export type PairRespondResult = T.TypeOf<typeof tPairRespondResult>

export interface PairRespondRequest {
	approved: boolean
	/** Folder entry id, `__root__`, `~{room}` or `*` (server default `*`) */
	target?: string
	/** Server default `R` */
	access?: 'R' | 'W'
	/** Another context's id_tag → `rfile:` key; never the tenant's own */
	contextIdTag?: string
	/** Seconds; null = no expiry */
	lifetimeSecs?: number | null
	/** Upload profile name (server default `standard`) */
	profile?: string
	/** 6-digit code shown by the device; required on approve */
	code?: string
}

// ============================================================================
// CONTACT / ADDRESS BOOK ENDPOINTS
// ============================================================================

// Structured sub-types
export const tContactName = T.struct({
	given: T.optional(T.string),
	family: T.optional(T.string),
	additional: T.optional(T.string),
	prefix: T.optional(T.string),
	suffix: T.optional(T.string)
})
export type ContactName = T.TypeOf<typeof tContactName>

/** vCard EMAIL/TEL/URL with TYPE/PREF parameters. */
export const tTypedValue = T.struct({
	value: T.string,
	type: T.optional(T.array(T.string)),
	pref: T.optional(T.number)
})
export type TypedValue = T.TypeOf<typeof tTypedValue>

/** Live profile data merged onto contacts that link to a Cloudillo profile. */
export const tProfileOverlay = T.struct({
	idTag: T.string,
	name: T.optional(T.string),
	type: T.optional(T.string),
	profilePic: T.optional(T.string),
	connected: T.optional(T.boolean),
	following: T.optional(T.boolean)
})
export type ProfileOverlay = T.TypeOf<typeof tProfileOverlay>

// Contact response types
export const tContactOutput = T.struct({
	id: T.string,
	abId: T.string,
	uid: T.string,
	etag: T.string,
	fn: T.optional(T.string),
	n: T.optional(tContactName),
	emails: T.optional(T.array(tTypedValue)),
	phones: T.optional(T.array(tTypedValue)),
	org: T.optional(T.string),
	title: T.optional(T.string),
	note: T.optional(T.string),
	photo: T.optional(T.string),
	profileIdTag: T.optional(T.string),
	profile: T.optional(tProfileOverlay),
	/** Set when the stored vCard blob could not be parsed. Clients should render
	 * "record unreadable" rather than treating an empty projection as authoritative. */
	parseError: T.optional(T.string),
	createdAt: T.string,
	updatedAt: T.string
})
export type ContactOutput = T.TypeOf<typeof tContactOutput>

export const tContactListItem = T.struct({
	id: T.string,
	abId: T.string,
	uid: T.string,
	etag: T.string,
	fn: T.optional(T.string),
	email: T.optional(T.string),
	tel: T.optional(T.string),
	org: T.optional(T.string),
	photo: T.optional(T.string),
	profileIdTag: T.optional(T.string),
	profile: T.optional(tProfileOverlay),
	updatedAt: T.string
})
export type ContactListItem = T.TypeOf<typeof tContactListItem>

export const tContactList = T.array(tContactListItem)
export type ContactList = T.TypeOf<typeof tContactList>

// Contact request types
/**
 * Body for POST (create) and PUT (replace).
 * Field absence means "leave empty" — no merge semantics on full replace.
 */
export interface ContactInput {
	uid?: string
	fn?: string
	n?: ContactName
	emails?: TypedValue[]
	phones?: TypedValue[]
	org?: string
	title?: string
	note?: string
	photo?: string
	profileIdTag?: string
}

/**
 * Body for PATCH. Each field uses three-state semantics:
 * - omitted (field uses `?:`): leave alone
 * - `null`: clear the value
 * - value: replace the value
 */
export type Patch<T> = T | null

export interface ContactPatch {
	fn?: Patch<string>
	n?: Patch<ContactName>
	emails?: Patch<TypedValue[]>
	phones?: Patch<TypedValue[]>
	org?: Patch<string>
	title?: Patch<string>
	note?: Patch<string>
	photo?: Patch<string>
	profileIdTag?: Patch<string>
}

export interface ListContactsQuery {
	q?: string
	cursor?: string
	limit?: number
}

// Address book types
export const tAddressBookOutput = T.struct({
	id: T.string,
	name: T.string,
	description: T.optional(T.string),
	ctag: T.string,
	createdAt: T.string,
	updatedAt: T.string
})
export type AddressBookOutput = T.TypeOf<typeof tAddressBookOutput>

export const tAddressBookList = T.array(tAddressBookOutput)
export type AddressBookList = T.TypeOf<typeof tAddressBookList>

export interface AddressBookCreate {
	name: string
	description?: string
}

export interface AddressBookPatch {
	name?: Patch<string>
	description?: Patch<string>
}

// Import
export type ImportConflictMode = 'skip' | 'replace' | 'add'

export const tImportContactsError = T.struct({
	index: T.number,
	uid: T.optional(T.string),
	message: T.string
})
export type ImportContactsError = T.TypeOf<typeof tImportContactsError>

export const tImportContactsResult = T.struct({
	total: T.number,
	imported: T.number,
	updated: T.number,
	skipped: T.number,
	errors: T.array(tImportContactsError)
})
export type ImportContactsResult = T.TypeOf<typeof tImportContactsResult>

// ============================================================================
// CALENDAR / CALDAV ENDPOINTS
// ============================================================================

/** iCalendar ATTENDEE / ORGANIZER reference (CAL-ADDRESS URI like mailto:…). */
export const tAttendee = T.struct({
	address: T.string,
	cn: T.optional(T.string),
	/** PARTSTAT — RFC 5545 standard values: `ACCEPTED`, `DECLINED`, `TENTATIVE`,
	 *  `NEEDS-ACTION`, `DELEGATED`. Kept as string because RFC 5545 permits
	 *  iana-token / x-name extensions from imported calendars. */
	partstat: T.optional(T.string),
	/** ROLE — RFC 5545 standard values: `CHAIR`, `REQ-PARTICIPANT`,
	 *  `OPT-PARTICIPANT`, `NON-PARTICIPANT`. Extensions allowed (see above). */
	role: T.optional(T.string),
	rsvp: T.optional(T.boolean)
})
export type Attendee = T.TypeOf<typeof tAttendee>

/** VALARM reminder. Trigger is raw RFC 5545 value (`-PT15M`, absolute DATE-TIME, …). */
export const tAlarm = T.struct({
	/** ACTION: AUDIO / DISPLAY / EMAIL. */
	action: T.optional(T.string),
	trigger: T.optional(T.string),
	description: T.optional(T.string)
})
export type Alarm = T.TypeOf<typeof tAlarm>

// Calendar collection
export const tCalendarOutput = T.struct({
	id: T.string,
	name: T.string,
	description: T.optional(T.string),
	color: T.optional(T.string),
	/** IANA timezone identifier (e.g. `Europe/Budapest`). Not a TZ abbreviation. */
	timezone: T.optional(T.string),
	/** CSV of supported components, e.g. `"VEVENT,VTODO"`. */
	components: T.string,
	ctag: T.string,
	createdAt: T.string,
	updatedAt: T.string
})
export type CalendarOutput = T.TypeOf<typeof tCalendarOutput>

export const tCalendarList = T.array(tCalendarOutput)
export type CalendarList = T.TypeOf<typeof tCalendarList>

export interface CalendarCreate {
	name: string
	description?: string
	color?: string
	timezone?: string
	/** Defaults to both `VEVENT` + `VTODO` if omitted. */
	components?: string[]
}

export interface CalendarPatch {
	name?: Patch<string>
	description?: Patch<string>
	color?: Patch<string>
	timezone?: Patch<string>
	components?: Patch<string[]>
}

// Calendar object — write (one of `event` / `todo` populated)
export interface EventInput {
	summary?: string
	description?: string
	location?: string
	/** ISO-8601. `allDay=true` uses `VALUE=DATE` semantics. */
	dtstart?: string
	dtend?: string
	allDay?: boolean
	rrule?: string
	/** EXDATE exclusions on the master (ISO-8601); occurrences matching these are skipped. */
	exdate?: string[]
	status?: string
	organizer?: string
	attendees?: Attendee[]
	categories?: string[]
	alarms?: Alarm[]
}

export interface TodoInput {
	summary?: string
	description?: string
	dtstart?: string
	due?: string
	completed?: string
	/** 0–9 (0=undefined, 1=high, 9=low). */
	priority?: number
	status?: string
	rrule?: string
	categories?: string[]
	alarms?: Alarm[]
}

/** PATCH body: omitted fields keep their stored value; `todo.completed: null` clears it. */
export interface CalendarObjectPatch {
	event?: EventInput
	todo?: Omit<TodoInput, 'completed'> & { completed?: string | null }
}

export interface CalendarObjectInput {
	uid?: string
	/** RECURRENCE-ID (ISO-8601) when writing a recurrence-override row; omitted for the master. */
	recurrenceId?: string
	event?: EventInput
	todo?: TodoInput
}

// Calendar object — read (unified VEVENT + VTODO shape)
export const tCalendarObjectOutput = T.struct({
	id: T.string,
	calId: T.string,
	uid: T.string,
	etag: T.string,
	/** `VEVENT` or `VTODO`. */
	component: T.string,
	summary: T.optional(T.string),
	description: T.optional(T.string),
	location: T.optional(T.string),
	dtstart: T.optional(T.string),
	dtend: T.optional(T.string),
	allDay: T.optional(T.boolean),
	status: T.optional(T.string),
	priority: T.optional(T.number),
	organizer: T.optional(T.string),
	rrule: T.optional(T.string),
	/** RECURRENCE-ID (ISO-8601) for override rows; absent on masters. */
	recurrenceId: T.optional(T.string),
	/** EXDATE list (ISO-8601) on masters; absent on overrides. */
	exdate: T.optional(T.array(T.string)),
	attendees: T.optional(T.array(tAttendee)),
	categories: T.optional(T.array(T.string)),
	alarms: T.optional(T.array(tAlarm)),
	/** Set when the stored iCalendar blob could not be parsed. */
	parseError: T.optional(T.string),
	createdAt: T.string,
	updatedAt: T.string
})
export type CalendarObjectOutput = T.TypeOf<typeof tCalendarObjectOutput>

export const tCalendarObjectListItem = T.struct({
	id: T.string,
	calId: T.string,
	uid: T.string,
	etag: T.string,
	component: T.string,
	summary: T.optional(T.string),
	location: T.optional(T.string),
	dtstart: T.optional(T.string),
	dtend: T.optional(T.string),
	allDay: T.optional(T.boolean),
	status: T.optional(T.string),
	priority: T.optional(T.number),
	rrule: T.optional(T.string),
	recurrenceId: T.optional(T.string),
	exdate: T.optional(T.array(T.string)),
	categories: T.optional(T.array(T.string)),
	updatedAt: T.string
})
export type CalendarObjectListItem = T.TypeOf<typeof tCalendarObjectListItem>

export const tCalendarObjectList = T.array(tCalendarObjectListItem)
export type CalendarObjectList = T.TypeOf<typeof tCalendarObjectList>

export const tCalendarObjectOutputList = T.array(tCalendarObjectOutput)
export type CalendarObjectOutputList = T.TypeOf<typeof tCalendarObjectOutputList>

/**
 * Body for POST /calendars/:calId/objects/:uid/split. Atomically forks a recurring
 * series at `splitAt`: applies `masterPatch` to the existing master, soft-deletes
 * every override with `recurrenceId >= splitAt`, then creates a new master from
 * `tail` (its `uid` is server-minted). All three steps commit in one transaction.
 */
export interface SplitSeriesRequest {
	/** RECURRENCE-ID of the first occurrence belonging to the new tail series (ISO-8601). */
	splitAt: string
	/** Patch applied to the existing master. Typically sets `event.rrule` to a
	 *  client-computed UNTIL-bounded rule. Optional — omit for no master change. */
	masterPatch?: CalendarObjectInput
	/** Full input for the new tail master. `uid` is ignored; server mints a fresh one. */
	tail: CalendarObjectInput
}

export const tSplitSeriesResponse = T.struct({
	master: tCalendarObjectOutput,
	tail: tCalendarObjectOutput
})
export type SplitSeriesResponse = T.TypeOf<typeof tSplitSeriesResponse>

export interface ListCalendarObjectsQuery {
	/** Restrict to `VEVENT` or `VTODO`. */
	component?: 'VEVENT' | 'VTODO'
	q?: string
	/** Time-range start as ISO-8601. */
	start?: string
	/** Time-range end as ISO-8601. */
	end?: string
	cursor?: string
	limit?: number
	/** `exceptions`: include recurrence-override rows (each with a `recurrenceId`) alongside masters. */
	include?: 'exceptions'[]
}

// vim: ts=4
