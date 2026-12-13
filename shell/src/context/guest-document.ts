// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient } from '@cloudillo/core'
import { atom, getDefaultStore, useAtom } from 'jotai'

import { matchAppRoute } from '../routes.js'

export type GuestFileType = 'BLOB' | 'CRDT' | 'RTDB' | 'FLDR'

export interface GuestDocumentInfo {
	fileName: string
	contentType: string
	fileId: string
	appId: string
	resId: string // Format: "idTag:fileId"
	token: string
	accessLevel: 'read' | 'comment' | 'write'
	/** The token is known to be read-scoped (`accessLevel` maps an unknown level to 'read') */
	tokenReadOnly: boolean
	ownerIdTag: string
	guestName?: string // Guest display name for awareness
	refId?: string // Original share ref, for returning to /s/:refId (static shares)
	fileType?: GuestFileType // 'BLOB' | 'CRDT' | 'RTDB' | 'FLDR' — drives icon + return-path choice
}

export const guestDocumentAtom = atom<GuestDocumentInfo | null>(null)

// One entry per `<tenant>:<refId>` opened this page load, cleared by wipeLocalData;
// a failed exchange evicts its entry, and expired tokens are not sent.
const refTokens = new Map<string, string>()

export function clearRefTokens() {
	refTokens.clear()
}

/** Exchange `refId` for a scoped token. With `refresh`, the last token this ref gave us (or the
 *  guest document's) rides as Bearer so the refresh spends no use; a 401 for it is thrown, not
 *  redeemed. Every result is remembered, every failure forgotten. */
export async function exchangeRefToken(api: ApiClient, refId: string, refresh = true) {
	const key = `${api.idTag}:${refId}`
	const doc = getDefaultStore().get(guestDocumentAtom)
	const token =
		refTokens.get(key) ??
		(doc?.refId === refId && doc.ownerIdTag === api.idTag ? doc.token : undefined)
	try {
		const res = await api.auth.getAccessTokenByRef(
			refId,
			refresh ? { refresh: true, token } : undefined
		)
		refTokens.set(key, res.token)
		return res
	} catch (err) {
		refTokens.delete(key)
		throw err
	}
}

export function useGuestDocument() {
	return useAtom(guestDocumentAtom)
}

/**
 * True while `pathname` addresses the shared document itself — the `/s/<refId>` view or the
 * app route the menu links back to. Guest mode outlives that route (the token in this atom
 * keeps working elsewhere on the node), so this is a question about the *page*, not the session.
 */
export function isGuestDocumentPath(pathname: string, doc: GuestDocumentInfo | null): boolean {
	if (!doc) return false
	if (doc.refId && pathname === `/s/${doc.refId}`) return true
	// BLOB/FLDR shares carry appId='' and only ever live at /s/.
	if (!doc.appId) return false

	const route = matchAppRoute(pathname)
	if (!route || route.appId !== doc.appId || !route.resId) return false
	// Both spellings occur: the menu builds the full `/@owner/app/…` form with an
	// `<owner>:<fileId>` resId, other entry points the context-relative bare fileId.
	return route.resId === doc.resId || route.resId === doc.resId.slice(doc.resId.indexOf(':') + 1)
}

// vim: ts=4
