// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The single source of an app's trust level. A leaf module (manifests only, no React, no icon
 * registry) so `message-bus/handlers/embed.ts` and the node-side tests can import it;
 * `manifest-registry.ts` re-exports it.
 */

import { resolveAppId } from './app-name.js'
import { bundledManifests } from './bundled-manifests.js'
import { shellManifests } from './shell-manifests.js'
import type { AppConfigState, TrustLevel } from './utils.js'

const manifests = [...shellManifests, ...bundledManifests]

/**
 * Today: a manifest flagged `untrusted` → 'untrusted' (checked first: a bundled app that renders
 * untrusted file content must never get allow-same-origin), bundled → 'trusted', everything else
 * 'untrusted'. Installed apps will resolve from the backend `installed_apps.trusted` flag once
 * the shell lists them.
 */
export function appTrust(appId: string | undefined): TrustLevel {
	if (isFlaggedUntrusted(appId)) return 'untrusted'
	return manifests.some((m) => m.id === appId && m.kind === 'bundled') ? 'trusted' : 'untrusted'
}

/** The manifest's `untrusted` flag: an app that renders untrusted file content (viewillo) */
export function isFlaggedUntrusted(appId: string | undefined): boolean {
	return manifests.some((m) => m.id === appId && !!m.untrusted)
}

/** The access level an app is launched with: a flagged-untrusted app only ever gets 'read'. */
export function appAccess<A extends string | undefined>(
	appId: string | undefined,
	requested: A
): A | 'read' {
	return isFlaggedUntrusted(appId) ? 'read' : requested
}

/**
 * A caller-supplied (share-link) token as the app may receive it: a flagged-untrusted app gets it
 * only when it is known to be read-scoped. Unknown scope fails closed (`undefined`).
 */
export function appProvidedToken(
	appId: string | undefined,
	token: string | undefined,
	tokenReadOnly: boolean | undefined
): string | undefined {
	return isFlaggedUntrusted(appId) && tokenReadOnly !== true ? undefined : token
}

/** The share-link refId under the same rule: refreshing by it would mint the full share token. */
export function appRefId(
	appId: string | undefined,
	refId: string | undefined,
	tokenReadOnly: boolean | undefined
): string | undefined {
	return appProvidedToken(appId, refId, tokenReadOnly)
}

/**
 * The app a BLOB of `contentType` opens in, or `undefined` for the inline viewer. Only a
 * registered, flagged-untrusted viewer qualifies: the sender controls a BLOB's content type, so
 * `cloudillo/quillo` must not open a trusted app, and the internal `view` app is rendered inline.
 */
export function blobViewerAppId(
	contentType: string,
	appConfig: AppConfigState | undefined
): string | undefined {
	if (!appConfig) return undefined
	const id = resolveAppId(contentType, appConfig.mime)
	return id && isFlaggedUntrusted(id) && appConfig.apps.some((a) => a.id === id) ? id : undefined
}

/** The manifest's `requiresTrusted`: such an app never boots below 'trusted' */
export function appRequiresTrusted(appId: string | undefined): boolean {
	return manifests.some((m) => m.id === appId && !!m.requiresTrusted)
}

/** The manifest's `presentation`: frame it with `allow-presentation` (only when trusted) */
export function appAllowsPresentation(appId: string | undefined): boolean {
	return manifests.some((m) => m.id === appId && !!m.presentation)
}

// vim: ts=4
