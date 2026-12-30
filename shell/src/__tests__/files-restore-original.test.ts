// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** "Restore original": the 409 paths of `restoreOriginal`, `canRestoreOriginal` and `filterKept`. */

import type { ApiClient } from '@cloudillo/core'
import { jest } from '@jest/globals'
import type { TFunction } from 'i18next'

import type { File } from '../apps/files/types.js'
import { mockRealCore } from './helpers/mocks.js'

const { FetchError } = await mockRealCore()
const { restoreOriginal } = await import('../apps/files/restore-original.js')
const { canRestoreOriginal, filterKept } = await import('../apps/files/utils.js')
const { TRASH_FOLDER_ID } = await import('../apps/files/types.js')

const t = ((key: string) => key) as unknown as TFunction
const conflict = (code: string) => new FetchError(code, 'conflict', 409, code)

function setup(answers: boolean[], ...failures: unknown[]) {
	const restore = jest.fn(async (_id: string, _opts?: { force?: boolean }) => {
		const err = failures.shift()
		if (err) throw err
	})
	const api = { files: { restoreOriginal: restore } } as unknown as ApiClient
	const confirm = jest.fn(async (..._args: unknown[]) => answers.shift() ?? false)
	const toast = { success: jest.fn(() => ''), error: jest.fn(() => '') }
	const run = () => restoreOriginal(api, 'e1', { confirm, toast, t })
	return { restore, confirm, toast, run }
}

describe('restoreOriginal', () => {
	it('restores once and says so', async () => {
		const { restore, toast, run } = setup([true])
		expect(await run()).toBe(true)
		expect(restore).toHaveBeenCalledTimes(1)
		expect(toast.success).toHaveBeenCalled()
	})

	it('does not force a document that is being converted', async () => {
		const { restore, toast, run } = setup([true], conflict('E-CRDT-CONVERTING'))
		expect(await run()).toBe(false)
		expect(restore).toHaveBeenCalledTimes(1)
		expect(toast.error).toHaveBeenCalled()
	})

	it('forces a document in use once confirmed', async () => {
		const { restore, confirm, run } = setup([true, true], conflict('E-CRDT-INUSE'))
		expect(await run()).toBe(true)
		expect(confirm).toHaveBeenCalledTimes(2)
		expect(restore).toHaveBeenLastCalledWith('e1', { force: true })
	})

	it('does not offer to force any other conflict', async () => {
		const { restore, confirm, toast, run } = setup([true, true], conflict('E-CORE-CONFLICT'))
		expect(await run()).toBe(false)
		expect(confirm).toHaveBeenCalledTimes(1)
		expect(restore).toHaveBeenCalledTimes(1)
		expect(toast.error).toHaveBeenCalled()
	})

	it('stops when forcing is declined', async () => {
		const { restore, toast, run } = setup([true, false], conflict('E-CRDT-INUSE'))
		expect(await run()).toBe(false)
		expect(restore).toHaveBeenCalledTimes(1)
		expect(toast.success).not.toHaveBeenCalled()
	})
})

describe('canRestoreOriginal', () => {
	const kept = {
		id: 'e1',
		keptFor: 'c0',
		tags: ['pre-upgrade'],
		accessLevel: 'write'
	} as unknown as File
	const own = { remote: false, host: 'me.tld', authIdTag: 'me.tld', roles: [] }
	it('allows a writable kept original of the local node', () => {
		expect(canRestoreOriginal(kept, own)).toBe(true)
	})
	it('refuses a plain writer', () => {
		const writer = { ...own, host: 'team.tld', roles: ['contributor'] }
		expect(canRestoreOriginal(kept, writer)).toBe(false)
		expect(canRestoreOriginal(kept, { ...writer, roles: ['leader'] })).toBe(true)
	})
	it('refuses remote, mirrored and trashed rows', () => {
		expect(canRestoreOriginal(kept, { ...own, remote: true })).toBe(false)
		const mirrored = { ...kept, upstream: { idTag: 'other.tld' } } as File
		expect(canRestoreOriginal(mirrored, own)).toBe(false)
		expect(canRestoreOriginal({ ...kept, parentId: TRASH_FOLDER_ID }, own)).toBe(false)
	})
	it('refuses a file that is no original', () => {
		expect(canRestoreOriginal({ ...kept, keptFor: undefined }, own)).toBe(false)
	})
	it('refuses the discarded copy of a restore', () => {
		for (const tags of [undefined, ['other']]) {
			expect(canRestoreOriginal({ ...kept, tags }, own)).toBe(false)
		}
	})
})

describe('filterKept', () => {
	const files = [{ id: 'a', keptFor: 'x' }, { id: 'b' }] as unknown as File[]
	it('keeps only the originals when shown', () => {
		expect(filterKept(files, true).map((f) => f.id)).toEqual(['a'])
	})
	it('lists everything otherwise', () => {
		expect(filterKept(files, false)).toBe(files)
	})
})

// vim: ts=4
