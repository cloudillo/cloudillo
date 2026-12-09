// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Share-link (ref) rules shared by ShareDialog, DetailsPanel and ShareCreate. Pure and React-free so
 * the three surfaces cannot drift and so they can be tested without a renderer: these rules live in
 * a `.test.ts` suite, which `shell/jest.config.cjs` runs under `node`, with no DOM.
 */

import { FetchError, type Ref } from '@cloudillo/core'

/**
 * Whether the server replaced this ref's `id` (normally the stored hash, `sha256(code)`) with an
 * opaque `r1~…` digest, which it does for a share READER who is not a manager
 * (`RefResponse::redact` in cloudillo-rs crates/cloudillo-ref/src/handler.rs).
 */
export function isRefRedacted(ref: Pick<Ref, 'redacted'>): boolean {
	return ref.redacted === true
}

/**
 * Edit / delete address the ref BY its `id`. A redacted digest is not one — both
 * `PATCH /refs/:id` and `DELETE /refs/:id` 404 on it — and the server withholding the row outranks
 * any local predicate.
 */
export function canAddressRef(ref: Pick<Ref, 'redacted'>, canManage: boolean): boolean {
	return canManage && !isRefRedacted(ref)
}

/**
 * The link credential for copy / QR / reuse, or undefined. `id` is a hash and builds no working
 * URL; only `code` does, and the server sends it to authorised viewers only.
 */
export function refShareCode(
	ref: Pick<Ref, 'redacted' | 'code'>,
	canManage: boolean
): string | undefined {
	return canAddressRef(ref, canManage) ? ref.code || undefined : undefined
}

/**
 * Reuse candidate for ShareCreate: not redacted, carrying its `code`, and no `nav` param (a ref
 * pinned to one page cannot stand in for a link to another).
 */
export function isRefReusable(ref: Ref): boolean {
	if (!refShareCode(ref, true)) return false
	if (!ref.params) return true
	return !new URLSearchParams(ref.params).has('nav')
}

export type RefLifecycle = 'active' | 'expired' | 'used'

/**
 * Mirrors the filter arms in adapters/meta-adapter-sqlite/src/reference.rs.
 *
 * `'used'` is reported ahead of `'expired'` when both hold: a consumed ref is irrecoverable
 * (`update_ref` refuses to resurrect `count === 0`) while an expiry can still be extended by PATCH.
 */
export function refLifecycle(ref: Pick<Ref, 'expiresAt' | 'count'>, now: Date): RefLifecycle {
	if (ref.count === 0) return 'used'
	if (ref.expiresAt != null) {
		const exp = new Date(ref.expiresAt).getTime()
		if (!Number.isNaN(exp) && exp <= now.getTime()) return 'expired'
	}
	return 'active'
}

/**
 * The user-facing message for a failed ref mutation.
 *
 * Branches on the cloudillo-rs error registry codes (crates/cloudillo-types/src/error.rs).
 *
 * Takes a `t`-like lookup rather than a TFunction so it needs no i18n runtime to test.
 */
export function shareLinkErrorMessage(err: unknown, t: (key: string) => string): string {
	if (err instanceof FetchError) {
		// The grant ceiling: `ensure_grant_within` caps every mint and widen at the caller's own
		// access level.
		if (err.apiErrorCode === 'E-FILE-ACCESSLEVEL') {
			return t('You cannot create a link with more access than you hold on this file.')
		}
		if (err.apiErrorCode === 'E-CORE-INVALID') {
			console.error('Share link rejected', err.descr)
			return t('The server rejected these link settings.')
		}
	}
	return t('Failed to create share link')
}

// vim: ts=4
