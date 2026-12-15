// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type ApiClient, FetchError } from '@cloudillo/core'
import { jest } from '@jest/globals'

import { loadWall, reloadOn401 } from '../profile/load-wall.js'

function client(result: object[] | Error) {
	const list = jest.fn(async (_q: object) => {
		if (result instanceof Error) throw result
		return result
	})
	return { actions: { list } } as unknown as ApiClient
}

describe('loadWall', () => {
	beforeAll(() => {
		jest.spyOn(console, 'warn').mockImplementation(() => {})
	})

	it('decides through the remote node when it listed the wall', async () => {
		const remote = client([{ id: 'r' }])
		const res = await loadWall(remote, client([{ id: 'o' }]), 'bob.test', true)
		expect(res).toEqual({ actions: [{ id: 'r' }], decideApi: remote })
	})

	it('falls back to own copies with no decide client', async () => {
		const res = await loadWall(
			client(new Error('down')),
			client([{ id: 'o' }]),
			'bob.test',
			true
		)
		expect(res).toEqual({ actions: [{ id: 'o' }], decideApi: null })
	})

	it('decides through the own client on the own wall', async () => {
		const own = client([{ id: 'o' }])
		expect((await loadWall(null, own, 'me.test', true)).decideApi).toBe(own)
	})

	it('returns an empty wall when every client fails', async () => {
		const res = await loadWall(client(new Error('a')), client(new Error('b')), 'bob.test', true)
		expect(res).toEqual({ actions: [], decideApi: null })
	})

	it('an anonymous remote listing gets no decide client', async () => {
		const res = await loadWall(client([{ id: 'r' }]), client([{ id: 'o' }]), 'bob.test', false)
		expect(res).toEqual({ actions: [{ id: 'r' }], decideApi: null })
	})
})

describe('reloadOn401', () => {
	it('reloads on a 401 and rethrows', () => {
		const reload = jest.fn()
		const err = new FetchError('E-AUTH', 'stale', 401)
		expect(() => reloadOn401(reload)(err)).toThrow(err)
		expect(reload).toHaveBeenCalledTimes(1)
	})

	it('rethrows other errors without reloading', () => {
		const reload = jest.fn()
		const err = new FetchError('E-CORE', 'boom', 500)
		expect(() => reloadOn401(reload)(err)).toThrow(err)
		expect(() => reloadOn401(reload)(new Error('x'))).toThrow('x')
		expect(reload).not.toHaveBeenCalled()
	})
})

// vim: ts=4
