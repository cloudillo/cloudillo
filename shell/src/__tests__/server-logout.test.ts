// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * `serverLogout` in `shell/src/auth/logout.ts`: reports whether the server half of logout
 * succeeded, so "sign out everywhere" can warn when it did not. Never throws.
 */

import type { ApiClient } from '@cloudillo/core'
import { beforeEach, describe, expect, it, jest } from '@jest/globals'

import { serverLogout } from '../auth/logout.js'

const logout = jest.fn<(data: unknown) => Promise<unknown>>()
const api = { auth: { logout } } as unknown as ApiClient
const getKey = async () => 'key'

beforeEach(() => {
	logout.mockReset()
	logout.mockResolvedValue(null)
	jest.spyOn(console, 'error').mockImplementation(() => {})
})

describe('serverLogout', () => {
	it('returns true and passes everywhere', async () => {
		await expect(serverLogout(api, getKey, true)).resolves.toBe(true)
		expect(logout).toHaveBeenCalledWith({ apiKey: 'key', everywhere: true })
	})

	it('sends everywhere: undefined for a local logout', async () => {
		await serverLogout(api, getKey, false)
		expect(logout).toHaveBeenCalledWith({ apiKey: 'key', everywhere: undefined })
	})

	it('returns false when logout rejects', async () => {
		logout.mockRejectedValue(new Error('net'))
		await expect(serverLogout(api, getKey, true)).resolves.toBe(false)
	})

	it('returns false without calling logout when getApiKey throws', async () => {
		const broken = async (): Promise<string | undefined> => {
			throw new Error('sw')
		}
		await expect(serverLogout(api, broken, true)).resolves.toBe(false)
		expect(logout).not.toHaveBeenCalled()
	})

	it('returns false without an api', async () => {
		await expect(serverLogout(undefined, getKey, true)).resolves.toBe(false)
	})
})
