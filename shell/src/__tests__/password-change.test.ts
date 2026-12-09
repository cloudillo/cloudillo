// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * `finishPasswordChange` in `shell/src/settings/password-change.ts`: after a password change the
 * new session is installed (SW last) and this device keeps exactly one working key, or none.
 */

import type { ApiKeyListItem, LoginResult } from '@cloudillo/core'
import { describe, expect, it } from '@jest/globals'

import { finishPasswordChange } from '../settings/password-change.js'

const STORED = 'storedAAkey-plaintext'
const MINTED = 'mintedBBkey-plaintext'
const res: LoginResult = { tnId: 1, idTag: 'a.example', token: 'tok', name: 'A', profilePic: '' }

function key(plain: string, id: string): ApiKeyListItem {
	return { id, keyPrefix: plain.slice(0, 8), createdAt: '2026-01-01T00:00:00Z' }
}

function fakes(opts: { keys?: ApiKeyListItem[] | Error; storeFails?: boolean } = {}) {
	const calls: string[] = []
	const deps = {
		setApiToken: (idTag: string, token: string) => {
			calls.push(`setApiToken ${idTag} ${token}`)
		},
		setAuth: (auth: Omit<LoginResult, 'apiKey'>) => {
			calls.push(`setAuth ${'apiKey' in auth}`)
		},
		installToken: async (token: string) => {
			calls.push(`installToken ${token}`)
		},
		listApiKeys: async () => {
			calls.push('listApiKeys')
			if (opts.keys instanceof Error) throw opts.keys
			return opts.keys ?? []
		},
		deleteApiKey: async (id: string) => {
			calls.push(`deleteApiKey ${id}`)
		},
		storeKey: async (k: string) => {
			calls.push(`storeKey ${k}`)
			if (opts.storeFails) throw new Error('sw')
		},
		forgetKey: async () => {
			calls.push('forgetKey')
		}
	}
	return { deps, calls }
}

describe('finishPasswordChange', () => {
	it('installs the token and auth, and the SW token after the key write', async () => {
		const { deps, calls } = fakes()
		await finishPasswordChange({ ...res, apiKey: MINTED }, STORED, deps)
		expect(calls[0]).toBe('setApiToken a.example tok')
		expect(calls[1]).toBe('setAuth false')
		expect(calls.indexOf(`storeKey ${MINTED}`)).toBeGreaterThan(-1)
		expect(calls.at(-1)).toBe('installToken tok')
	})

	it('without a stored key, lists nothing and returns undefined', async () => {
		const { deps, calls } = fakes()
		await expect(finishPasswordChange(res, undefined, deps)).resolves.toBeUndefined()
		expect(calls).not.toContain('listApiKeys')
		expect(calls).not.toContain('forgetKey')
	})

	it('stores a new remembered key when the stored one died', async () => {
		const { deps, calls } = fakes({ keys: [key(MINTED, 'm')] })
		await expect(finishPasswordChange({ ...res, apiKey: MINTED }, STORED, deps)).resolves.toBe(
			MINTED.slice(0, 8)
		)
		expect(calls).toContain(`storeKey ${MINTED}`)
		expect(calls).not.toContain('deleteApiKey m')
	})

	it('forgets the dead stored key when no new key came back', async () => {
		const { deps, calls } = fakes({ keys: [] })
		await expect(finishPasswordChange(res, STORED, deps)).resolves.toBeUndefined()
		expect(calls).toContain('forgetKey')
	})

	it('keeps a surviving stored key and deletes the extra minted one', async () => {
		const { deps, calls } = fakes({ keys: [key(STORED, 's'), key(MINTED, 'm')] })
		await expect(finishPasswordChange({ ...res, apiKey: MINTED }, STORED, deps)).resolves.toBe(
			STORED.slice(0, 8)
		)
		expect(calls).toContain('deleteApiKey m')
		expect(calls).not.toContain(`storeKey ${MINTED}`)
		expect(calls).not.toContain('forgetKey')
	})

	it('keeps a surviving stored key when no new key came back', async () => {
		const { deps, calls } = fakes({ keys: [key(STORED, 's')] })
		await expect(finishPasswordChange(res, STORED, deps)).resolves.toBe(STORED.slice(0, 8))
		expect(calls).not.toContain('forgetKey')
	})

	it('forgets the key when storing the new one fails', async () => {
		const { deps, calls } = fakes({ keys: [], storeFails: true })
		await expect(
			finishPasswordChange({ ...res, apiKey: MINTED }, STORED, deps)
		).resolves.toBeUndefined()
		expect(calls).toContain('forgetKey')
		expect(calls.at(-1)).toBe('installToken tok')
	})

	it('treats a failed key list as "gone"', async () => {
		const { deps, calls } = fakes({ keys: new Error('net') })
		await expect(finishPasswordChange({ ...res, apiKey: MINTED }, STORED, deps)).resolves.toBe(
			MINTED.slice(0, 8)
		)
		expect(calls).toContain(`storeKey ${MINTED}`)
	})
})
