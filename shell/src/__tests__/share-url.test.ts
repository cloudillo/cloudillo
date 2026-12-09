// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * `shell/src/components/ShareCreate/share-url.ts`: a share URL is only ever built from a ref's
 * code; a created ref without one is deleted and the call rejects.
 */

import type { ApiClient, CreateRefRequest, Ref } from '@cloudillo/core'
import { describe, expect, it, jest } from '@jest/globals'

import { createShareUrl, reuseShareUrl } from '../components/ShareCreate/share-url.js'

const HREF = 'https://a.example'
const refs = [{ id: 'r1', code: 'CODE1' }, { id: 'r2' }] as unknown as Ref[]
const data = { type: 'share.file', resourceId: 'f1' } as CreateRefRequest

function fakeApi(ref: Partial<Ref>, deleteFails = false) {
	const create = jest.fn(async () => ref)
	const del = jest.fn(async (_id: string) => {
		if (deleteFails) throw new Error('delete failed')
		return null
	})
	return { api: { refs: { create, delete: del } } as unknown as Pick<ApiClient, 'refs'>, del }
}

describe('reuseShareUrl', () => {
	it('builds the URL from the code, with and without params', () => {
		expect(reuseShareUrl(refs, 'r1', HREF)).toBe(`${HREF}/s/CODE1`)
		expect(reuseShareUrl(refs, 'r1', HREF, 'a=1')).toBe(`${HREF}/s/CODE1?a=1`)
	})

	it('returns undefined for a ref without a code or an unknown id', () => {
		expect(reuseShareUrl(refs, 'r2', HREF)).toBeUndefined()
		expect(reuseShareUrl(refs, 'nope', HREF)).toBeUndefined()
	})
})

describe('createShareUrl', () => {
	it('returns the URL and never deletes when the ref has a code', async () => {
		const { api, del } = fakeApi({ id: 'r9', code: 'C9' })
		await expect(createShareUrl(api, data, HREF)).resolves.toEqual({
			refId: 'r9',
			url: `${HREF}/s/C9`
		})
		expect(del).not.toHaveBeenCalled()
	})

	it('deletes a ref without a code and rejects', async () => {
		const { api, del } = fakeApi({ id: 'r9' })
		await expect(createShareUrl(api, data, HREF)).rejects.toThrow('carries no code')
		expect(del).toHaveBeenCalledWith('r9')
	})

	it('still rejects with the original error when the delete fails', async () => {
		const { api } = fakeApi({ id: 'r9' }, true)
		await expect(createShareUrl(api, data, HREF)).rejects.toThrow('carries no code')
	})
})
