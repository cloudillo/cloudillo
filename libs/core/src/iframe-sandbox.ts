// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The default iframe sandbox attribute value, for every app whose trust level (`appTrust()` in
 * the shell) is not 'trusted'. It never has 'allow-same-origin': the opaque origin it forces
 * is what stands between an untrusted app and the API origin its bundle is served from.
 *
 * `allow-popups` lets apps open external links; `allow-popups-to-escape-sandbox` makes those
 * popups normal windows instead of sandbox inheritors, as users expect from an external link.
 * An escaped popup (or a top-level visit) of the app's own HTML stays opaque all the same: the
 * backend serves untrusted installed-app files with `Content-Security-Policy: sandbox <these
 * tokens>` (`cloudillo-rs`, `crates/cloudillo-file/src/apkg.rs`). Keep the two lists identical.
 */
export const APP_SANDBOX =
	'allow-scripts allow-forms allow-downloads allow-popups allow-popups-to-escape-sandbox'

/**
 * Sandbox for apps whose trust level is 'trusted' (bundled or third-party): `APP_SANDBOX` plus
 * 'allow-same-origin', so the app shares the API origin `https://cl-o.<idTag>` its bundle is
 * served from (module Workers from URLs, `WebAssembly.instantiateStreaming`, IndexedDB).
 * The iframe stays cross-origin to the shell, so it cannot lift its own sandbox.
 *
 * Trusted apps share that origin's storage with each other: every localStorage key, IndexedDB
 * database name and cache name a trusted app uses MUST be prefixed with its app id.
 *
 * Trust is decided only by the shell (`appTrust()`) — never by an app or a host. Another node's
 * version of our app is trusted only when the user said so for that app and node. Only trusted
 * apps can work offline (service worker), which needs this real origin.
 *
 * This origin holds only as long as the API host never serves active user content (SVG, HTML)
 * without `Content-Security-Policy: sandbox` (cloudillo-rs `cloudillo-file` `handler.rs`, `apkg.rs`).
 *
 * 'allow-modals' is needed for `window.print()` (the quillo PDF export); it also unblocks
 * alert/confirm/prompt. Untrusted apps deliberately don't get it.
 *
 * 'allow-presentation' is not here: `appSandbox()` adds it per app, for a trusted app whose
 * manifest sets `presentation` (prezillo's "Present on…" → wired display / Cast receiver).
 */
export const APP_SANDBOX_TRUSTED = `${APP_SANDBOX} allow-same-origin allow-modals`

/**
 * The sandbox value for an app the shell has (or has not) marked trusted. `presentation` adds
 * 'allow-presentation' (the Presentation API) and is ignored for an untrusted app, so the
 * untrusted list stays identical to the backend's CSP sandbox list.
 */
export function appSandbox(trusted: boolean, opts: { presentation?: boolean } = {}): string {
	if (!trusted) return APP_SANDBOX
	return opts.presentation ? `${APP_SANDBOX_TRUSTED} allow-presentation` : APP_SANDBOX_TRUSTED
}

// vim: ts=4
