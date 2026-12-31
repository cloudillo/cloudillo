// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	CLOSE_DENIED,
	CLOSE_REPLACED,
	CLOSE_UNAUTHORIZED,
	closeCodeError,
	createReloadGuard,
	delay,
	resolveAppUrl
} from '@cloudillo/core'
import { jwtRemainingSeconds } from '@cloudillo/core/jwt'
import { Button, EmptyState, useApi, useAuth, useDialog, useToast } from '@cloudillo/react'
import { useAtomValue, useSetAtom } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation, useNavigate, useParams } from 'react-router-dom'

import { version } from '../../package.json'
import { bundleIdentity } from '../app-trust.js'
import { fileViewUpdateAtom, useCtx, useGuestDocument } from '../context/index.js'
import {
	isHostAppTrusted,
	type SchemaChoice,
	saveHostAppTrust,
	saveSchemaChoice,
	schemaChoicesAtom
} from '../doc-schema/choice.js'
import { HostVersionDialog } from '../doc-schema/HostVersionDialog.js'
import { HostWaitNotice } from '../doc-schema/HostWaitNotice.js'
import { needsHostTrust, useHostVersion } from '../doc-schema/index.js'
import {
	appAccess,
	appAllowsPresentation,
	appProvidedToken,
	appRefId,
	appRequiresTrusted,
	disabledApps
} from '../manifest-registry.js'
import { releaseClientIdsForWindow, takeLostDrop } from '../message-bus/handlers/crdt.js'
import { fileIdFromResId, idTagFromResId } from '../message-bus/handlers/resId.js'
import { offAppTitle, onAppError, onAppReady, onAppTitle } from '../message-bus/index.js'
import { getShellBus, type InitAppData } from '../message-bus/shell-bus.js'
import { filesPath } from '../routes.js'
import { documentTitleAtom } from '../title.js'
import { AppFrame } from '../ui/AppFrame.js'
import { useAppConfig } from '../utils.js'
import { AppLoadingIndicator, type LoadingStage } from './AppLoadingIndicator.js'
import type { AccessConflict } from './access-conflict.js'
import { useAppToken } from './useAppToken.js'
import { useDocInfo } from './useDocInfo.js'
import { useIdentityPush } from './useIdentityPush.js'

// How long an app iframe may stay silent before the container shows its error state.
const LOADING_TIMEOUT_MS = 15000
// Of a title that an app, maybe untrusted, pushes; it goes into the browser tab's title
const MAX_TITLE_LENGTH = 200

interface MicrofrontendContainerProps {
	className?: string
	app: string
	resId?: string
	/** Root-relative bundle path; `resolveAppUrl` makes it absolute on the API domain. */
	appUrl: string
	/** Load the bundle from this node instead of ours. Another node's code: untrusted unless the
	 *  user trusts this app from there. */
	bundleIdTag?: string
	access?: 'read' | 'comment' | 'write'
	token?: string // Optional pre-fetched token (for guest access via share links)
	/** The provided `token` is known to be read-scoped */
	tokenReadOnly?: boolean
	refId?: string // Share link ref ID for guest token refresh
	guestName?: string // Optional guest display name for awareness
	params?: string // Launch params as serialized query string
	onAccessConflict?: (outcome: AccessConflict) => void | Promise<void>
}

export function MicrofrontendContainer({
	className,
	app,
	resId,
	appUrl,
	bundleIdTag,
	access: requestedAccess,
	token: callerToken,
	tokenReadOnly,
	refId,
	guestName,
	params,
	onAccessConflict
}: MicrofrontendContainerProps) {
	// The container owns the rule: a flagged-untrusted app is launched read-only and never
	// receives a share token that is not known to be read-scoped.
	const access = appAccess(app, requestedAccess)
	const providedToken = appProvidedToken(app, callerToken, tokenReadOnly)
	// A refresh by refId would mint the full share token: dropped with it
	const appRef = appRefId(app, refId, tokenReadOnly)
	const { t } = useTranslation()
	const toast = useToast()
	const ref = React.useRef<HTMLIFrameElement>(null)
	const { api } = useApi()
	const [auth] = useAuth()
	// A dropped share token leaves a resolved anonymous visitor (`null`) with nothing to load as
	const signInNeeded = !!callerToken && !providedToken && auth === null
	const setDocumentTitle = useSetAtom(documentTitleAtom)
	const documentTitle = useAtomValue(documentTitleAtom)
	// The app marks the document dirty while edits exist only in this tab: made offline,
	// unconfirmed for 2 s, or in an embed (`guardUnsaved()` in `libs/core/src/unsaved-guard.ts`).
	// The prompt lives here because an iframe's own `beforeunload` cannot reliably stop
	// the shell tab from closing. `LeaveGuard` asks on navigation inside the shell.
	const unloadGuard = !!resId && documentTitle.resId === resId && !!documentTitle.dirty
	React.useEffect(() => {
		if (!unloadGuard) return
		const onBeforeUnload = (e: BeforeUnloadEvent) => {
			e.preventDefault()
			e.returnValue = ''
		}
		window.addEventListener('beforeunload', onBeforeUnload)
		return () => window.removeEventListener('beforeunload', onBeforeUnload)
	}, [unloadGuard])
	const [url, setUrl] = React.useState<string | undefined>(undefined)
	const [loadingStage, setLoadingStage] = React.useState<LoadingStage>('connecting')
	const [errorMessage, setErrorMessage] = React.useState<string | undefined>(undefined)
	const [errorCode, setErrorCode] = React.useState<number | undefined>(undefined)
	const [retryCount, setRetryCount] = React.useState(0)
	const host = idTagFromResId(resId)
	const fileId = host ? fileIdFromResId(resId) : resId
	// Extract context from resId (format: "contextIdTag:resource-path")
	const contextIdTag = host || auth?.idTag || api?.idTag
	// `trusted` drives the sandbox, the postMessage target origin and `refused`. Pinned for the
	// mount, as the sandbox of an open frame must not change.
	const { appName: registeredName, trusted } = React.useMemo(
		() => bundleIdentity(app, bundleIdTag),
		[app, bundleIdTag]
	)
	const trustLevel = trusted ? 'trusted' : 'untrusted'
	// A `requiresTrusted` app launched below 'trusted' never boots: AppFrame shows a refusal
	// card and the init effect below does nothing (no token, no iframe, no timeout).
	const requiresTrusted = appRequiresTrusted(app)
	const allowPresentation = appAllowsPresentation(app)
	const refused = requiresTrusted && !trusted
	// Neither launches: no token request, no iframe, no timeout
	const blocked = refused || signInNeeded
	const timeoutRef = React.useRef<number | undefined>(undefined)
	// Track the app window for subscription persistence across effect re-runs
	const appWindowRef = React.useRef<Window | null>(null)
	// Track whether we've subscribed to avoid duplicate subscriptions
	const subscribedRef = React.useRef(false)
	// Track whether initial setup is complete (prevents re-running on auth changes)
	const initializedRef = React.useRef(false)
	// Limits reloads of the frame because its document was replaced
	const [mayReload] = React.useState(createReloadGuard)
	// Refs for values that change but shouldn't trigger effect re-runs
	// Initialize with current values, updated in effect below
	const contextIdTagRef = React.useRef(contextIdTag)
	const providedTokenRef = React.useRef(providedToken)
	const guestNameRef = React.useRef(guestName)
	const paramsRef = React.useRef(params)
	// These refs are for callbacks defined below - initialized to null, updated in effect
	const requestTokenRef = React.useRef<(() => Promise<string | undefined>) | null>(null)
	const scheduleRenewalRef = React.useRef<((token: string) => void) | null>(null)

	// Owns the api/auth/access/refId refs, returned here so the init effect below
	// can read live values without depending on them — see useAppToken.ts.
	const {
		requestToken,
		scheduleRenewal,
		triggerAccessRefresh,
		apiRef,
		authRef,
		accessRef,
		refIdRef
	} = useAppToken({
		iframeRef: ref,
		resId,
		fileId,
		access,
		api,
		auth,
		refId: appRef,
		onAccessConflict
	})

	// Boolean flag that only transitions once (false → true)
	// This prevents effect re-runs on token renewal (api/auth object changes)
	// `api.idTag`, not just `api`: it is the origin the bundle URL is built on
	// (`resolveAppUrl` below), and an empty one yields `https://cl-o./apps/…`.
	const isReady = !!(api?.idTag && (auth !== undefined || providedToken))

	// `providedToken` lets `isReady` flip while `auth` is still `undefined`, so a
	// share-link mount can initialise the app as an anonymous visitor and — since
	// the init effect never re-runs on auth — leave it that way. This corrects it
	// with a targeted push once auth resolves.
	const { record: recordInit, reset: resetInit } = useIdentityPush(auth)

	// Document identity for the app's DocBar, and the shell's document title off
	// the same row. `providedToken` is the share-link guest's file-scoped token —
	// the shell's own client has no session then, and without it the bar could
	// only ever say `unavailable`.
	const docInfo = useDocInfo(resId, providedToken)
	const docInfoRef = React.useRef(docInfo)
	docInfoRef.current = docInfo

	// Keep refs updated with latest values
	// This effect runs on every render to ensure refs always have current values
	React.useEffect(() => {
		contextIdTagRef.current = contextIdTag
		providedTokenRef.current = providedToken
		guestNameRef.current = guestName
		paramsRef.current = params
		requestTokenRef.current = requestToken
		scheduleRenewalRef.current = scheduleRenewal
	})

	// The app also gets one on ready (below): this effect can fire before the
	// iframe window exists, and before the app has installed its listener.
	React.useEffect(() => {
		const appWindow = appWindowRef.current
		const shellBus = getShellBus()
		if (!appWindow || !shellBus || !docInfo) return
		shellBus.sendNotify(appWindow, 'doc:info.push', docInfo)
	}, [docInfo])

	// Cleanup timers on unmount
	React.useEffect(() => {
		return () => {
			if (timeoutRef.current) {
				clearTimeout(timeoutRef.current)
			}
		}
	}, [])

	// Retry handler
	const handleRetry = React.useCallback(() => {
		setLoadingStage('connecting')
		setErrorMessage(undefined)
		setErrorCode(undefined)
		setRetryCount((c) => c + 1)
		// The old frame can no longer clear its flag, and a new one pushes its own
		setDocumentTitle((prev) => (prev.resId === resId ? { ...prev, dirty: false } : prev))
		// Reset the iframe src to trigger reload
		if (ref.current) {
			const currentSrc = ref.current.src
			ref.current.src = ''
			setTimeout(() => {
				if (ref.current) {
					ref.current.src = currentSrc
				}
			}, 100)
		}
	}, [resId, setDocumentTitle])

	React.useEffect(
		function onLoad() {
			// Skip if already initialized (prevents re-running on auth/api changes)
			// Only re-run when core structure changes (app, resId, retry)
			if (initializedRef.current || blocked) {
				return
			}

			// Allow loading if we have auth OR a provided token (for guest share links)
			// Use refs for values that change but shouldn't trigger re-runs
			const currentApi = apiRef.current
			const currentAuth = authRef.current
			const currentProvidedToken = providedTokenRef.current
			const currentAccess = accessRef.current
			const currentContextIdTag = contextIdTagRef.current
			const currentRefId = refIdRef.current
			const currentGuestName = guestNameRef.current
			const currentRequestToken = requestTokenRef.current

			if (
				currentApi?.idTag &&
				(currentAuth !== undefined || currentProvidedToken) &&
				currentRequestToken
			) {
				// Mark as initialized to prevent re-running
				initializedRef.current = true

				// Reset loading stage on mount or retry
				setLoadingStage('connecting')

				// Use provided token if available, otherwise fetch one
				const apiPromise = currentProvidedToken
					? Promise.resolve({ token: currentProvidedToken })
					: currentRequestToken().then((token) => ({ token }))

				const shellBus = getShellBus()
				// Trusted frames share the bundle's real origin; `sendToApp` targets it
				const origin = trusted
					? new URL(resolveAppUrl(bundleIdTag || currentApi.idTag, appUrl)).origin
					: undefined

				// Set pending registration BEFORE loading iframe
				// This ensures token/refId is available when auth:init.req arrives
				if (shellBus && resId) {
					shellBus.setPendingRegistration(resId, {
						token: currentProvidedToken,
						refId: currentRefId,
						access: currentAccess || 'write',
						idTag: currentAuth?.idTag || currentContextIdTag,
						// The shell chose which app to launch, so this name is attested:
						// the share, document, media and camera handlers read
						// `connection.appName` rather than the iframe's `bus.init(name)`.
						appName: registeredName,
						displayName: currentGuestName,
						params: paramsRef.current,
						origin
					})
				}

				// Set timeout for error state
				timeoutRef.current = window.setTimeout(() => {
					setLoadingStage('error')
				}, LOADING_TIMEOUT_MS)

				// Store iframe element reference for cleanup
				const iframeElement = ref.current

				// Define handler as named function for removal
				const onMicrofrontendLoad = async function () {
					// Pre-register app with resId on load (also updates if already registered)
					// Note: contentWindow changes when src is set, so we must get it here
					const currentShellBus = getShellBus()
					const currentAppWindow = ref.current?.contentWindow

					if (!currentShellBus || !currentAppWindow) {
						console.error('[Shell] Failed to initialize app: no shell bus or window')
						setLoadingStage('error')
						if (timeoutRef.current) {
							clearTimeout(timeoutRef.current)
						}
						return
					}

					// Store the window reference for subscription persistence
					appWindowRef.current = currentAppWindow

					// Subscribe to ready notifications from the app
					// Use refs to ensure subscription persists across effect re-runs
					if (!subscribedRef.current) {
						subscribedRef.current = true
						onAppReady(currentAppWindow, (_window, _stage) => {
							// Clear timeout when app reports any ready stage
							if (timeoutRef.current) {
								clearTimeout(timeoutRef.current)
								timeoutRef.current = undefined
							}

							// Any ready notification means the app is functional
							// 'auth' = auth complete, 'synced' = CRDT synced, 'ready' = fully ready
							setLoadingStage('ready')
							// The app's listener is up by now, so this is the push
							// guaranteed to land.
							const info = docInfoRef.current
							if (info) {
								getShellBus()?.sendNotify(currentAppWindow, 'doc:info.push', info)
							}
							// Don't unsubscribe - keep subscription active for potential reconnection scenarios
						})
						onAppError(currentAppWindow, (_window, code, message, relayed) => {
							// Shown whether or not the frame reloads: the edits are gone either way.
							// An embed's lost edits are recorded against this window too.
							// Trusts the shell's own drop record, not the app's message: the app
							// awaits its cache drop before it reports the replacement.
							if (
								code === CLOSE_REPLACED &&
								takeLostDrop(ref.current?.contentWindow)
							) {
								toast.warning(
									t(
										'This document was replaced while you had unsynced changes. Those changes could not be kept.'
									)
								)
							}
							// The embed shows its own error; this app goes on
							if (relayed) return
							// Clear timeout since we have a definitive error
							if (timeoutRef.current) {
								clearTimeout(timeoutRef.current)
								timeoutRef.current = undefined
							}
							// 4401/4403 = app-level auth/forbidden (e.g. CRDT WS
							// rejected the token's scope). The access-token
							// endpoint can succeed while the resource handler
							// later rejects, so this is the second chokepoint
							// where we must reconcile via files.refresh.
							const isAuthError =
								code === CLOSE_UNAUTHORIZED ||
								code === CLOSE_DENIED ||
								code === 401 ||
								code === 403
							if (isAuthError && fileId) {
								// Fire-and-forget — handler will show toast/dialog/navigate.
								void triggerAccessRefresh()
								return
							}
							// The app has dropped its obsolete copy by now; a fresh frame
							// loads the new content.
							if (code === CLOSE_REPLACED && mayReload()) {
								handleRetry()
								return
							}
							setErrorCode(code)
							setErrorMessage(message)
							setLoadingStage('error')
						})
						// App title push: an explicit `title` replaces the file name and
						// the app takes over title management. When omitted the current
						// title is kept and only the dirty flag updates, so a title-less
						// dirty push does not claim the title for the app.
						onAppTitle(currentAppWindow, (_window, title, dirty) => {
							if (!resId) return
							setDocumentTitle((prev) => {
								const sameRes = prev.resId === resId
								return {
									resId,
									title:
										title?.slice(0, MAX_TITLE_LENGTH) ??
										(sameRes ? prev.title : undefined),
									dirty,
									appManaged:
										title !== undefined || (sameRes && !!prev.appManaged)
								}
							})
						})
					}

					// Read latest values from refs for pre-registration
					const latestAccess = accessRef.current
					const latestAuth = authRef.current
					const latestProvidedToken = providedTokenRef.current
					const latestRefId = refIdRef.current

					// Pre-register/update with Window reference now that we have it
					currentShellBus.preRegisterApp(currentAppWindow, {
						appName: registeredName,
						resId,
						idTag: latestAuth?.idTag || contextIdTagRef.current,
						access: latestAccess || 'write',
						token: latestProvidedToken,
						refId: latestRefId,
						displayName: guestNameRef.current,
						params: paramsRef.current,
						origin
					})

					await delay(100) // Wait for app JavaScript to initialize

					try {
						const res = await apiPromise
						// Re-read the latest auth, not the values read before
						// `delay(100)` and the token fetch: on a share-link mount
						// `auth` is routinely still resolving there, and initialising
						// the app as an anonymous visitor makes it publish a guest
						// identity for the rest of its life.
						const initAuth = authRef.current
						const initAccess = accessRef.current
						const initContextIdTag = contextIdTagRef.current
						const latestGuestName = guestNameRef.current
						const latestScheduleRenewal = scheduleRenewalRef.current

						const initData: InitAppData = {
							appName: registeredName,
							idTag: initAuth?.idTag || initContextIdTag,
							// The fallback above hands a share-link guest the
							// context tag, so `idTag` alone cannot tell a visitor
							// from the owner. This is that answer.
							authenticated: !!initAuth?.idTag,
							tnId: initAuth?.tnId,
							roles: initAuth?.roles,
							darkMode: document.body.classList.contains('dark'),
							token: res.token,
							// Load-bearing: without it an app initialised through this
							// push path keeps `state.tokenLifetime === undefined` for
							// its whole life. Derived here rather than inside
							// `requestToken`, so the share-link guest branch — which
							// never goes through `mintAppToken` — is covered too.
							tokenLifetime: res.token ? jwtRemainingSeconds(res.token) : undefined,
							access: initAccess || 'write',
							resId,
							displayName: latestGuestName,
							params: paramsRef.current
						}
						currentShellBus.initApp(currentAppWindow, initData)
						// `auth:init.push` rebuilds the app's state wholesale, so a
						// corrective identity push must re-send this payload with
						// only the identity replaced.
						recordInit(currentAppWindow, initContextIdTag, initData)
						// Schedule proactive token renewal
						if (res.token && latestScheduleRenewal) {
							latestScheduleRenewal(res.token)
						}
					} catch (err) {
						console.error('[Shell] Failed to initialize app:', err)
						currentShellBus.initApp(currentAppWindow, {
							appName: registeredName,
							darkMode: document.body.classList.contains('dark')
						})
					}

					// Note: We no longer use fixed delay - we wait for app:ready.notify
				}

				iframeElement?.addEventListener('load', onMicrofrontendLoad)
				// The bundle is a static asset of OUR node, so this is the home api's
				// idTag — not `currentContextIdTag`, the node the document lives on —
				// unless the user chose the host's version (`bundleIdTag`).
				setUrl(
					`${resolveAppUrl(bundleIdTag || currentApi.idTag, appUrl)}?v=${version}#${resId}`
				)

				// Cleanup on unmount or when core dependencies change (app, resId, retryCount)
				return () => {
					// Remove load event listener
					iframeElement?.removeEventListener('load', onMicrofrontendLoad)

					// Release any Yjs clientId locks held by this app
					const appWindow = appWindowRef.current
					if (appWindow) {
						releaseClientIdsForWindow(appWindow)
						offAppTitle(appWindow)
					}

					// Clean up subscription and initialization state when effect truly re-runs
					// (component unmount or retry, NOT on auth/token changes)
					subscribedRef.current = false
					appWindowRef.current = null
					initializedRef.current = false
					// The recorded payload names a window that is going away — a
					// corrective push into it would target a dead iframe.
					resetInit()

					if (timeoutRef.current) {
						clearTimeout(timeoutRef.current)
						timeoutRef.current = undefined
					}
				}
			}
		},
		// Minimal dependencies - only things that require re-creating the iframe/subscription
		// Auth/token changes are handled by token refresh mechanism and refs, not effect re-runs
		// isReady transitions false→true once when api/auth become available, preventing re-runs on token renewal
		[app, appUrl, bundleIdTag, resId, retryCount, isReady, blocked]
	)

	// clipboard-read/clipboard-write are required for in-app context-menu
	// copy/paste (calcillo's menu actions use the async Clipboard API)
	// Bundles load from the API domain, so shell storage is already out of reach:
	// `swKey` is a host-only cookie (`../pwa/cookie.ts` writes no `Domain=`) and the
	// ServiceWorker registration is scoped to the shell host. Untrusted apps also run in
	// an opaque origin, which keeps them off the SW API entirely. Trusted (bundled) apps
	// get `allow-same-origin` and so share the API origin with each other — never the
	// shell's (see `libs/core/src/iframe-sandbox.ts`).
	// Another node's bundle the user does not trust gets no sensors and cannot read the clipboard.
	const allow =
		bundleIdTag && !trusted
			? 'clipboard-write; fullscreen'
			: 'clipboard-read; clipboard-write; fullscreen; geolocation; accelerometer; gyroscope; magnetometer'
	return (
		<AppFrame
			ref={ref}
			trust={trustLevel}
			requiresTrusted={requiresTrusted}
			allowPresentation={allowPresentation}
			className={className}
			src={url}
			allow={allow}
			allowFullScreen
			autoFocus
		>
			{signInNeeded ? (
				<AppLoadingIndicator stage="error" errorMessage={t('Sign in to view this file')} />
			) : (
				<AppLoadingIndicator
					stage={loadingStage}
					onRetry={closeCodeError(errorCode).retry ? handleRetry : undefined}
					errorMessage={errorMessage}
					errorCode={errorCode}
				/>
			)}
		</AppFrame>
	)
}

export function ExternalApp({ className }: { className?: string }) {
	const [appConfig] = useAppConfig()
	const [auth] = useAuth()
	const { api } = useApi()
	const location = useLocation()
	const navigate = useNavigate()
	const { t } = useTranslation()
	const toast = useToast()
	const dialog = useDialog()
	const setFileViewUpdate = useSetAtom(fileViewUpdateAtom)
	const { appId, '*': rest } = useParams()
	// `ctx.base` addresses a context in a URL; `ctx.idTag` is the tenant behind it, and only
	// the latter may become the owner half of the resId built below — `~` is not a tenant.
	const ctx = useCtx()
	const [guestDocument] = useGuestDocument()
	// Keyed to the resource it was decided for: navigating to another document
	// keeps this component mounted, so an unkeyed flag would pin every later
	// document to the downgraded access. Derived at render time — resetting it in
	// an effect would flash a read-only mount first.
	const [forced, setForced] = React.useState<
		{ resId: string | undefined; access: 'read' | 'comment' } | undefined
	>()
	// The real tenant behind the route's context segment: a `~` reaching the resId below
	// makes `getProxyToken('~')` fail.
	const idTag = ctx.idTag || auth?.idTag || window.location.hostname

	const app = appConfig?.apps.find((a) => a.id === appId)
	const resId = (rest ?? '').indexOf(':') >= 0 ? rest : idTag + ':' + rest
	const forcedAccess = forced && forced.resId === resId ? forced.access : undefined

	// Parse access query parameter
	const searchParams = new URLSearchParams(location.search)
	const rawAccess = searchParams.get('access')
	const access: 'read' | 'comment' | 'write' =
		rawAccess === 'comment' && auth
			? 'comment'
			: rawAccess === 'read' || (!auth && rawAccess !== 'write')
				? 'read'
				: 'write'

	// The saved choices are settings of the user: after a sign-in they load later than `auth`. A
	// guest has none to wait for.
	const choicesLoaded = useAtomValue(schemaChoicesAtom) !== undefined
	const choicesReady = auth === null || (!!auth && (!auth.idTag || choicesLoaded))
	const hostVersion = useHostVersion(
		app?.id,
		resId,
		api?.idTag,
		(forcedAccess ?? access) !== 'read',
		choicesReady
	)
	const { host, canEdit, switchToEditing } = hostVersion
	React.useEffect(
		function offerEditing() {
			if (!canEdit) return
			// Never switches by itself: the remount would lose the reader's place
			const id = toast.info(
				t('{{host}} is available again. You can now edit this document.', { host }),
				{
					duration: 0,
					actions: (
						<Button size="sm" variant="ghost" onClick={switchToEditing}>
							{t('Switch to editing')}
						</Button>
					)
				}
			)
			return () => toast.dismiss(id)
		},
		[canEdit, host, switchToEditing, toast, t]
	)

	// Collect non-access search params as launch params
	const launchParams = new URLSearchParams()
	for (const [k, v] of searchParams) {
		if (k !== 'access') launchParams.set(k, v)
	}
	const paramsStr = launchParams.toString() || undefined

	// Check if this is a guest document navigation and pass the stored token/name
	const isGuestAccess = guestDocument && resId === guestDocument.resId
	const guestToken = isGuestAccess ? guestDocument.token : undefined
	const guestName = isGuestAccess ? guestDocument.guestName : undefined

	// The route's own segment wins here: this is a URL, so `~` is exactly right.
	const filesListPath = filesPath(ctx.base)

	// No title prefetch here: `useDocInfo` inside MicrofrontendContainer resolves
	// the same row local-first and sets `documentTitleAtom` from it, so the tab
	// title and the app's DocBar cannot show different names.

	const handleAccessConflict = React.useCallback(
		async (outcome: AccessConflict) => {
			if (outcome.kind === 'broken') {
				setFileViewUpdate((prev) => ({
					version: (prev?.version ?? 0) + 1,
					file: outcome.file
				}))
				const reason = outcome.file.brokenReason
				const msg =
					reason === 'revoked'
						? t('This file is no longer shared with you.')
						: reason === 'deleted'
							? t('The owner deleted this file.')
							: reason === 'unreachable'
								? t("The owner's server couldn't be reached.")
								: t('This file is no longer available.')
				toast.error(msg)
				navigate(filesListPath)
				return
			}
			if (outcome.kind === 'downgraded') {
				setFileViewUpdate((prev) => ({
					version: (prev?.version ?? 0) + 1,
					file: outcome.file
				}))
				const confirmed = await dialog.confirm(
					t('Open in read-only mode?'),
					t(
						'Your access to this file changed from {{requested}} to {{granted}}. Open in read-only mode?',
						{
							requested: t(outcome.requested),
							granted: t(outcome.granted)
						}
					)
				)
				if (!confirmed) {
					navigate(filesListPath)
					return
				}
				// Re-mount the container with the lower access via state.
				setForced({ resId, access: outcome.granted })
				return
			}
			if (outcome.kind === 'kept') {
				setForced({ resId, access: 'read' })
				return
			}
			if (outcome.kind === 'unsupported' || outcome.kind === 'unchanged') {
				toast.error(t('Access denied.'))
				return
			}
			// outcome.kind === 'error'
			toast.error(t('Unable to verify file access. Please try again.'))
		},
		[navigate, t, toast, dialog, setFileViewUpdate, filesListPath, resId]
	)

	function chooseHostVersion(
		choice: SchemaChoice,
		{ remember, trust }: { remember: boolean; trust: boolean }
	) {
		const { host } = hostVersion
		if (api && host) {
			const saves: Promise<void>[] = []
			// Applied at once, so before `choose`: the app starts with the trust it has then
			if (trust && app) saves.push(saveHostAppTrust(api, host, app.id, true))
			if (remember) saves.push(saveSchemaChoice(api, host, choice))
			Promise.all(saves).catch((err) => {
				console.error('Failed to save app version choice:', err)
				toast.error(t('Failed to save setting. Please try again.'))
			})
		}
		hostVersion.choose(choice)
	}

	// Our bundle may only read a document whose host uses another format version, or an unknown one
	const effectiveAccess = hostVersion.choice === 'read' ? 'read' : (forcedAccess ?? access)

	if (!app && appId && disabledApps.has(appId)) {
		return <EmptyState fill title={t('This app has been disabled by the administrator.')} />
	}

	if (app && hostVersion.pending) return <AppLoadingIndicator stage="connecting" />

	if (app && hostVersion.host && hostVersion.wait) {
		return (
			<HostWaitNotice
				host={hostVersion.host}
				state={hostVersion.wait}
				onRetry={hostVersion.retry}
				onOpenReadOnly={() => hostVersion.choose('read')}
				onBack={() => navigate(filesListPath)}
			/>
		)
	}

	if (app && hostVersion.host && hostVersion.diff && !hostVersion.choice) {
		return (
			<HostVersionDialog
				key={`${app.id}:${resId}`}
				host={hostVersion.host}
				diff={hostVersion.diff}
				needsTrust={needsHostTrust(app.id, hostVersion.host)}
				trusted={isHostAppTrusted(hostVersion.host, app.id)}
				canSave={!!auth?.idTag}
				onChoose={chooseHostVersion}
				onCancel={() => navigate(filesListPath)}
			/>
		)
	}

	return (
		!!app && (
			<MicrofrontendContainer
				key={[resId, forcedAccess, hostVersion.choice].filter(Boolean).join(':')}
				className={className}
				app={app.id}
				resId={resId}
				appUrl={`${app.url}`}
				bundleIdTag={hostVersion.choice === 'host' ? hostVersion.host : undefined}
				access={effectiveAccess}
				token={guestToken}
				tokenReadOnly={isGuestAccess ? guestDocument.tokenReadOnly : undefined}
				guestName={guestName}
				params={paramsStr}
				onAccessConflict={handleAccessConflict}
			/>
		)
	)
}

// vim: ts=4
