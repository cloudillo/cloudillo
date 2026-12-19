// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Embed Message Handlers for Shell
 *
 * Handles embed:open.req messages from apps.
 * Obtains scoped tokens via cross-document token exchange and
 * returns embed URLs with nonces for token isolation.
 *
 * The pending registration this mints is consumed by the *relayed* branch of
 * `handlers/auth.ts`, which registers no connection — so nothing here needs the `embed`
 * marker `registerShellEmbed` (`shell/src/shell-embed.ts`) sets. If this path ever grows a
 * registering branch, `embed: true` belongs on the entry.
 */

import {
	appBundleUrl,
	createApiClient,
	EMBED_ERR_CYCLE,
	EMBED_ERR_DEPTH,
	EMBED_ERR_TRUST,
	type EmbedCloseNotify,
	type EmbedOpenReq,
	type EmbedReadOnlyReason
} from '@cloudillo/core'

import { shellEmbedAppName } from '../../app-name.js'
import {
	appAccess,
	appRequiresTrusted,
	appTrust,
	bundleIdentity,
	isFlaggedUntrusted
} from '../../app-trust.js'
// The leaf modules, not manifest-registry.ts: that one pulls in the icon registry and React
import { bundledManifests } from '../../bundled-manifests.js'
import { disabledApps } from '../../disabled-apps.js'
import { getSchemaChoice, schemaChoicesLoaded } from '../../doc-schema/choice.js'
import { fetchHostDiff, hasDocSchema, usableChoice } from '../../doc-schema/index.js'
import { shellManifests } from '../../shell-manifests.js'
import { getAccessSuffix } from '../app-tracker.js'
import type { ShellMessageBus } from '../shell-bus.js'
import { fileIdFromResId, idTagFromResId } from './resId.js'

const MAX_EMBED_DEPTH = 3

/** Whether any manifest declares `embed.render` for this content type */
function canRender(contentType: string): boolean {
	return [...shellManifests, ...bundledManifests].some((m) =>
		m.contentTypes?.some((ct) => ct.mimeType === contentType && !!ct.embed?.render?.length)
	)
}

/**
 * Whether `appName` is one of ours, or another node's version the user trusts. A relayed nested
 * render arrives from the host app's window, so it is the host's attested name that is checked
 * here. A flagged-untrusted app (viewillo) renders hostile content, so it is not ours for this
 * purpose.
 */
function isOwnApp(appName: string | undefined): boolean {
	return (
		appTrust(appName) === 'trusted' ||
		([...shellManifests, ...bundledManifests].some((m) => m.id === appName) &&
			!isFlaggedUntrusted(appName))
	)
}

/**
 * Scoped token for `scope` through the source document `srcFileId`: with the via instance's
 * token for a nested embed (`viaKey`), else the host connection's (its own document), else the
 * shell's api. Tokens are read at call time, so a re-mint uses renewed ones.
 */
async function mintEmbedToken(
	bus: ShellMessageBus,
	appWindow: Window,
	contextIdTag: string,
	srcFileId: string,
	scope: string,
	viaKey?: string
): Promise<{ token: string; access: 'read' | 'write' }> {
	const tracker = bus.getAppTracker()
	const authToken = viaKey
		? tracker.getEmbedToken(appWindow, viaKey)?.token
		: tracker.getApp(appWindow)?.token
	if (viaKey && !authToken) throw new Error('Embed source closed')
	const api = authToken ? createApiClient({ idTag: contextIdTag, authToken }) : bus.getApi()
	const result = await api?.auth.getAccessTokenVia(srcFileId, scope)
	if (!result?.token) {
		throw new Error('Failed to obtain scoped token')
	}
	// What the backend granted, not what was asked: it downgrades silently.
	return { token: result.token, access: result.accessLevel === 'write' ? 'write' : 'read' }
}

/**
 * Initialize embed message handlers on the shell bus
 */
export function initEmbedHandlers(bus: ShellMessageBus): void {
	bus.on('embed:open.req', async (msg: EmbedOpenReq, source) => {
		const appWindow = source as Window
		if (!appWindow) {
			console.error('[Embed] Open request with no source window')
			return
		}

		const connection = bus.getAppTracker().validateSource(source, true)
		if (!connection) {
			console.warn('[Embed] Open request from uninitialized/unknown app')
			bus.sendResponse(
				appWindow,
				'embed:open.res',
				msg.id,
				false,
				undefined,
				'App not initialized'
			)
			return
		}

		// Defence in depth behind the dispatch gate; see EMBED_ALLOWED_MESSAGES in shell-bus.ts.
		if (connection.embed) {
			console.warn('[Embed] Open request from an embed connection')
			bus.sendResponse(
				appWindow,
				'embed:open.res',
				msg.id,
				false,
				undefined,
				'Cannot embed from an embedded document'
			)
			return
		}

		// `ancestors` stays in the schema for compatibility but is not read: the chain comes
		// from the stored via-entry, which the requester cannot forge.
		const { targetFileId, targetContentType, sourceFileId, access, navState, params, mode } =
			msg.payload
		// Headless renders only for sources that declare them: a reflow source would never
		// answer and the host would wait out the whole render deadline
		if (mode === 'render' && !canRender(targetContentType)) {
			bus.sendResponse(
				appWindow,
				'embed:open.res',
				msg.id,
				false,
				undefined,
				'Source cannot render'
			)
			return
		}
		// The backend only checks that the source links to the target; a third-party app
		// must not read back the content of the documents its own document links to
		if (mode === 'render' && !isOwnApp(connection.appName)) {
			bus.sendResponse(appWindow, 'embed:open.res', msg.id, false, undefined, 'Not allowed')
			return
		}
		// The picker and the mass upgrade are the shell's own (shell-embed.ts,
		// doc-schema/migrate-runner.ts); an app may not open one
		if (mode === 'pick-view' || mode === 'migrate') {
			bus.sendResponse(appWindow, 'embed:open.res', msg.id, false, undefined, 'Not allowed')
			return
		}
		// quillo sends `owner:fileId`, the other apps the bare fileId
		const srcFileId = fileIdFromResId(sourceFileId) || sourceFileId
		const tgtFileId = fileIdFromResId(targetFileId) || targetFileId
		// Bound to the requesting window: a top-level app embeds from its own document, a relayed
		// nested embed (embed-relay.ts) only from the document of the embed instance the relay
		// stamped (`relayedFrom`). A child can neither clear `relayed` nor forge `relayedFrom`,
		// so it never borrows the host's token or a sibling embed's.
		// A multi-hop request arrives with `relayed` but no `relayedFrom` (the relay drops
		// it on already-relayed messages) and is refused; MAX_EMBED_DEPTH = 3 forbids it anyway. A
		// deeper limit would need a stamped nonce path.
		const isOwnDoc = !msg.relayed && srcFileId === fileIdFromResId(connection.resId)
		const via =
			!isOwnDoc && msg.relayed && msg.relayedFrom
				? bus.getAppTracker().getEmbedToken(appWindow, msg.relayedFrom)
				: undefined
		if (!isOwnDoc && via?.fileId !== srcFileId) {
			console.warn('[Embed] Open request for a foreign source:', sourceFileId)
			bus.sendResponse(appWindow, 'embed:open.res', msg.id, false, undefined, 'Not allowed')
			return
		}
		const nextAncestorChain = [...(via ? via.ancestors : []), srcFileId]
		const sourceAccess = via ? via.access : connection.access
		const requestedAccess =
			mode !== 'render' && sourceAccess === 'write' ? access || 'read' : 'read'

		// Depth check
		if (nextAncestorChain.length >= MAX_EMBED_DEPTH) {
			console.warn('[Embed] Depth limit exceeded:', nextAncestorChain.length)
			bus.sendResponse(appWindow, 'embed:open.res', msg.id, false, undefined, EMBED_ERR_DEPTH)
			return
		}

		// Cycle check
		if (nextAncestorChain.includes(tgtFileId)) {
			console.warn('[Embed] Circular embed detected:', tgtFileId, 'in', nextAncestorChain)
			bus.sendResponse(appWindow, 'embed:open.res', msg.id, false, undefined, EMBED_ERR_CYCLE)
			return
		}

		const appName = shellEmbedAppName(targetContentType)
		// A flagged-untrusted target (viewillo) only ever gets read, as at top level
		let grantedAccess = appAccess(appName, requestedAccess)
		// Trust level alone decides same-origin, as for a shell-rendered embed (`shell-embed.ts`):
		// a trusted app runs on its real origin, an untrusted one stays sandboxed.
		const trusted = appTrust(appName) === 'trusted'
		// An untrusted host's opaque sandbox is inherited by every frame inside it, so a
		// `requiresTrusted` target needs every host in the chain trusted: the top-level app
		// and, for a relayed request, the embed instance it came through.
		const hostTrusted =
			appTrust(connection.appName) === 'trusted' &&
			(!via || appTrust(via.appName) === 'trusted')
		if (appRequiresTrusted(appName) && (!trusted || !hostTrusted)) {
			bus.sendResponse(appWindow, 'embed:open.res', msg.id, false, undefined, EMBED_ERR_TRUST)
			return
		}

		try {
			const api = bus.getApi()
			// The idTag too, not just the client: an empty one would build the bundle URL
			// as `https://cl-o./apps/<name>/index.html`.
			if (!api?.idTag) {
				throw new Error('API client not available')
			}

			// Turned off by the administrator (filled at boot by `auth/boot.ts`)
			if (appName && disabledApps.has(appName)) {
				bus.sendResponse(
					appWindow,
					'embed:open.res',
					msg.id,
					false,
					undefined,
					'Not allowed'
				)
				return
			}

			// Derive the context idTag from the parent connection so embeds resolve
			// against the active (community) node, not the viewer's home node.
			const contextIdTag = idTagFromResId(connection.resId) || connection.idTag || api.idTag

			// At boot an embed can ask before the user's choices are loaded. A guest has none and
			// would wait forever.
			if (
				mode !== 'render' &&
				contextIdTag !== api.idTag &&
				hasDocSchema(appName) &&
				bus.getAuthState()?.idTag
			) {
				await schemaChoicesLoaded()
			}

			// A host on another document format version must never get ours written into it:
			// the user's choice for that host applies, else the embed opens read-only, as it
			// does while the host's version is not known. Only looked up when it can matter, so a
			// plain read embed does not wait on the host.
			const choice = usableChoice(appName, contextIdTag, getSchemaChoice(contextIdTag))
			const diff =
				mode !== 'render' && (grantedAccess !== 'read' || choice === 'host')
					? await fetchHostDiff(appName, contextIdTag, api.idTag)
					: undefined
			const hostBundle = !!diff && diff !== 'unknown' && choice === 'host'
			const bundle = bundleIdentity(appName, hostBundle ? contextIdTag : undefined)
			// Under an untrusted host the frame is opaque whatever its own trust
			const framed = hostTrusted && bundle.trusted
			let readOnlyReason: EmbedReadOnlyReason | undefined
			// Before `scope` is built, so the token itself is read-only
			if (diff && !hostBundle && grantedAccess !== 'read') {
				grantedAccess = 'read'
				readOnlyReason = diff === 'unknown' ? 'host-unknown' : 'host-version'
			}

			// Through the via instance for a nested embed, else through the host's own document.
			// Re-run by `handlers/auth.ts` when a late reload finds the token stale.
			const viaKey = via ? msg.relayedFrom : undefined
			const scope = `file:${tgtFileId}:${getAccessSuffix(grantedAccess)}`
			const remint = () =>
				mintEmbedToken(bus, appWindow, contextIdTag, srcFileId, scope, viaKey)
			const minted = await remint()

			// Generate nonce for pending registration
			const nonce = `embed-${Date.now()}-${Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(16).padStart(2, '0')).join('')}`

			// Store the token per instance so nested embeds within this one can use it
			bus.getAppTracker().storeEmbedToken(appWindow, `_embed:${nonce}`, {
				fileId: tgtFileId,
				token: minted.token,
				access: minted.access,
				ancestors: nextAncestorChain,
				appName: bundle.appName,
				via: viaKey,
				remint
			})

			const idTag = contextIdTag

			// A direct app URL, not a shell route. The bundle is a static asset of the
			// node serving the shell, so the home api's idTag — NOT `contextIdTag`, which
			// names the community/owner node the *document* lives on. The one exception is
			// `hostBundle` above: the user chose that node's own version.
			const embedUrl = appBundleUrl(hostBundle ? contextIdTag : api.idTag, appName)

			// Set pending registration so the embedded app can init
			// Key includes _embed: prefix to match the resId the app reads from hash
			// Include navState so it can be delivered to the embedded app
			bus.setPendingRegistration(`_embed:${nonce}`, {
				token: minted.token,
				access: minted.access,
				resId: `${idTag}:${tgtFileId}`,
				idTag,
				// Validated against the bundle-name pattern above — never taken from the
				// embedding app unchecked, with unrecognised content types falling back to
				// the viewer. The same value `embedUrl` picks the bundle by, so handlers
				// reading `connection.appName` get an attested name.
				appName: bundle.appName,
				displayName: connection?.displayName,
				navState,
				params,
				mode,
				ancestors: nextAncestorChain,
				origin: framed ? new URL(embedUrl).origin : undefined,
				relayed: true
			})

			bus.sendResponse(appWindow, 'embed:open.res', msg.id, true, {
				embedUrl,
				nonce,
				resId: `${idTag}:${tgtFileId}`,
				trusted: framed,
				readOnlyReason
			})
		} catch (err) {
			console.error('[Embed] Failed to process embed request:', err)
			bus.sendResponse(
				appWindow,
				'embed:open.res',
				msg.id,
				false,
				undefined,
				(err as Error).message
			)
		}
	})

	// A host tore down an embed (or relayed a nested host's teardown): its token goes too.
	// A grandchild's token was stored under the same host window, so one lookup covers both.
	bus.on('embed:close.notify', (msg: EmbedCloseNotify, source) => {
		if (source) bus.getAppTracker().removeEmbedToken(source as Window, msg.payload.key)
	})
}

// vim: ts=4
