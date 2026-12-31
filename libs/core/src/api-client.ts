// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as T from '@symbion/runtype'

import { type ApiFetchResult, apiFetchHelper, FetchError, fetchErrorFromResponse } from './api.js'
import * as Types from './api-types.js'
import { jwtExpiryDate } from './jwt.js'
import { getInstanceUrl } from './urls.js'

// Aborts are signaled via DOMException('AbortError'), not UploadError.
export type UploadErrorKind =
	'auth' | 'forbidden' | 'too_large' | 'server' | 'network' | 'invalid_response'

export class UploadError extends Error {
	readonly status?: number
	readonly statusText?: string
	readonly kind: UploadErrorKind
	/** Backend error code from the `{ error: { code } }` envelope, when present. */
	readonly apiErrorCode?: string
	/** Backend human message from `{ error: { message } }`, when present. */
	readonly detail?: string
	constructor(
		kind: UploadErrorKind,
		message: string,
		status?: number,
		statusText?: string,
		apiErrorCode?: string,
		detail?: string
	) {
		super(message)
		this.name = 'UploadError'
		this.kind = kind
		this.status = status
		this.statusText = statusText
		this.apiErrorCode = apiErrorCode
		this.detail = detail
	}

	static kindFromHttpStatus(status: number): UploadErrorKind {
		if (status === 401) return 'auth'
		if (status === 403) return 'forbidden'
		if (status === 413) return 'too_large'
		if (status >= 500) return 'server'
		return 'invalid_response'
	}
}

export interface AuthErrorInfo {
	idTag: string
	/** Set when the failing client holds a hatted token (`contextKey(idTag, hat)`). */
	hat?: string
	httpStatus: number
	apiErrorCode?: string
}
/** Result a handler may return so the failed request can be retried. */
export interface AuthRecovery {
	/** Fresh token to retry the failed request with, when recovery succeeded. */
	token?: string
	/** True when the handler terminally handled a dead session (toast + redirect
	 *  already shown); the failing request should reject quietly. */
	handled?: boolean
}
export type AuthErrorHandler = (
	info: AuthErrorInfo
) => undefined | Promise<AuthRecovery | undefined>

let authErrorHandler: AuthErrorHandler | undefined

/** Register a process-wide handler invoked when an authenticated request fails
 *  with HTTP 401 using the client's own (non-scoped) token. Pass undefined to clear. */
export function setAuthErrorHandler(handler: AuthErrorHandler | undefined): void {
	authErrorHandler = handler
}

/** Wire params for `GET /search`, shared so a new filter cannot reach only one of
 *  the two `search` methods that send them. */
function searchQueryParams(query: Types.SearchQuery) {
	return {
		q: query.q,
		kind: query.kind,
		contentId: query.contentId,
		contentType: query.contentType,
		tags: query.tags,
		conv: query.conv,
		limit: query.limit,
		cursor: query.cursor
	}
}

/**
 * Options for creating an API client
 */
export interface ApiClientOpts {
	/** Authentication token (optional, can be provided per-request) */
	authToken?: string
	/** Identity tag of the tenant */
	idTag: string
	/** Community whose hat the client's token was minted under; reported to the
	 *  auth-error handler so a hatted 401 re-handshakes instead of refreshing. */
	hat?: string
}

type QueryParams = Record<string, string | number | boolean | string[] | undefined>

/**
 * Follows `next` through every page of a cursor-paged list and returns all items. For lists
 * the UI shows whole (site-admin tenants, IDP identities, shares). `maxPages` (default 100)
 * bounds a runaway loop: hitting it with pages left throws rather than returning a silently
 * partial list. `signal` aborts between pages (rejects with its AbortError).
 */
export async function fetchAll<T>(
	page: (cursor: string | undefined) => Promise<ApiFetchResult<T[]>>,
	opts?: { maxPages?: number; signal?: AbortSignal }
): Promise<T[]> {
	const maxPages = opts?.maxPages ?? 100
	const items: T[] = []
	let cursor: string | undefined
	for (let i = 0; i < maxPages; i++) {
		opts?.signal?.throwIfAborted()
		const res = await page(cursor)
		items.push(...res.data)
		cursor = res.meta.next
		if (!cursor) return items
	}
	throw new Error(`fetchAll: more than ${maxPages} pages`)
}

/** `GET /notifications` filters; `kind` is a prefix (`action.`, `security.login`, …). */
export interface ListNotificationsQuery {
	unread?: boolean
	archived?: boolean
	kind?: string
	cursor?: string
	limit?: number
}

const tListNotificationsResult = T.array(Types.tNotification).skipInvalid()

/** `GET /notifications/count`: `unseen` is the badge, `pending` the open decisions. */
export const tNotificationCounts = T.struct({
	unread: T.number,
	unseen: T.number,
	pending: T.number
})
export type NotificationCounts = T.TypeOf<typeof tNotificationCounts>

/** `GET /me/summary`: absent fields are not applicable to the caller on that node. */
export const tMeSummary = T.struct({
	activity: T.optional(T.record(T.struct({ count: T.number, latestAt: T.optional(T.string) }))),
	knocks: T.optional(T.number),
	notifications: T.optional(tNotificationCounts),
	connRequests: T.optional(
		T.struct({ members: T.optional(T.number), partners: T.optional(T.number) })
	),
	unreadConversations: T.optional(T.number)
})
export type MeSummary = T.TypeOf<typeof tMeSummary>

/** Default upload profile; mirrors the backend's `DEFAULT_PROFILE` (cloudillo-file preset.rs). */
export const DEFAULT_UPLOAD_PROFILE = 'standard'

/** GET /me/full on `idTag`'s own node; without `authToken` the node serves only public data. */
export function fetchRemoteFullProfile(idTag: string, authToken?: string) {
	return apiFetchHelper<Types.ProfileKeys, unknown>(idTag, 'GET', '/me/full', {
		type: Types.tProfileKeys,
		authToken
	})
}

/**
 * Type-safe API client for Cloudillo backend
 *
 * Provides strongly-typed methods for all API endpoints with automatic
 * response validation using runtype.
 *
 * List naming: `list` returns the first page as a bare array, `listPaginated` returns
 * `{ data, meta }` (cursor in `meta.next`), `listAll` follows every page via `fetchAll`.
 *
 * @example
 * ```typescript
 * const api = createApiClient({
 *   idTag: 'alice',
 *   authToken: 'jwt-token'
 * })
 *
 * // Login
 * const result = await api.auth.login({
 *   idTag: 'alice',
 *   password: 'secret'
 * })
 *
 * // Create action
 * const action = await api.actions.create({
 *   type: 'POST',
 *   content: 'Hello world!'
 * })
 * ```
 */
export class ApiClient {
	private opts: ApiClientOpts
	/** When `opts.authToken` dies. Undefined = no known expiry (never reaped). */
	private authExpiresAt?: Date
	/**
	 * Whether this client stands for a logged-in session, as opposed to a
	 * guest/anonymous one. Stays true when the token is dropped for having
	 * expired, and only goes false on an explicit `setAuthToken(undefined)` —
	 * that distinction is what lets an expired session still reach 401 recovery.
	 */
	private authenticatedClient: boolean

	constructor(opts: ApiClientOpts) {
		this.opts = opts
		this.authExpiresAt = jwtExpiryDate(opts.authToken)
		this.authenticatedClient = !!opts.authToken
	}

	/**
	 * Get the idTag of the tenant this API client is configured for
	 */
	get idTag(): string {
		return this.opts.idTag
	}

	/**
	 * Update the auth token used by subsequent requests, and with it the instant
	 * the client stops considering itself authenticated. `expiresAt` defaults to
	 * the token's own `exp` claim, so callers cannot forget it; pass one only
	 * where a different rule applies (a lifetime handed down by the shell, say).
	 * Clearing the token clears the expiry too.
	 *
	 * Token reads happen lazily inside `request()` / `requestWithMeta()`, so
	 * mutating it here is safe — in-flight requests keep the value they captured;
	 * future requests pick up the new one. Lets `useApi` keep one client across
	 * JWT rotations (the client's identity stays referentially stable, which
	 * matters for any `useEffect`/`useMemo` that depends on the api object).
	 */
	setAuthToken(token: string | undefined, expiresAt?: Date): void {
		this.opts.authToken = token
		this.authExpiresAt = token ? (expiresAt ?? jwtExpiryDate(token)) : undefined
		this.authenticatedClient = !!token
	}

	/**
	 * The token to authenticate with, or undefined when there is none — the one
	 * place expiry is checked. An expired token is dropped here (lazily, on
	 * read), so a client that outlives its token stops sending it rather than
	 * collecting 401s.
	 */
	getAuthToken(): string | undefined {
		if (this.authExpiresAt && this.authExpiresAt.getTime() <= Date.now()) {
			this.opts.authToken = undefined
			this.authExpiresAt = undefined
		}
		return this.opts.authToken
	}

	/** Raw-body upload over XHR (fetch has no upload progress); rejects with UploadError,
	 *  or DOMException('AbortError') on abort */
	private xhrUpload<R>(
		method: 'POST' | 'PUT',
		url: string,
		fileData: Blob | File | ArrayBuffer,
		contentType: string | undefined,
		decoder: T.Type<R>,
		headers: Record<string, string>,
		options?: { onProgress?: (pct: number) => void; signal?: AbortSignal }
	): Promise<R> {
		return new Promise<R>((resolve, reject) => {
			const xhr = new XMLHttpRequest()
			xhr.open(method, url)
			const type =
				contentType ||
				(fileData instanceof Blob && fileData.type) ||
				'application/octet-stream'
			xhr.setRequestHeader('Content-Type', type)
			for (const [k, v] of Object.entries(headers)) xhr.setRequestHeader(k, v)
			const authToken = this.getAuthToken()
			if (authToken) {
				xhr.setRequestHeader('Authorization', `Bearer ${authToken}`)
			}
			xhr.withCredentials = true

			let abortListener: (() => void) | undefined
			let progressListener: ((e: ProgressEvent) => void) | undefined
			const cleanup = () => {
				if (abortListener && options?.signal) {
					options.signal.removeEventListener('abort', abortListener)
					abortListener = undefined
				}
				if (progressListener) {
					xhr.upload.removeEventListener('progress', progressListener)
					progressListener = undefined
				}
			}

			if (options?.onProgress) {
				progressListener = (e) => {
					if (e.lengthComputable) {
						options.onProgress!(Math.round((e.loaded / e.total) * 100))
					}
				}
				xhr.upload.addEventListener('progress', progressListener)
			}

			xhr.addEventListener('load', () => {
				cleanup()
				if (xhr.status < 200 || xhr.status >= 300) {
					let apiErrorCode: string | undefined
					let detail: string | undefined
					try {
						const body = JSON.parse(xhr.responseText)
						if (body && typeof body === 'object' && body.error) {
							apiErrorCode = body.error.code
							if (body.error.message) detail = body.error.message
						}
					} catch (_e) {
						// non-JSON / no structured error — fall back to status text
					}
					const msg = detail || `Upload failed: ${xhr.status} ${xhr.statusText}`
					const kind = UploadError.kindFromHttpStatus(xhr.status)
					return reject(
						new UploadError(kind, msg, xhr.status, xhr.statusText, apiErrorCode, detail)
					)
				}
				try {
					const result = JSON.parse(xhr.response)
					const decoded = T.decode(decoder, result.data, {
						coerceDate: true,
						unknownFields: 'drop'
					})
					if (T.isErr(decoded)) {
						return reject(
							new UploadError(
								'invalid_response',
								`Invalid response: ${decoded.err.map((e) => e.error).join(', ')}`
							)
						)
					}
					resolve(decoded.ok)
				} catch (err) {
					reject(new UploadError('invalid_response', (err as Error).message))
				}
			})
			xhr.addEventListener('error', () => {
				cleanup()
				reject(new UploadError('network', 'Network error'))
			})
			xhr.addEventListener('abort', () => {
				cleanup()
				reject(new DOMException('Aborted', 'AbortError'))
			})

			if (options?.signal) {
				if (options.signal.aborted) {
					xhr.abort()
					return reject(new DOMException('Aborted', 'AbortError'))
				}
				abortListener = () => xhr.abort()
				options.signal.addEventListener('abort', abortListener, { once: true })
			}

			xhr.send(fileData as Blob | ArrayBuffer)
		})
	}

	/**
	 * True when this client holds a token that has not expired. Pure — unlike
	 * `getAuthToken()` it does NOT reap. React callers compute this during render
	 * (`useApi()` in libs/react/src/hooks.tsx), where dropping the token as a
	 * side effect would lose it with nothing scheduling a re-render; the reaping
	 * stays on the request path.
	 */
	hasValidToken(): boolean {
		if (!this.opts.authToken) return false
		return !this.authExpiresAt || this.authExpiresAt.getTime() > Date.now()
	}

	private async handleAuthError(
		err: unknown,
		perRequestToken: string | undefined
	): Promise<AuthRecovery | undefined> {
		if (
			authErrorHandler &&
			err instanceof FetchError &&
			err.httpStatus === 401 && // 401 only — never 403 (permission denials stay errors)
			!perRequestToken && // used the client's own token, not a scoped per-request token
			// Deliberately NOT getAuthToken(): the question is "does this client
			// stand for a session", and an expired token is the very case recovery
			// exists for. Gating on the live token returns those 401s unrecovered.
			this.authenticatedClient // authenticated client only — excludes guest/anonymous clients
		) {
			const recovery = await authErrorHandler({
				idTag: this.opts.idTag,
				hat: this.opts.hat,
				httpStatus: err.httpStatus,
				apiErrorCode: err.apiErrorCode
			})
			return recovery ?? undefined
		}
		return undefined
	}

	/**
	 * Make a request with automatic response validation
	 */
	async request<Res>(
		method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
		path: string,
		responseType: T.Type<Res>,
		options?: {
			data?: unknown
			query?: QueryParams
			authToken?: string
			requestId?: string
			headers?: Record<string, string>
			skipAuthRecovery?: boolean
			signal?: AbortSignal
		}
	): Promise<Res> {
		const send = (authToken: string | undefined) =>
			apiFetchHelper<Res, unknown>(this.opts.idTag, method, path, {
				type: responseType,
				data: options?.data,
				query: options?.query,
				authToken,
				requestId: options?.requestId,
				headers: options?.headers,
				signal: options?.signal
			})
		return this.withAuthRecovery(send, options)
	}

	/**
	 * Make a request and return the envelope metadata (`next`, `total`)
	 */
	async requestWithMeta<Res>(
		method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
		path: string,
		responseType: T.Type<Res>,
		options?: {
			data?: unknown
			query?: QueryParams
			authToken?: string
			requestId?: string
			skipAuthRecovery?: boolean
			signal?: AbortSignal
		}
	): Promise<ApiFetchResult<Res>> {
		const send = (authToken: string | undefined) =>
			apiFetchHelper<Res, unknown>(this.opts.idTag, method, path, {
				type: responseType,
				data: options?.data,
				query: options?.query,
				authToken,
				requestId: options?.requestId,
				returnMeta: true,
				signal: options?.signal
			})
		return this.withAuthRecovery(send, options)
	}

	/** Sends with the current token; on an auth error, refreshes once and retries */
	private async withAuthRecovery<R>(
		send: (authToken: string | undefined) => Promise<R>,
		options?: { authToken?: string; skipAuthRecovery?: boolean; signal?: AbortSignal }
	): Promise<R> {
		try {
			return await send(options?.authToken || this.getAuthToken())
		} catch (err) {
			// A cancelled request never reached a verdict, so there is nothing to
			// recover from — and a token refresh per superseded keystroke would cost
			// more than the request it replaced.
			if (options?.signal?.aborted) throw err
			if (options?.skipAuthRecovery) throw err
			const recovery = await this.handleAuthError(err, options?.authToken)
			if (recovery?.token) {
				this.setAuthToken(recovery.token)
				return await send(recovery.token) // single retry with the refreshed token
			}
			if (recovery?.handled && err instanceof FetchError) {
				err.sessionExpired = true // recovery already redirected — caller should reject quietly
			}
			throw err // preserve existing behaviour — callers still see the FetchError
		}
	}

	// ========================================================================
	// AUTH ENDPOINTS
	// ========================================================================

	/** Authentication endpoints */
	auth = {
		/** POST /auth/login - User login with password; may answer with a TOTP step */
		login: (data: Types.LoginRequest) =>
			this.request('POST', '/auth/login', Types.tLoginResponse, { data }),

		/** POST /auth/login/mfa - Finish a login (or forced enrollment) with a TOTP code.
		 *  403 on a wrong code (token still live), 410 once the token is gone (expired,
		 *  out of attempts, or account locked): the password step must be repeated. */
		loginMfa: (data: Types.LoginMfaRequest) =>
			this.request('POST', '/auth/login/mfa', Types.tLoginResult, { data }),

		/** POST /auth/logout - User logout */
		logout: (data?: { apiKey?: string; everywhere?: boolean }) =>
			this.request('POST', '/auth/logout', T.nullValue, { data: data ?? {} }),

		/** POST /auth/session/renew - Renew the current session's login token; 401 without one */
		getLoginToken: () =>
			this.request('POST', '/auth/session/renew', Types.tLoginResult, {
				skipAuthRecovery: true
			}),

		/** POST /auth/login/init - Unauthenticated login bootstrap (400 with a session) */
		loginInit: () =>
			this.request('POST', '/auth/login/init', Types.tLoginInitResult, { data: {} }),

		/** POST /auth/access-token - Get access token */
		getAccessToken: (data?: { scope?: string; token?: string }) =>
			this.request('POST', '/auth/access-token', Types.tAccessTokenResult, {
				data: data ?? {}
			}),

		/**
		 * POST /auth/access-token {refId} - Exchange ref for scoped access token (unauthenticated).
		 * `refresh` spends no use only when `token` (a still-live token from this same ref) rides as
		 * Bearer; a 401 for it is thrown, leaving redeeming to the caller. An expired (clock skew
		 * included) or absent `token` is not sent, so the request redeems the link and spends a use.
		 * No auth recovery: a failed ref exchange never means the home session died.
		 */
		getAccessTokenByRef: (refId: string, options?: { refresh?: boolean; token?: string }) => {
			const token = options?.token
			const exp = token ? jwtExpiryDate(token) : undefined
			const live = !!exp && exp.getTime() > Date.now()
			return this.request('POST', '/auth/access-token', Types.tRefAccessTokenResult, {
				data: { refId, refresh: options?.refresh },
				...(live ? { authToken: token } : {}),
				skipAuthRecovery: true
			})
		},

		/** POST /auth/access-token {via, scope} - Get scoped token via cross-document link */
		getAccessTokenVia: (via: string, scope: string) =>
			this.request('POST', '/auth/access-token', Types.tRefAccessTokenResult, {
				data: { via, scope }
			}),

		/** POST /auth/proxy-token - Get proxy token for federation (optionally wearing a hat) */
		getProxyToken: (idTag?: string, opts?: { hat?: string }) =>
			this.request('POST', '/auth/proxy-token', Types.tProxyTokenResult, {
				data: { idTag, hat: opts?.hat }
			}),

		/** GET /notifications/vapid-key - Get VAPID public key for push notifications */
		getVapidPublicKey: () =>
			this.request('GET', '/notifications/vapid-key', Types.tGetVapidResult),

		/** POST /auth/password - Change password; older sessions are cut, so install the
		 *  returned fresh `token` (and `apiKey`, re-minted only with `remember: true`) */
		changePassword: (data: Types.PasswordChangeRequest) =>
			this.request('POST', '/auth/password', Types.tLoginResult, { data }),

		/** POST /auth/password/set - Set password using a reference token */
		setPassword: (data: Types.SetPasswordRequest) =>
			this.request('POST', '/auth/password/set', Types.tSetPasswordResult, { data }),

		/** GET /auth/totp - TOTP mode (server `auth.mfa`) and own enrollment */
		getTotp: () => this.request('GET', '/auth/totp', Types.tTotpStatus),

		/** POST /auth/totp/enroll - Start enrollment (403 mode off, 409 already enrolled) */
		totpEnrollStart: () =>
			this.request('POST', '/auth/totp/enroll', Types.tTotpEnrollResult, { data: {} }),

		/** POST /auth/totp/confirm - Confirm enrollment with a code */
		totpEnrollConfirm: (data: { code: string }) =>
			this.request('POST', '/auth/totp/confirm', Types.tTotpStatus, { data }),

		/** DELETE /auth/totp - Disable TOTP (403 wrong code or mode `required`) */
		totpDisable: (data: { code: string }) =>
			this.request('DELETE', '/auth/totp', Types.tTotpStatus, { data }),

		/** POST /auth/password/reset - Request password reset email */
		forgotPassword: (data: Types.ForgotPasswordRequest) =>
			this.request('POST', '/auth/password/reset', Types.tPasswordResetResponse, { data }),

		// ====================================================================
		// WEBAUTHN ENDPOINTS
		// ====================================================================

		/** GET /auth/passkeys - List WebAuthn credentials */
		listWebAuthnCredentials: () =>
			this.request('GET', '/auth/passkeys', Types.tWebAuthnCredentialList),

		/** POST /auth/passkeys/challenge - Get WebAuthn registration challenge (403 without
		 *  `reauth`) */
		getWebAuthnRegChallenge: (reauth?: Types.ReauthRequest) =>
			this.request('POST', '/auth/passkeys/challenge', Types.tWebAuthnRegChallengeResult, {
				data: { reauth }
			}),

		/** POST /auth/passkeys - Register new WebAuthn credential */
		registerWebAuthnCredential: (data: Types.WebAuthnRegisterRequest) =>
			this.request('POST', '/auth/passkeys', Types.tWebAuthnCredential, { data }),

		/** DELETE /auth/passkeys/{passkeyId} - Delete WebAuthn credential */
		deleteWebAuthnCredential: (credentialId: string) =>
			this.request(
				'DELETE',
				`/auth/passkeys/${encodeURIComponent(credentialId)}`,
				T.nullValue
			),

		/** POST /auth/login/passkey/challenge - Get WebAuthn login challenge (public) */
		getWebAuthnLoginChallenge: () =>
			this.request(
				'POST',
				'/auth/login/passkey/challenge',
				Types.tWebAuthnLoginChallengeResult,
				{ data: {} }
			),

		/** POST /auth/login/passkey - Authenticate with WebAuthn */
		webAuthnLogin: (data: Types.WebAuthnLoginRequest) =>
			this.request('POST', '/auth/login/passkey', Types.tLoginResult, { data }),

		// ====================================================================
		// API KEY ENDPOINTS
		// ====================================================================

		/** GET /auth/api-keys - List API keys */
		listApiKeys: () => this.request('GET', '/auth/api-keys', Types.tApiKeyList),

		/** POST /auth/api-keys - Create new API key */
		createApiKey: (data: Types.CreateApiKeyRequest) =>
			this.request('POST', '/auth/api-keys', Types.tCreateApiKeyResult, { data }),

		/** PATCH /auth/api-keys/{keyId} - Update API key (name, scopes) */
		updateApiKey: (keyId: string, data: Types.UpdateApiKeyRequest) =>
			this.request('PATCH', `/auth/api-keys/${keyId}`, Types.tApiKeyListItem, { data }),

		/** DELETE /auth/api-keys/{keyId} - Delete API key */
		deleteApiKey: (keyId: string) =>
			this.request('DELETE', `/auth/api-keys/${keyId}`, T.nullValue),

		/** GET /auth/member-api-keys - The caller's member-bound keys plus every community key */
		listMemberApiKeys: () => this.request('GET', '/auth/member-api-keys', Types.tApiKeyList),

		/** POST /auth/member-api-keys - Create a member-bound or community-owned key (leader) */
		createMemberApiKey: (data: Types.CreateMemberApiKeyRequest) =>
			this.request('POST', '/auth/member-api-keys', Types.tCreateApiKeyResult, { data }),

		/** PATCH /auth/member-api-keys/{keyId} - Update a member or community key (no reauth) */
		updateMemberApiKey: (keyId: string, data: Types.UpdateApiKeyRequest) =>
			this.request('PATCH', `/auth/member-api-keys/${keyId}`, Types.tApiKeyListItem, {
				data
			}),

		/** DELETE /auth/member-api-keys/{keyId} - Delete a member or community key */
		deleteMemberApiKey: (keyId: string) =>
			this.request('DELETE', `/auth/member-api-keys/${keyId}`, T.nullValue),

		/** POST /auth/api-keys/{keyId}/roll - New secret, same key; reauth when unscoped */
		rollApiKey: (keyId: string, data: Types.RollApiKeyRequest = {}) =>
			this.request('POST', `/auth/api-keys/${keyId}/roll`, Types.tCreateApiKeyResult, {
				data
			}),

		/** POST /auth/member-api-keys/{keyId}/roll - New secret for a member or community key */
		rollMemberApiKey: (keyId: string) =>
			this.request('POST', `/auth/member-api-keys/${keyId}/roll`, Types.tCreateApiKeyResult),

		/** GET /auth/member-api-keys/{keyId}/audit - A member or community key's events (no IPs) */
		listMemberApiKeyAudit: (keyId: string, query?: Types.AuditListQuery) =>
			this.requestWithMeta(
				'GET',
				`/auth/member-api-keys/${keyId}/audit`,
				Types.tAdminAuditListResult,
				{ query: query as Record<string, string | number | boolean | undefined> }
			),

		// ====================================================================
		// SIGNING KEYS (owner only)
		// ====================================================================

		/** GET /auth/signing-keys - All profile signing keys, revoked ones too */
		listSigningKeys: () => this.request('GET', '/auth/signing-keys', Types.tSigningKeyList),

		/** POST /auth/signing-keys/rotate - New active key; the old one becomes verify-only */
		rotateSigningKey: () => this.request('POST', '/auth/signing-keys/rotate', Types.tAuthKey),

		/** POST /auth/signing-keys/{keyId}/revoke - 409 when it is the last active key */
		revokeSigningKey: (keyId: string) =>
			this.request(
				'POST',
				`/auth/signing-keys/${encodeURIComponent(keyId)}/revoke`,
				T.nullValue
			),

		// ====================================================================
		// DATA EXPORT (tenant itself)
		// ====================================================================

		/** POST /export - Start a full data export (409 if one is pending) */
		requestExport: () => this.request('POST', '/export', Types.tExportStatus),

		/** GET /export - Current export status; 404 when there is none */
		getExport: () => this.request('GET', '/export', Types.tExportStatus),

		/** GET /export/download - The ready export as a ZIP Blob; save with `downloadBlob` */
		downloadExport: (opts?: { signal?: AbortSignal }): Promise<Blob> => {
			// Raw fetch: the body is a Blob, which apiFetchHelper can't return
			const url = `${getInstanceUrl(this.opts.idTag)}/api/export/download`
			return this.withAuthRecovery(async (token) => {
				const res = await fetch(url, {
					headers: token ? { Authorization: `Bearer ${token}` } : {},
					signal: opts?.signal
				})
				if (!res.ok) throw fetchErrorFromResponse(res.status, await res.text())
				return res.blob()
			}, opts)
		},

		/** GET /auth/audit - The caller's own audit log (owner only) */
		listAudit: (query?: Types.AuditListQuery) =>
			this.requestWithMeta('GET', '/auth/audit', Types.tAuditListResult, {
				query: query as Record<string, string | number | boolean | undefined>
			}),

		/** POST /auth/access-token {apiKey} - Exchange API key for access token (unauthenticated) */
		getAccessTokenByApiKey: (apiKey: string) =>
			this.request('POST', '/auth/access-token', Types.tAccessTokenResult, {
				data: { apiKey }
			}),

		// ====================================================================
		// QR LOGIN ENDPOINTS
		// ====================================================================

		/** POST /auth/login/qr - Create QR login session */
		initQrLogin: () =>
			this.request('POST', '/auth/login/qr', Types.tQrLoginInitResult, { data: {} }),

		/** GET /auth/login/qr/{sessionId} - Poll QR login status */
		getQrLoginStatus: (sessionId: string, secret: string) =>
			this.request(
				'GET',
				`/auth/login/qr/${encodeURIComponent(sessionId)}`,
				Types.tQrLoginStatusResult,
				{ headers: { 'Cloudillo-QR-Secret': secret } }
			),

		/** GET /auth/login/qr/{sessionId}/details - Get desktop browser info for approval */
		getQrLoginDetails: (sessionId: string) =>
			this.request(
				'GET',
				`/auth/login/qr/${encodeURIComponent(sessionId)}/details`,
				Types.tQrLoginDetailsResult
			),

		/** POST /auth/login/qr/{sessionId}/respond - Approve or deny QR login */
		respondQrLogin: (sessionId: string, data: Types.QrLoginRespondRequest) =>
			this.request(
				'POST',
				`/auth/login/qr/${encodeURIComponent(sessionId)}/respond`,
				Types.tQrLoginRespondResult,
				{ data }
			),

		// ====================================================================
		// DEVICE PAIRING ENDPOINTS
		// ====================================================================

		/** GET /auth/pair/{sessionId}/details - Get the pairing device's info for approval */
		getPairDetails: (sessionId: string) =>
			this.request(
				'GET',
				`/auth/pair/${encodeURIComponent(sessionId)}/details`,
				Types.tPairDetailsResult
			),

		/** POST /auth/pair/{sessionId}/respond - Approve (minting a scoped key) or deny pairing */
		respondPair: (sessionId: string, data: Types.PairRespondRequest) =>
			this.request(
				'POST',
				`/auth/pair/${encodeURIComponent(sessionId)}/respond`,
				Types.tPairRespondResult,
				{ data }
			)
	}

	// ========================================================================
	// PROFILE ENDPOINTS
	// ========================================================================

	/** Profile creation endpoints (registration, community creation) */
	profile = {
		/** POST /registrations/verify - Verify profile identity availability (registration or community) */
		verify: (data: Types.VerifyProfileRequest) =>
			this.request('POST', '/registrations/verify', Types.tVerifyProfileResult, { data }),

		/** POST /registrations - Register new user or create community profile */
		register: (data: Types.RegisterRequest) =>
			this.request('POST', '/registrations', Types.tRegisterResult, { data }),

		/** GET /me/idp-status - Live IDP identity status for the active tenant. */
		idpStatus: () => this.request('GET', '/me/idp-status', Types.tIdpStatusResponse),

		/** GET /me/storage - Storage use and quota of the active tenant, in bytes. */
		storage: () => this.request('GET', '/me/storage', Types.tStorageUsage),

		/** GET /me/summary - Per-caller counts; `since` keys (e.g. `feed`) are ISO watermarks. */
		summary: (opts?: { since?: Record<string, string> }) =>
			this.request('GET', '/me/summary', tMeSummary, {
				query: opts?.since
					? {
							since: Object.entries(opts.since).map(([k, v]) => `${k}:${v}`)
						}
					: undefined
			}),

		/** POST /me/idp/resend - Re-send the IDP activation email. */
		resendActivation: () =>
			this.request('POST', '/me/idp/resend', Types.tResendActivationResponse)
	}

	// ========================================================================
	// ACTION ENDPOINTS
	// ========================================================================

	/** Action endpoints */
	actions = {
		/** GET /actions - List actions */
		list: (query?: Types.ListActionsQuery) =>
			this.request('GET', '/actions', Types.tListActionsResult, {
				query: query as QueryParams
			}),

		/** GET /actions - List actions; `meta.next` is the next page's cursor */
		listPaginated: (query?: Types.ListActionsQuery) =>
			this.requestWithMeta('GET', '/actions', Types.tListActionsResult, {
				query: query as QueryParams
			}),

		/** GET /actions?count=true - Aggregate row count for a query. */
		count: async (query?: Types.ListActionsQuery): Promise<number> => {
			const result = await this.requestWithMeta('GET', '/actions', Types.tListActionsResult, {
				query: { ...query, count: true } as QueryParams
			})
			return result.meta.total ?? 0
		},

		/** POST /actions - Create action */
		create: (data: Types.NewAction) =>
			this.request('POST', '/actions', Types.tActionView, { data }),

		/** POST /actions/verify - Verify action tokens with the home node's cached issuer keys */
		verify: (tokens: string[], opts?: { sync?: boolean }) =>
			this.request('POST', '/actions/verify', T.array(Types.tVerifyTokenResult), {
				data: { tokens, ...opts }
			}),

		/** GET /actions/:actionId - Get single action */
		get: (actionId: string) => this.request('GET', `/actions/${actionId}`, Types.tActionView),

		/** PATCH /actions/:actionId - Update action (draft only) */
		update: (actionId: string, patch: Types.PatchActionRequest) =>
			this.request('PATCH', `/actions/${actionId}`, Types.tActionView, {
				data: patch
			}),

		/** PATCH /actions/:actionId/user-data - Star/unstar; owner only, so call the home node */
		setStarred: (actionId: string, starred: boolean) =>
			this.request(
				'PATCH',
				`/actions/${encodeURIComponent(actionId)}/user-data`,
				Types.tActionUserData,
				{
					data: { starred }
				}
			),

		/** GET /actions/user-data?ids= - The owner's data per action id; ids without any are absent.
		 * The backend takes at most 100 ids a request, so longer lists go in parallel chunks. */
		getUserData: async (actionIds: string[]) => {
			const chunks: string[][] = []
			for (let i = 0; i < actionIds.length; i += 100) chunks.push(actionIds.slice(i, i + 100))
			const results = await Promise.all(
				chunks.map((ids) =>
					this.request('GET', '/actions/user-data', T.record(Types.tActionUserData), {
						query: { ids: ids.join(',') }
					})
				)
			)
			return Object.assign({}, ...results) as Record<string, Types.ActionUserData>
		},

		/** DELETE /actions/:actionId - Delete action */
		delete: (actionId: string) => this.request('DELETE', `/actions/${actionId}`, T.nullValue),

		/** POST /actions/:actionId/accept - Accept action (`parentId`: file-share target folder) */
		accept: (actionId: string, opts?: { parentId?: string }) =>
			this.request(
				'POST',
				`/actions/${actionId}/accept`,
				T.nullValue,
				opts && { data: opts }
			),

		/** POST /actions/:actionId/reject - Reject action */
		reject: (actionId: string) =>
			this.request('POST', `/actions/${actionId}/reject`, T.nullValue),

		/** POST /actions/:actionId/publish - Publish a draft action */
		publish: (actionId: string, data?: Types.PublishActionRequest) =>
			this.request('POST', `/actions/${actionId}/publish`, Types.tActionView, {
				data: data ?? {}
			}),

		/** POST /actions/:actionId/cancel - Cancel a scheduled action (revert to draft) */
		cancel: (actionId: string) =>
			this.request('POST', `/actions/${actionId}/cancel`, Types.tActionView, {
				data: {}
			})
	}

	// ========================================================================
	// READER STATE ENDPOINTS
	// ========================================================================

	/** The reader's own follow state (owner-only) */
	readerState = {
		/** GET /reader-state - List rows, newest activity first; `meta.next` is the next cursor */
		listPaginated: (query?: Types.ListReaderStateQuery) =>
			this.requestWithMeta('GET', '/reader-state', Types.tListReaderStateResult, {
				query: query as QueryParams
			}),

		/** PATCH /reader-state/:kind/:ref - Upsert the row; returns it. `kind` = 'A' | 'A:<TYPE>' | 'P:<TYPE>' */
		patch: (kind: string, ref: string, patch: Types.ReaderStatePatch) =>
			this.request(
				'PATCH',
				`/reader-state/${encodeURIComponent(kind)}/${encodeURIComponent(ref)}`,
				Types.tReaderState,
				{ data: patch }
			)
	}

	// ========================================================================
	// FILE ENDPOINTS
	// ========================================================================

	/** File endpoints */
	files = {
		/** GET /files - List files */
		list: (query?: Types.ListFilesQuery) =>
			this.request('GET', '/files', Types.tListFilesResult, {
				query: query as QueryParams
			}),

		/** GET /files - List files; `meta.next` is the next page's cursor */
		listPaginated: (query?: Types.ListFilesQuery) =>
			this.requestWithMeta('GET', '/files', Types.tListFilesResult, {
				query: query as QueryParams
			}),

		/** POST /files - Create file (metadata-only: CRDT, RTDB, etc.) */
		create: (data: Types.CreateFileRequest) =>
			this.request('POST', '/files', Types.tFileView, { data }),

		/**
		 * POST /uploads/{preset}?name={fileName} - Upload file blob
		 * @param preset - Upload profile (`orig`, `preview`, `standard`, `high`, `compact`, or a
		 *   tenant-defined one) or purpose preset (`profile-picture`, `cover`, `apkg`, `site`,
		 *   `thumbnail-only`); unknown names are rejected with 400
		 * @param fileName - File name
		 * @param fileData - File data (Blob, File, or ArrayBuffer)
		 * @param contentType - Content type of the file
		 * @param options.visibility - ABAC level the new file row is created with
		 *   (`public` = readable unauthenticated, `verified`, `followers`, `connected`, …).
		 *   Omit (or `direct`) for the server's default — Direct for a personal
		 *   tenant, Connected for a community one. Site containers upload as `public`;
		 *   nothing else may be read without a token.
		 * @returns Upload result with file ID and optional thumbnail variant ID
		 */
		uploadBlob: (
			preset: string,
			fileName: string,
			fileData: Blob | File | ArrayBuffer,
			contentType?: string,
			options?: {
				rootId?: string
				parentId?: string
				as?: 'managed'
				visibility?: Types.FileVisibility
				channel?: string
				onProgress?: (pct: number) => void
				signal?: AbortSignal
			}
		) => {
			const qp = new URLSearchParams({ name: fileName })
			if (options?.rootId) qp.set('rootId', options.rootId)
			if (options?.parentId) qp.set('parentId', options.parentId)
			if (options?.as) qp.set('as', options.as)
			if (options?.visibility) qp.set('visibility', options.visibility)
			if (options?.channel) qp.set('channel', options.channel)
			return this.xhrUpload(
				'POST',
				`${getInstanceUrl(this.opts.idTag)}/api/uploads/${encodeURIComponent(preset)}?${qp}`,
				fileData,
				contentType,
				Types.tUploadFileResult,
				{},
				options
			)
		},

		/**
		 * PUT /files/:entryId/content - Upload a new version of a BLOB entry. Async: the new
		 * content swaps in when processing finishes (`filesChanged`); the name is kept.
		 * `expectedFileId` is the current contentId (If-Match): 412 if it changed meanwhile.
		 * `preset` defaults to the entry's stored one.
		 */
		replaceContent: (
			entryId: string,
			fileData: Blob | File | ArrayBuffer,
			expectedFileId: string,
			options?: {
				contentType?: string
				preset?: string
				onProgress?: (pct: number) => void
				signal?: AbortSignal
			}
		) => {
			let url = `${getInstanceUrl(this.opts.idTag)}/api/files/${encodeURIComponent(entryId)}/content`
			if (options?.preset) url += `?${new URLSearchParams({ preset: options.preset })}`
			return this.xhrUpload(
				'PUT',
				url,
				fileData,
				options?.contentType,
				Types.tReplaceContentResult,
				{ 'If-Match': `"${expectedFileId}"` },
				options
			)
		},

		/** GET /variants/:variantId - Get specific file variant */
		getVariant: (variantId: string) => {
			const headers: Record<string, string> = {}
			const authToken = this.getAuthToken()
			if (authToken) {
				headers.Authorization = `Bearer ${authToken}`
			}
			return fetch(`${getInstanceUrl(this.opts.idTag)}/api/variants/${variantId}`, {
				headers
			})
		},

		/** GET /files/:fileId/descriptor - Get file descriptor and variants */
		getDescriptor: (fileId: string) =>
			this.request(
				'GET',
				`/files/${encodeURIComponent(fileId)}/descriptor`,
				Types.tFileDescriptor
			),

		/** GET /files/:id/metadata — the serving node's own answer about a file. Takes either id;
		 *  a content id answers with the granting entry, so pass the row's `id` when held. */
		getMetadata: (id: string) =>
			this.request('GET', `/files/${encodeURIComponent(id)}/metadata`, Types.tFileView),

		/** GET /files/:fileId - Get file (best variant selected) */
		get: (fileId: string, selector?: Types.GetFileVariantSelector) => {
			const query = selector
				? Object.entries(selector).reduce(
						(acc, [key, val]) => {
							if (val !== undefined) acc[key] = String(val)
							return acc
						},
						{} as Record<string, string>
					)
				: undefined
			const qs = query ? '?' + new URLSearchParams(query).toString() : ''

			const headers: Record<string, string> = {}
			const authToken = this.getAuthToken()
			if (authToken) {
				headers.Authorization = `Bearer ${authToken}`
			}

			return fetch(`${getInstanceUrl(this.opts.idTag)}/api/files/${fileId}${qs}`, {
				headers
			})
		},

		/** PATCH /files/:entryId - Rename, move (incl. cross-room `channel`), visibility */
		update: (entryId: string, data: Types.PatchFileRequest) =>
			this.request('PATCH', `/files/${entryId}`, Types.tFileView, {
				data
			}),

		/** DELETE /files/:entryId - Move file to trash (soft delete); 204 */
		delete: (entryId: string) => this.request('DELETE', `/files/${entryId}`, T.nullValue),

		/** DELETE /files/:entryId?permanent=true - Permanently delete file (must be in trash); 204 */
		permanentDelete: (entryId: string) =>
			this.request('DELETE', `/files/${entryId}`, T.nullValue, {
				query: { permanent: true }
			}),

		/** POST /files/:entryId/restore - Restore from trash (no `parentId` = root of its room) */
		restore: (entryId: string, parentId?: string) =>
			this.request('POST', `/files/${entryId}/restore`, Types.tFileView, {
				data: { parentId }
			}),

		/**
		 * POST /files/:entryId/restore-original - Put a kept original's content back into its
		 * document. `entryId` is the original's; the returned file is the document. 409 when the
		 * document is in use (`force` overrides that) or being converted.
		 */
		restoreOriginal: (entryId: string, opts?: { force?: boolean }) =>
			this.request(
				'POST',
				`/files/${encodeURIComponent(entryId)}/restore-original`,
				Types.tFileView,
				{ data: { force: opts?.force } }
			),

		/** POST /files/:entryId/duplicate - Duplicate a file */
		duplicate: (entryId: string, data?: Types.DuplicateFileRequest) =>
			this.request('POST', `/files/${entryId}/duplicate`, Types.tFileView, {
				data: data ?? {}
			}),

		/** GET /files/:entryId/versions - Earlier contents of a BLOB entry, newest first */
		versions: (entryId: string, opts?: { current?: boolean }) =>
			this.request(
				'GET',
				`/files/${encodeURIComponent(entryId)}/versions`,
				Types.tVersionList,
				// `current=true` prepends the current content as a row with `current: true`
				opts?.current ? { query: { current: true } } : undefined
			),

		/**
		 * POST /files/:entryId/versions/:fileId/restore - Make an earlier content current.
		 * `expectedFileId` (the current content id) is sent as `If-Match`; the server answers
		 * 412 (`FetchError.httpStatus`) when the content changed meanwhile.
		 */
		restoreVersion: (entryId: string, fileId: string, expectedFileId?: string) =>
			this.request(
				'POST',
				`/files/${encodeURIComponent(entryId)}/versions/${encodeURIComponent(fileId)}/restore`,
				Types.tFileView,
				expectedFileId ? { headers: { 'If-Match': `"${expectedFileId}"` } } : undefined
			),

		/** PUT /files/:entryId/versions/:fileId/name - Name a version (empty name removes it) */
		nameVersion: (entryId: string, fileId: string, name: string) =>
			this.request(
				'PUT',
				`/files/${encodeURIComponent(entryId)}/versions/${encodeURIComponent(fileId)}/name`,
				T.nullValue,
				{ data: { name } }
			),

		/** DELETE /files/:entryId/versions/:fileId - Delete an earlier version (409 if current or named) */
		deleteVersion: (entryId: string, fileId: string) =>
			this.request(
				'DELETE',
				`/files/${encodeURIComponent(entryId)}/versions/${encodeURIComponent(fileId)}`,
				T.nullValue
			),

		/** GET /files/:entryId/version-policy - Version retention policy */
		versionPolicy: (entryId: string) =>
			this.request(
				'GET',
				`/files/${encodeURIComponent(entryId)}/version-policy`,
				Types.tVersionPolicy
			),

		/** PATCH /files/:entryId/user-data - Update user-specific file data */
		updateUserData: (entryId: string, data: Types.UpdateFileUserDataRequest) =>
			this.request('PATCH', `/files/${entryId}/user-data`, Types.tFileView, {
				data
			}),

		/**
		 * Set starred status for a file
		 * @param entryId - Entry ID
		 * @param starred - New starred state
		 * @returns The updated FileView (state in `userData`)
		 */
		setStarred: (entryId: string, starred: boolean) =>
			this.request('PATCH', `/files/${entryId}/user-data`, Types.tFileView, {
				data: { starred }
			}),

		/**
		 * Set pinned status for a file
		 * @param entryId - Entry ID
		 * @param pinned - New pinned state
		 * @returns The updated FileView (state in `userData`)
		 */
		setPinned: (entryId: string, pinned: boolean) =>
			this.request('PATCH', `/files/${entryId}/user-data`, Types.tFileView, {
				data: { pinned }
			}),

		/** PUT /files/:entryId/tags/:tag - Add tag to file */
		addTag: (entryId: string, tag: string) =>
			this.request(
				'PUT',
				`/files/${encodeURIComponent(entryId)}/tags/${encodeURIComponent(tag)}`,
				Types.tFileView
			),

		/** DELETE /files/:entryId/tags/:tag - Remove tag from file */
		removeTag: (entryId: string, tag: string) =>
			this.request(
				'DELETE',
				`/files/${encodeURIComponent(entryId)}/tags/${encodeURIComponent(tag)}`,
				Types.tFileView
			),

		/** POST /files/:entryId/refresh - Reconcile a reference (Pin / Place / FSHR) with its
		 *  source. Takes the entry id only: a content id may name several placements. */
		refresh: (entryId: string) =>
			this.request(
				'POST',
				`/files/${encodeURIComponent(entryId)}/refresh`,
				Types.tFileRefreshResult
			),

		/** GET /files/:entryId/shares - List share entries for a file (every page) */
		listShares: (entryId: string) =>
			fetchAll((cursor) =>
				this.requestWithMeta(
					'GET',
					`/files/${encodeURIComponent(entryId)}/shares`,
					Types.tListShareEntriesResult,
					{ query: { cursor, limit: 500 } }
				)
			),

		/** GET /files/:entryId/access - Effective access (audience, people incl. inherited, links) */
		access: (entryId: string) =>
			this.request('GET', `/files/${encodeURIComponent(entryId)}/access`, Types.tFileAccess),

		/** POST /files/:entryId/shares - Create share entry */
		createShare: (entryId: string, data: Types.CreateShareEntryRequest) =>
			this.request(
				'POST',
				`/files/${encodeURIComponent(entryId)}/shares`,
				Types.tShareEntry,
				{ data }
			),

		/** PATCH /files/:entryId/shares/:shareId - Update share entry */
		updateShare: (entryId: string, shareId: string, data: Types.UpdateShareEntryRequest) =>
			this.request(
				'PATCH',
				`/files/${encodeURIComponent(entryId)}/shares/${shareId}`,
				Types.tShareEntry,
				{
					data
				}
			),

		/** DELETE /files/:entryId/shares/:shareId - Delete share entry */
		deleteShare: (entryId: string, shareId: string) =>
			this.request(
				'DELETE',
				`/files/${encodeURIComponent(entryId)}/shares/${shareId}`,
				T.nullValue
			)
	}

	// ========================================================================
	// SHARE ENTRY QUERY ENDPOINTS
	// ========================================================================

	/** Share entry query endpoints */
	shares = {
		/** GET /shares?subjectId={id}[&subjectType=file] - List share entries by subject (every page) */
		listBySubject: (subjectId: string, subjectType?: string) =>
			fetchAll((cursor) =>
				this.requestWithMeta('GET', '/shares', Types.tListShareEntriesResult, {
					query: { subjectId, subjectType, cursor, limit: 500 }
				})
			)
	}

	// ========================================================================
	// TRASH ENDPOINTS
	// ========================================================================

	/** Trash management endpoints */
	trash = {
		/** GET /files?parentId=__trash__ - List files in trash */
		list: (query?: { limit?: number }) =>
			this.request('GET', '/files', Types.tListFilesResult, {
				query: { ...query, parentId: '__trash__' }
			}),

		/** POST /trash/empty - Empty trash (permanently delete all trashed files) */
		empty: () => this.request('POST', '/trash/empty', Types.tEmptyTrashResult)
	}

	// ========================================================================
	// TAG ENDPOINTS
	// ========================================================================

	/** Tag endpoints */
	tags = {
		/** GET /tags - List tags */
		list: (query?: Types.ListTagsQuery) =>
			this.request('GET', '/tags', Types.tListTagsResult, {
				query: query as QueryParams
			})
	}

	// ========================================================================
	// PROFILE ENDPOINTS
	// ========================================================================

	/** Profile endpoints */
	profiles = {
		/** GET /me - Get own profile */
		getOwn: (opts?: { signal?: AbortSignal }) =>
			this.request('GET', '/me', Types.tProfileKeys, opts),

		/** GET /me/app-domain — tenant's public app/web domain (for building share links) */
		getAppDomain: () => this.request('GET', '/me/app-domain', Types.tAppDomainResult),

		/** GET /me/full - Get full own profile */
		getOwnFull: () => this.request('GET', '/me/full', Types.tProfileKeys),

		/** GET /me/full on another node - Get remote profile's full data */
		getRemoteFull: fetchRemoteFullProfile,

		/** PATCH /me - Update own profile */
		updateOwn: (data: Types.ProfilePatch) =>
			this.request('PATCH', '/me', Types.tProfile, { data }),

		/** GET /profiles - List profiles */
		list: (query?: Types.ListProfilesQuery, opts?: { signal?: AbortSignal }) =>
			this.request('GET', '/profiles', Types.tListProfilesResult, {
				query: query as QueryParams,
				signal: opts?.signal
			}),

		/** GET /profiles with the envelope meta (`next`; `total` on the first page) */
		listWithMeta: (query?: Types.ListProfilesQuery, opts?: { signal?: AbortSignal }) =>
			this.requestWithMeta('GET', '/profiles', Types.tListProfilesResult, {
				query: query as QueryParams,
				signal: opts?.signal
			}),

		/**
		 * GET /profiles, every page, sorted by display name. For whole-list views; `list` is
		 * the first page only. The server pages by idTag, hence the client-side sort.
		 */
		listAll: async (query?: Omit<Types.ListProfilesQuery, 'cursor' | 'limit'>) =>
			(
				await fetchAll((cursor) =>
					this.requestWithMeta('GET', '/profiles', Types.tListProfilesResult, {
						query: { ...query, limit: 100, cursor } as QueryParams
					})
				)
			).sort((a, b) => (a.name ?? a.idTag).localeCompare(b.name ?? b.idTag)),

		/** GET /profiles/:idTag - Get profile by ID tag (local relationship state) */
		get: (idTag: string) => this.request('GET', `/profiles/${idTag}`, Types.tOptionalProfile),

		/** GET /profiles/batch?idTags=a,b,c - Resolve several profiles at once (public projection) */
		getBatch: (idTags: string[], opts?: { signal?: AbortSignal }) =>
			this.request('GET', '/profiles/batch', Types.tPublicProfileList, {
				query: { idTags },
				signal: opts?.signal
			}),

		/** POST /profiles/:idTag/refresh - Force an immediate re-sync of the caller's */
		refresh: (idTag: string) =>
			this.request('POST', `/profiles/${idTag}/refresh`, Types.tProfileRefreshResult),

		/** POST /profiles/resync - Re-sync every related profile of the tenant in the
		 *  background (leader only; 429 `E-RATE-LIMITED` inside the cooldown) */
		resync: () => this.request('POST', '/profiles/resync', Types.tProfileResyncResult),

		/** PATCH /profiles/:idTag - Update profile connection/relationship */
		updateConnection: (idTag: string, data: Types.PatchProfileConnection) =>
			this.request('PATCH', `/profiles/${idTag}`, T.struct({}), { data }),

		/** PATCH /profiles/:idTag - Set per-profile trust preference for proxy-token use. */
		setTrust: (idTag: string, trust: Types.ProfileTrust | null) => {
			const body: Types.PatchProfileConnection = { trust }
			return this.request('PATCH', `/profiles/${idTag}`, T.struct({}), { data: body })
		},

		/** PATCH /profiles/:idTag - Per-community "Show in Home" composition toggle. */
		setShowInHome: (idTag: string, show: boolean) =>
			this.request('PATCH', `/profiles/${idTag}`, T.struct({}), {
				data: { hiddenInHome: !show } satisfies Types.PatchProfileConnection
			}),

		/** PATCH /profiles/:idTag - Set the hats (communities) this profile may act on behalf of. */
		setHats: (idTag: string, hats: string[] | null) =>
			this.request('PATCH', `/profiles/${idTag}`, T.struct({}), {
				data: { hats } satisfies Types.PatchProfileConnection
			}),

		/** GET /profiles?trustSet=true - List profiles that have a non-null trust preference set. */
		listTrust: () => this.profiles.listAll({ trustSet: true }),

		/** PATCH /admin/profiles/:idTag - Admin update profile (roles, status) */
		adminUpdate: (idTag: string, data: Types.AdminProfilePatch) =>
			this.request('PATCH', `/admin/profiles/${idTag}`, Types.tProfile, { data })
	}

	// ========================================================================
	// CONTACT / ADDRESS BOOK ENDPOINTS
	// ========================================================================

	/** Address books and contacts (also reachable over CardDAV at /dav/...) */
	contacts = {
		/** GET /address-books - List address books for the current tenant. */
		listAddressBooks: () => this.request('GET', '/address-books', Types.tAddressBookList),

		/** POST /address-books - Create an address book. */
		createAddressBook: (data: Types.AddressBookCreate) =>
			this.request('POST', '/address-books', Types.tAddressBookOutput, { data }),

		/** PATCH /address-books/:abId - Update an address book (name/description). */
		updateAddressBook: (abId: string, data: Types.AddressBookPatch) =>
			this.request('PATCH', `/address-books/${abId}`, Types.tAddressBookOutput, { data }),

		/** DELETE /address-books/:abId - Delete an address book and all its contacts. */
		deleteAddressBook: (abId: string) =>
			this.request('DELETE', `/address-books/${abId}`, T.nullValue),

		/** GET /contacts - List contacts across all address books (cursor-paginated, name-sorted). */
		listAllContacts: (query?: Types.ListContactsQuery) =>
			this.requestWithMeta('GET', '/contacts', Types.tContactList, {
				query: query as QueryParams
			}),

		/** GET /address-books/:abId/contacts - List contacts (cursor-paginated, optional search). */
		listContacts: (abId: string, query?: Types.ListContactsQuery) =>
			this.requestWithMeta('GET', `/address-books/${abId}/contacts`, Types.tContactList, {
				query: query as QueryParams
			}),

		/** GET /address-books/:abId/contacts/:uid - Get a single contact. */
		getContact: (abId: string, uid: string) =>
			this.request(
				'GET',
				`/address-books/${abId}/contacts/${encodeURIComponent(uid)}`,
				Types.tContactOutput
			),

		/** POST /address-books/:abId/contacts - Create a contact. */
		createContact: (abId: string, data: Types.ContactInput) =>
			this.request('POST', `/address-books/${abId}/contacts`, Types.tContactOutput, { data }),

		/** PUT /address-books/:abId/contacts/:uid - Replace a contact (full overwrite). */
		replaceContact: (abId: string, uid: string, data: Types.ContactInput) =>
			this.request(
				'PUT',
				`/address-books/${abId}/contacts/${encodeURIComponent(uid)}`,
				Types.tContactOutput,
				{ data }
			),

		/** PATCH /address-books/:abId/contacts/:uid - Patch a contact (three-state per field). */
		patchContact: (abId: string, uid: string, data: Types.ContactPatch) =>
			this.request(
				'PATCH',
				`/address-books/${abId}/contacts/${encodeURIComponent(uid)}`,
				Types.tContactOutput,
				{ data }
			),

		/** DELETE /address-books/:abId/contacts/:uid - Delete a contact. */
		deleteContact: (abId: string, uid: string) =>
			this.request(
				'DELETE',
				`/address-books/${abId}/contacts/${encodeURIComponent(uid)}`,
				T.nullValue
			),

		/** POST /address-books/:abId/import - Import a multi-card vCard file. */
		importContacts: (
			abId: string,
			vcard: string,
			conflict: Types.ImportConflictMode = 'skip'
		) =>
			apiFetchHelper<Types.ImportContactsResult>(
				this.opts.idTag,
				'POST',
				`/address-books/${abId}/import`,
				{
					type: Types.tImportContactsResult,
					rawBody: vcard,
					query: { conflict },
					authToken: this.getAuthToken(),
					headers: { 'Content-Type': 'text/vcard; charset=utf-8' }
				}
			)
	}

	// ========================================================================
	// CALENDAR / CALDAV ENDPOINTS
	// ========================================================================

	/** Calendars and calendar objects (also reachable over CalDAV at /dav/...). */
	calendars = {
		/** GET /calendars - List calendars for the current tenant. */
		listCalendars: () => this.request('GET', '/calendars', Types.tCalendarList),

		/** POST /calendars - Create a calendar. */
		createCalendar: (data: Types.CalendarCreate) =>
			this.request('POST', '/calendars', Types.tCalendarOutput, { data }),

		/** GET /calendars/:calId - Get a single calendar. */
		getCalendar: (calId: string) =>
			this.request('GET', `/calendars/${calId}`, Types.tCalendarOutput),

		/** PATCH /calendars/:calId - Update calendar metadata. */
		updateCalendar: (calId: string, data: Types.CalendarPatch) =>
			this.request('PATCH', `/calendars/${calId}`, Types.tCalendarOutput, { data }),

		/** DELETE /calendars/:calId - Delete a calendar and all its objects. */
		deleteCalendar: (calId: string) =>
			this.request('DELETE', `/calendars/${calId}`, T.nullValue),

		/** GET /calendars/:calId/objects - List events / tasks with filtering, date range, pagination. */
		listObjects: (calId: string, query?: Types.ListCalendarObjectsQuery) =>
			this.requestWithMeta('GET', `/calendars/${calId}/objects`, Types.tCalendarObjectList, {
				query: query as QueryParams
			}),

		/** GET /calendars/:calId/objects/:uid - Get a single event / task. */
		getObject: (calId: string, uid: string) =>
			this.request(
				'GET',
				`/calendars/${calId}/objects/${encodeURIComponent(uid)}`,
				Types.tCalendarObjectOutput
			),

		/** POST /calendars/:calId/objects - Create an event or task. */
		createObject: (calId: string, data: Types.CalendarObjectInput) =>
			this.request('POST', `/calendars/${calId}/objects`, Types.tCalendarObjectOutput, {
				data
			}),

		/** PUT /calendars/:calId/objects/:uid - Replace an event / task (full overwrite). */
		replaceObject: (calId: string, uid: string, data: Types.CalendarObjectInput) =>
			this.request(
				'PUT',
				`/calendars/${calId}/objects/${encodeURIComponent(uid)}`,
				Types.tCalendarObjectOutput,
				{ data }
			),

		/** PATCH /calendars/:calId/objects/:uid - Update a subset of fields on
		 *  an event / task. Used by drag-and-resize where we only change
		 *  dtstart/dtend/allDay and don't want a full-body round-trip. */
		patchObject: (calId: string, uid: string, data: Types.CalendarObjectPatch) =>
			this.request(
				'PATCH',
				`/calendars/${calId}/objects/${encodeURIComponent(uid)}`,
				Types.tCalendarObjectOutput,
				{ data }
			),

		/** DELETE /calendars/:calId/objects/:uid - Delete an event / task. */
		deleteObject: (calId: string, uid: string) =>
			this.request(
				'DELETE',
				`/calendars/${calId}/objects/${encodeURIComponent(uid)}`,
				T.nullValue
			),

		/** POST /calendars/:calId/objects/:uid/split - Atomically fork a recurring series.
		 *  Replaces the 3-step client dance (PATCH master, DELETE post-split overrides,
		 *  POST tail) with a single transactional call — no more half-split states. */
		splitSeries: (calId: string, uid: string, data: Types.SplitSeriesRequest) =>
			this.request(
				'POST',
				`/calendars/${calId}/objects/${encodeURIComponent(uid)}/split`,
				Types.tSplitSeriesResponse,
				{ data }
			),

		/** GET /calendars/:calId/objects/:uid/exceptions - List recurrence overrides for a series. */
		listExceptions: (calId: string, uid: string) =>
			this.request(
				'GET',
				`/calendars/${calId}/objects/${encodeURIComponent(uid)}/exceptions`,
				Types.tCalendarObjectOutputList
			),

		/** GET /calendars/:calId/objects/:uid/exceptions/:recurrenceId - Fetch a single override. */
		getException: (calId: string, uid: string, recurrenceId: string) =>
			this.request(
				'GET',
				`/calendars/${calId}/objects/${encodeURIComponent(uid)}/exceptions/${encodeURIComponent(recurrenceId)}`,
				Types.tCalendarObjectOutput
			),

		/** PUT /calendars/:calId/objects/:uid/exceptions/:recurrenceId - Create or replace an override. */
		createException: (
			calId: string,
			uid: string,
			recurrenceId: string,
			data: Types.CalendarObjectInput
		) =>
			this.request(
				'PUT',
				`/calendars/${calId}/objects/${encodeURIComponent(uid)}/exceptions/${encodeURIComponent(recurrenceId)}`,
				Types.tCalendarObjectOutput,
				{ data }
			),

		/** PATCH /calendars/:calId/objects/:uid/exceptions/:recurrenceId - Partial update of an override. */
		patchException: (
			calId: string,
			uid: string,
			recurrenceId: string,
			data: Types.CalendarObjectInput
		) =>
			this.request(
				'PATCH',
				`/calendars/${calId}/objects/${encodeURIComponent(uid)}/exceptions/${encodeURIComponent(recurrenceId)}`,
				Types.tCalendarObjectOutput,
				{ data }
			),

		/** DELETE /calendars/:calId/objects/:uid/exceptions/:recurrenceId - Remove an override. */
		deleteException: (calId: string, uid: string, recurrenceId: string) =>
			this.request(
				'DELETE',
				`/calendars/${calId}/objects/${encodeURIComponent(uid)}/exceptions/${encodeURIComponent(recurrenceId)}`,
				T.nullValue
			)
	}

	// ========================================================================
	// SETTINGS ENDPOINTS
	// ========================================================================

	/** Settings endpoints */
	settings = {
		/**
		 * GET /settings - List settings
		 * @param query - Optional prefix filter and resolution level.
		 *   `level` mirrors `get()`: omitted = full resolution chain;
		 *   `'global'` / `'tenant'` = raw rows at that level only.
		 * @returns Settings
		 */
		list: (query?: { prefix?: string; level?: 'global' | 'tenant' }) =>
			this.request('GET', '/settings', Types.tListSettingsResult, { query }),

		/**
		 * GET /settings/:name - Get a single setting.
		 * @param name - Setting name
		 * @param opts.level - Optional resolution level.
		 *   - omitted: full resolution chain (tenant → global → schema default).
		 *     Always returns 200 for a known key with a default.
		 *   - `'tenant'`: raw per-tenant row only. **No fallback.** 404 if no override.
		 *   - `'global'`: raw global row only. **No fallback.** 404 if no global value.
		 *   The raw modes let callers distinguish "no override at this level"
		 *   from "explicit override that happens to equal the next level".
		 * @returns Setting value
		 */
		get: (name: string, opts?: { level?: 'global' | 'tenant' }) =>
			this.request('GET', `/settings/${encodeURIComponent(name)}`, Types.tGetSettingResult, {
				query: { level: opts?.level }
			}),

		/**
		 * PUT /settings/:name - Update setting
		 * @param name - Setting name
		 * @param data - Setting value object
		 * @param opts.level - Optional resolution level. When omitted the server
		 *   infers the scope from the caller's role (site admin → global,
		 *   tenant → tenant). Pass `'global'` or `'tenant'` to make the scope
		 *   explicit, mirroring `get()` and `delete()`.
		 */
		update: (name: string, data: { value: unknown }, opts?: { level?: 'global' | 'tenant' }) =>
			this.request('PUT', `/settings/${encodeURIComponent(name)}`, T.struct({}), {
				data,
				query: { level: opts?.level }
			}),

		/**
		 * DELETE /settings/:name - Clear a setting at a given level.
		 * Used by the UI's "Reset to default" affordance for tenant overrides.
		 * @param name - Setting name
		 * @param opts.level - Required level: `'tenant'` or `'global'`.
		 */
		delete: (name: string, opts: { level: 'global' | 'tenant' }) =>
			this.request('DELETE', `/settings/${encodeURIComponent(name)}`, T.nullValue, {
				query: { level: opts.level }
			})
	}

	// ========================================================================
	// SITE ENDPOINTS
	// ========================================================================

	/**
	 * Site builder endpoints.
	 *
	 * A site is a per-tenant singleton, so the resource carries no id. The whole
	 * group is owner/leader only on the server; call it through the context-aware
	 * API client so a community leader configures the community's site rather than
	 * their own.
	 */
	site = {
		/** GET /site - The tenant's site record and every document mounted into it. */
		get: () => this.request('GET', '/site', Types.tSiteConfig),

		/** PATCH /site - Set or clear the site's explicit main navigation. */
		update: (data: { nav?: Types.SiteNavItem[] | null }) =>
			this.request('PATCH', '/site', Types.tSiteConfig, { data }),

		/** GET /site/pages - Every published page of every mounted document, for the */
		pages: () => this.request('GET', '/site/pages', Types.tSitePagesResult),

		/** POST /site/mounts - Add a document to the site, or move one. */
		mount: (data: Types.SiteMountRequest) =>
			this.request('POST', '/site/mounts', Types.tSiteMountResult, { data }),

		/** DELETE /site/mounts/:mountId - Take a document out of the site. */
		unmount: (data: Types.SiteUnmountRequest) =>
			this.request(
				'DELETE',
				`/site/mounts/${encodeURIComponent(data.docFileId)}`,
				Types.tSiteMountResult
			),

		/** POST /site/publish - Commit an already-uploaded container as a */
		publish: (data: Types.SitePublishRequest) =>
			this.request('POST', '/site/publish', Types.tSitePublishResult, { data }),

		/** POST /site/rollback - Put a document's previous container back in */
		rollback: (data: Types.SiteRollbackRequest) =>
			this.request('POST', '/site/rollback', Types.tSiteRollbackResult, { data })
	}

	// ========================================================================
	// NOTIFICATION ENDPOINTS
	// ========================================================================

	/** Notification endpoints */
	notifications = {
		/** POST /notifications/subscriptions - Subscribe to push notifications */
		subscribe: (data: { subscription: PushSubscription }) =>
			this.request('POST', '/notifications/subscriptions', T.struct({ id: T.string }), {
				data
			}),

		/** DELETE /notifications/subscriptions/:id - Remove a push subscription */
		unsubscribe: (subscriptionId: string) =>
			this.request('DELETE', `/notifications/subscriptions/${subscriptionId}`, T.nullValue),

		/** GET /notifications - List notification rows (`kind` is a prefix filter) */
		list: (query?: ListNotificationsQuery) =>
			this.request('GET', '/notifications', tListNotificationsResult, {
				query: query as QueryParams
			}),

		/** GET /notifications - List notification rows; `meta.next` is the next page's cursor */
		listPaginated: (query?: ListNotificationsQuery) =>
			this.requestWithMeta('GET', '/notifications', tListNotificationsResult, {
				query: query as QueryParams
			}),

		/** GET /notifications/count - Unread, unseen (badge) and pending-decision counts */
		count: () => this.request('GET', '/notifications/count', tNotificationCounts),

		/** PATCH /notifications/:id - Mark read / archived; returns the updated row */
		update: (notifId: string, patch: { read?: boolean; archived?: boolean }) =>
			this.request('PATCH', `/notifications/${notifId}`, Types.tNotification, {
				data: patch
			}),

		/** POST /notifications/read-all - Mark every row (optionally of a kind prefix) read */
		readAll: (kind?: string) =>
			this.request('POST', '/notifications/read-all', T.struct({ updated: T.number }), {
				data: { kind }
			}),

		/** PUT /notifications/seen - Move the seen watermark (default: now); clears the badge */
		seen: (until?: string) =>
			this.request('PUT', '/notifications/seen', T.nullValue, { data: { until } })
	}

	// ========================================================================
	// REFERENCE ENDPOINTS
	// ========================================================================

	/** Reference endpoints */
	refs = {
		/** GET /ref - List references */
		list: (query?: Types.ListRefsQuery) =>
			this.request('GET', '/refs', T.array(Types.tRef), { query }),

		/** GET /ref/:refId - Get reference details */
		get: (refId: string) => this.request('GET', `/refs/${refId}`, Types.tRefResponse),

		/** GET /refs/:refId/idp-status - Unauthenticated IDP status lookup */
		idpStatus: (refId: string) =>
			this.request('GET', `/refs/${refId}/idp-status`, Types.tIdpStatusResponse),

		/** POST /refs/:refId/idp/resend - Unauthenticated resend */
		resendActivation: (refId: string) =>
			this.request('POST', `/refs/${refId}/idp/resend`, Types.tResendActivationResponse),

		/** POST /ref - Create reference */
		create: (data: Types.CreateRefRequest) =>
			this.request('POST', '/refs', Types.tRef, { data }),

		/** PATCH /refs/:refId — patch a ref (omit = unchanged, null = clear). */
		update: (refId: string, data: Types.UpdateRefRequest) =>
			this.request('PATCH', `/refs/${refId}`, Types.tRef, { data }),

		/** DELETE /ref/:refId - Delete reference */
		delete: (refId: string) => this.request('DELETE', `/refs/${refId}`, Types.tDeleteRefResult)
	}

	// ========================================================================
	// SEARCH ENDPOINTS
	// ========================================================================

	/** Full-text search endpoints */
	search = {
		/** GET /search - Full-text search across files, document parts, actions */
		query: (query: Types.SearchQuery, opts?: { signal?: AbortSignal }) =>
			this.request('GET', '/search', T.array(Types.tSearchHit).skipInvalid(), {
				query: searchQueryParams(query),
				signal: opts?.signal
			}),

		/** GET /search with the envelope meta (`next`, `total` on the first page) preserved. */
		queryPaginated: (query: Types.SearchQuery, opts?: { signal?: AbortSignal }) =>
			this.requestWithMeta('GET', '/search', T.array(Types.tSearchHit).skipInvalid(), {
				query: searchQueryParams(query),
				signal: opts?.signal
			}),

		/** POST /search/reindex - Rebuild this tenant's full-text index. */
		reindex: () => this.request('POST', '/search/reindex', Types.tReindexResult)
	}

	/** Document schema endpoints */
	docSchemas = {
		/** GET /doc-schemas - Document schemas this node supports. Public: needs no token. */
		get: (opts?: { signal?: AbortSignal }) =>
			this.request('GET', '/doc-schemas', Types.tDocSchemas, opts)
	}

	// ========================================================================
	// ONBOARDING ENDPOINTS
	// ========================================================================

	/** Onboarding wizard endpoints */
	onboarding = {
		/** POST /onboarding/complete - Finish the reversible onboarding wizard. */
		complete: (data: Types.OnboardingCompleteRequest) =>
			this.request('POST', '/onboarding/complete', T.nullValue, { data })
	}

	// ========================================================================
	// IDP ENDPOINTS
	// ========================================================================

	/** Identity Provider endpoints */
	idp = {
		/** GET /idp/info on a remote provider - Get provider public info */
		getInfo: (providerDomain: string) =>
			apiFetchHelper<Types.IdpInfo, unknown>(providerDomain, 'GET', '/idp/info', {
				type: Types.tIdpInfo
			}),

		/** POST /idp/activate - Activate an identity using a ref token */
		activate: (data: Types.IdpActivateRequest) =>
			this.request('POST', '/idp/activate', Types.tIdpActivateResult, { data })
	}

	// ========================================================================
	// IDP MANAGEMENT ENDPOINTS (for identity provider administrators)
	// ========================================================================

	/** IDP Management endpoints for identity provider administrators */
	idpManagement = {
		/** GET /idp/identities - List identities managed by this IDP */
		listIdentities: (query?: Types.ListIdpIdentitiesQuery) =>
			this.requestWithMeta('GET', '/idp/identities', Types.tIdpIdentityList, {
				query: query as Record<string, string | number | boolean | undefined>
			}),

		/** POST /idp/identities - Create new identity */
		createIdentity: (data: Types.CreateIdpIdentityRequest) =>
			this.request('POST', '/idp/identities', Types.tIdpCreateIdentityResult, { data }),

		/** GET /idp/identities/{idTag} - Get identity details */
		getIdentity: (idTag: string) =>
			this.request('GET', `/idp/identities/${encodeURIComponent(idTag)}`, Types.tIdpIdentity),

		/** DELETE /idp/identities/{idTag} - Delete identity */
		deleteIdentity: (idTag: string) =>
			this.request('DELETE', `/idp/identities/${encodeURIComponent(idTag)}`, T.nullValue),

		/** PATCH /idp/identities/{idTag} - Update identity settings */
		updateIdentity: (idTag: string, data: { dyndns?: boolean }) =>
			this.request(
				'PATCH',
				`/idp/identities/${encodeURIComponent(idTag)}`,
				Types.tIdpIdentity,
				{ data }
			),

		/** GET /idp/api-keys - List API keys for a specified identity */
		listApiKeys: (idTag: string, cursor?: string) =>
			this.requestWithMeta('GET', '/idp/api-keys', Types.tIdpApiKeyList, {
				query: { idTag, cursor }
			}),

		/** POST /idp/api-keys - Create API key for a specified identity */
		createApiKey: (data: Types.CreateIdpApiKeyRequest) =>
			this.request('POST', '/idp/api-keys', Types.tIdpCreateApiKeyResult, { data }),

		/** DELETE /idp/api-keys/{keyId} - Revoke API key */
		deleteApiKey: (keyId: string, idTag: string) =>
			this.request('DELETE', `/idp/api-keys/${keyId}`, T.nullValue, {
				query: { idTag }
			})
	}

	// ========================================================================
	// COMMUNITY ENDPOINTS
	// ========================================================================

	/** Community management endpoints */
	communities = {
		/** POST /communities - Create community profile */
		create: (idTag: string, data: Types.CreateCommunityRequest) =>
			this.request('POST', '/communities', Types.tCommunityProfileResponse, {
				data: { idTag, ...data }
			}),

		/** POST /registrations/verify - Verify community identity availability */
		verify: (data: Types.VerifyCommunityRequest) =>
			this.request('POST', '/registrations/verify', Types.tCommunityVerifyResult, { data })
	}

	// ========================================================================
	// CHANNEL (ROOM) ENDPOINTS
	// ========================================================================

	/** Channel (room) endpoints of this tenant */
	channels = {
		/** GET /channels - Porch listing: rooms with the caller's entry status */
		list: () =>
			this.request('GET', '/channels', T.array(Types.tPorchEntry)) as Promise<
				Types.PorchEntry[]
			>,

		/** POST /channels - Create a room */
		create: (data: Types.CreateChannelRequest) =>
			this.request('POST', '/channels', Types.tChannel, { data }),

		/** PATCH /channels/{name} - Update a room */
		update: (name: string, data: Types.PatchChannelRequest) =>
			this.request('PATCH', `/channels/${encodeURIComponent(name)}`, Types.tChannel, {
				data
			}),

		/** DELETE /channels/{name} - Delete a room. A room with live files rejects with a
		 *  `FetchError` 409, `apiErrorCode` `E-CORE-CONFLICT`, `details.fileCount`. */
		delete: (name: string) =>
			this.request('DELETE', `/channels/${encodeURIComponent(name)}`, T.nullValue),

		/** GET /channels/{name}/members - idTags of the room's members */
		members: (name: string) =>
			this.request('GET', `/channels/${encodeURIComponent(name)}/members`, T.array(T.string))
	}

	// ========================================================================
	// PARTNER ENDPOINTS
	// ========================================================================

	/** Partner communities and the connection map */
	partners = {
		/** GET /partners/map - Own tenant's stored partner graph (owner only) */
		map: () => this.request('GET', '/partners/map', Types.tPartnerMap),

		/** POST /partners/sync - Schedule a partner graph sync (owner only) */
		sync: () => this.request('POST', '/partners/sync', T.struct({ scheduled: T.boolean }))
	}

	// ========================================================================
	// ADMIN ENDPOINTS
	// ========================================================================

	/** Admin endpoints for system administration */
	admin = {
		/** GET /admin/tenants - List all tenants */
		listTenants: (query?: Types.ListTenantsQuery) =>
			this.requestWithMeta('GET', '/admin/tenants', Types.tListTenantsResult, {
				query: query as Record<string, string | number | boolean | undefined>
			}),

		/** GET /admin/audit - Server-wide audit log (site admin) */
		listAudit: (query?: Types.AdminAuditListQuery) =>
			this.requestWithMeta('GET', '/admin/audit', Types.tAdminAuditListResult, {
				query: query as Record<string, string | number | boolean | undefined>
			}),

		/** GET /admin/audit with `Accept: text/csv` - Audit log as CSV (same filters, up to
		 *  100k rows). The token goes in the Authorization header, not the URL; save with `downloadBlob`. */
		exportAuditCsv: (
			query?: Types.AdminAuditListQuery,
			opts?: { signal?: AbortSignal }
		): Promise<Blob> => {
			const params = new URLSearchParams()
			for (const [key, val] of Object.entries(query ?? {})) {
				if (val !== undefined && val !== '') params.set(key, String(val))
			}
			// Raw fetch: the body is a Blob, which apiFetchHelper can't return
			const url = `${getInstanceUrl(this.opts.idTag)}/api/admin/audit?${params}`
			return this.withAuthRecovery(async (token) => {
				const res = await fetch(url, {
					headers: {
						Accept: 'text/csv',
						...(token ? { Authorization: `Bearer ${token}` } : {})
					},
					signal: opts?.signal
				})
				if (!res.ok) throw fetchErrorFromResponse(res.status, await res.text())
				return res.blob()
			}, opts)
		},

		/** POST /admin/tenants/:idTag/password/reset - Send password reset email */
		sendPasswordReset: (idTag: string) =>
			this.request(
				'POST',
				`/admin/tenants/${encodeURIComponent(idTag)}/password/reset`,
				Types.tPasswordResetResponse
			),

		/** POST /admin/tenants/:idTag/mfa/reset - Clear a tenant's TOTP (lost device); 204 */
		resetMfa: (idTag: string) =>
			this.request(
				'POST',
				`/admin/tenants/${encodeURIComponent(idTag)}/mfa/reset`,
				T.nullValue
			),

		/** POST /admin/tenants/:idTag/suspend - Block the tenant's logins; 204 */
		suspendTenant: (idTag: string) =>
			this.request(
				'POST',
				`/admin/tenants/${encodeURIComponent(idTag)}/suspend`,
				T.nullValue
			),

		/** POST /admin/tenants/:idTag/resume - Clear both suspension and expiry; 204 */
		resumeTenant: (idTag: string) =>
			this.request('POST', `/admin/tenants/${encodeURIComponent(idTag)}/resume`, T.nullValue),

		/** PATCH /admin/tenants/:idTag - Set the expiry (ISO 8601), or clear it with null */
		setTenantExpiry: (idTag: string, expiresAt: string | null) =>
			this.request(
				'PATCH',
				`/admin/tenants/${encodeURIComponent(idTag)}`,
				Types.tTenantView,
				{
					data: { expiresAt }
				}
			),

		/** PATCH /admin/tenants/:idTag - Set the storage quota override in bytes (rounded up to
		 *  whole GiB by the server), or clear it with null */
		setTenantStorageQuota: (idTag: string, storageQuotaOverride: number | null) =>
			this.request(
				'PATCH',
				`/admin/tenants/${encodeURIComponent(idTag)}`,
				Types.tTenantView,
				{
					data: { storageQuotaOverride }
				}
			),

		/** GET /admin/backup - Backup running flag, last run and kept snapshots */
		backupStatus: () => this.request('GET', '/admin/backup', Types.tBackupStatus),

		/** GET /admin/doc-schemas - Document counts per content type and schema */
		docSchemaCounts: () =>
			this.request('GET', '/admin/doc-schemas', T.array(Types.tDocSchemaCount)),

		/** GET /admin/memory - What uses the server's memory, and how much is left */
		memoryStatus: () => this.request('GET', '/admin/memory', Types.tMemoryStatus),

		/** POST /admin/backup - Start a backup in the background; 202, 409 while one runs */
		runBackup: () => this.request('POST', '/admin/backup', T.nullValue),

		/** POST /admin/tenants/:idTag/purge - Permanently delete a tenant and all its data. */
		purgeTenant: (idTag: string, data: { confirmIdTag: string }) =>
			this.request(
				'POST',
				`/admin/tenants/${encodeURIComponent(idTag)}/purge`,
				Types.tPurgeTenantResponse,
				{
					data
				}
			),

		/** POST /admin/email/test - Send a test email to verify SMTP configuration */
		sendTestEmail: (to: string) =>
			this.request('POST', '/admin/email/test', Types.tTestEmailResult, { data: { to } }),

		/** POST /admin/db/maintenance - Compact the search index and reclaim */
		dbMaintenance: () =>
			this.request('POST', '/admin/db/maintenance', Types.tDbMaintenanceResult),

		/** POST /admin/gc - Run a server-wide garbage collection in the background */
		runGc: () => this.request('POST', '/admin/gc', Types.tGcResult),

		/** GET /admin/proxy-sites - List all proxy sites */
		listProxySites: () =>
			this.request('GET', '/admin/proxy-sites', Types.tListProxySitesResult),

		/** POST /admin/proxy-sites - Create a new proxy site */
		createProxySite: (data: Types.CreateProxySiteRequest) =>
			this.request('POST', '/admin/proxy-sites', Types.tProxySiteData, { data }),

		/** GET /admin/proxy-sites/:siteId - Get a proxy site by ID */
		getProxySite: (siteId: string) =>
			this.request('GET', `/admin/proxy-sites/${siteId}`, Types.tProxySiteData),

		/** PATCH /admin/proxy-sites/:siteId - Update a proxy site */
		updateProxySite: (siteId: string, data: Types.UpdateProxySiteRequest) =>
			this.request('PATCH', `/admin/proxy-sites/${siteId}`, Types.tProxySiteData, { data }),

		/** DELETE /admin/proxy-sites/:siteId - Delete a proxy site */
		deleteProxySite: (siteId: string) =>
			this.request('DELETE', `/admin/proxy-sites/${siteId}`, Types.tDeleteProxySiteResult),

		/** POST /admin/proxy-sites/:siteId/renew - Trigger certificate renewal */
		renewProxySiteCert: (siteId: string) =>
			this.request(
				'POST',
				`/admin/proxy-sites/${siteId}/renew`,
				Types.tRenewProxySiteCertResult
			),

		/** POST /admin/community-invites - Send community creation invite to a connected user */
		inviteCommunity: (data: Types.InviteCommunityRequest) =>
			this.request('POST', '/admin/community-invites', Types.tInviteCommunityResult, { data })
	}
}

/**
 * Factory function to create an API client
 *
 * @param opts - Client options (idTag and optional authToken)
 * @returns API client instance
 *
 * @example
 * ```typescript
 * const api = createApiClient({
 *   idTag: 'alice',
 *   authToken: 'jwt-token'
 * })
 * ```
 */
export function createApiClient(opts: ApiClientOpts): ApiClient {
	return new ApiClient(opts)
}

// vim: ts=2
