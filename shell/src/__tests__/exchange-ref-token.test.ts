// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * `exchangeRefToken` in `shell/src/context/guest-document.ts`: which Bearer rides along on a
 * share-ref token refresh. The last token a ref gave us wins; the guest document's token is used
 * only for its own ref, never for another one.
 */

import type { ApiClient } from '@cloudillo/core'
import { beforeEach, describe, expect, it, jest } from '@jest/globals'
import { getDefaultStore } from 'jotai'

import { clearRefTokens, exchangeRefToken, guestDocumentAtom } from '../context/guest-document.js'

const getAccessTokenByRef = jest.fn<(refId: string, opts?: unknown) => Promise<{ token: string }>>()
const api = { idTag: 'a.example', auth: { getAccessTokenByRef } } as unknown as ApiClient

function setGuestDoc(refId: string, token: string, ownerIdTag = 'a.example') {
	getDefaultStore().set(guestDocumentAtom, { refId, token, ownerIdTag } as never)
}

beforeEach(() => {
	clearRefTokens()
	getDefaultStore().set(guestDocumentAtom, null)
	getAccessTokenByRef.mockReset()
	let n = 0
	getAccessTokenByRef.mockImplementation(async () => ({ token: `tok-${++n}` }))
})

describe('exchangeRefToken', () => {
	it('sends no token on the first call without a guest document', async () => {
		await exchangeRefToken(api, 'ref1')
		expect(getAccessTokenByRef).toHaveBeenCalledWith('ref1', {
			refresh: true,
			token: undefined
		})
	})

	it("uses the guest document's token for its own ref", async () => {
		setGuestDoc('ref1', 'guest-tok')
		await exchangeRefToken(api, 'ref1')
		expect(getAccessTokenByRef).toHaveBeenCalledWith('ref1', {
			refresh: true,
			token: 'guest-tok'
		})
	})

	it("never sends the guest document's token for another ref", async () => {
		setGuestDoc('other', 'guest-tok')
		await exchangeRefToken(api, 'ref1')
		expect(getAccessTokenByRef).toHaveBeenCalledWith('ref1', {
			refresh: true,
			token: undefined
		})
	})

	it('remembers the token from the previous call', async () => {
		await exchangeRefToken(api, 'ref1')
		await exchangeRefToken(api, 'ref1')
		expect(getAccessTokenByRef).toHaveBeenLastCalledWith('ref1', {
			refresh: true,
			token: 'tok-1'
		})
	})

	it('sends no options without refresh, but still remembers the result', async () => {
		await exchangeRefToken(api, 'ref1', false)
		expect(getAccessTokenByRef).toHaveBeenLastCalledWith('ref1', undefined)
		await exchangeRefToken(api, 'ref1')
		expect(getAccessTokenByRef).toHaveBeenLastCalledWith('ref1', {
			refresh: true,
			token: 'tok-1'
		})
	})

	it("never sends the guest document's token to another tenant", async () => {
		setGuestDoc('ref1', 'guest-tok', 'b.example')
		await exchangeRefToken(api, 'ref1')
		expect(getAccessTokenByRef).toHaveBeenCalledWith('ref1', {
			refresh: true,
			token: undefined
		})
	})

	it('keeps remembered tokens apart per tenant', async () => {
		const other = { idTag: 'b.example', auth: { getAccessTokenByRef } } as unknown as ApiClient
		await exchangeRefToken(other, 'ref1')
		await exchangeRefToken(api, 'ref1')
		expect(getAccessTokenByRef).toHaveBeenLastCalledWith('ref1', {
			refresh: true,
			token: undefined
		})
	})

	it('forgets a remembered token once an exchange with it fails', async () => {
		setGuestDoc('ref1', 'guest-tok')
		await exchangeRefToken(api, 'ref1')
		getAccessTokenByRef.mockRejectedValueOnce(new Error('401'))
		await expect(exchangeRefToken(api, 'ref1')).rejects.toThrow('401')
		expect(getAccessTokenByRef).toHaveBeenLastCalledWith('ref1', {
			refresh: true,
			token: 'tok-1'
		})
		await exchangeRefToken(api, 'ref1')
		expect(getAccessTokenByRef).toHaveBeenLastCalledWith('ref1', {
			refresh: true,
			token: 'guest-tok'
		})
	})

	it('forgets remembered tokens after clearRefTokens', async () => {
		await exchangeRefToken(api, 'ref1')
		clearRefTokens()
		await exchangeRefToken(api, 'ref1')
		expect(getAccessTokenByRef).toHaveBeenLastCalledWith('ref1', {
			refresh: true,
			token: undefined
		})
	})
})
