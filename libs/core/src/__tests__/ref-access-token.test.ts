// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { FetchError } from '../api'
import { ApiClient } from '../api-client'

type Opts = { data?: unknown; authToken?: string; skipAuthRecovery?: boolean }

// Unsigned JWT: only the payload's `exp` (seconds) is ever read client-side.
function jwt(expSec: number) {
	const payload = btoa(JSON.stringify({ exp: expSec })).replace(/=+$/, '')
	return `h.${payload}.s`
}
const now = () => Math.floor(Date.now() / 1000)

// Shadow `request` on the instance (no jest.spyOn under ESM); each call takes the next reply.
function setup(replies: Array<unknown | Error>) {
	const client = new ApiClient({ idTag: 'a.example' })
	const calls: Opts[] = []
	client.request = (async (_m: string, _p: string, _t: unknown, opts: Opts) => {
		calls.push(opts)
		const r = replies.shift()
		if (r instanceof Error) throw r
		return r
	}) as typeof client.request
	return { client, calls }
}

const ok = { token: 'new' }

describe('auth.getAccessTokenByRef', () => {
	it('sends a live token as Bearer, without auth recovery', async () => {
		const token = jwt(now() + 600)
		const { client, calls } = setup([ok])
		await expect(client.auth.getAccessTokenByRef('r1', { refresh: true, token })).resolves.toBe(
			ok
		)
		expect(calls).toEqual([
			{ data: { refId: 'r1', refresh: true }, authToken: token, skipAuthRecovery: true }
		])
	})

	it('does not send an expired token', async () => {
		const { client, calls } = setup([ok])
		await client.auth.getAccessTokenByRef('r1', { refresh: true, token: jwt(now() - 10) })
		expect(calls).toHaveLength(1)
		expect(calls[0].authToken).toBeUndefined()
		expect(calls[0].skipAuthRecovery).toBe(true)
	})

	// A retry without the token would redeem the link and spend a use behind the caller's back.
	it.each([401, 403, 500])('rethrows %i with no second call', async (status) => {
		const err = new FetchError('E', 'x', status)
		const { client, calls } = setup([err, ok])
		await expect(
			client.auth.getAccessTokenByRef('r1', { refresh: true, token: jwt(now() + 600) })
		).rejects.toBe(err)
		expect(calls).toHaveLength(1)
	})
})
