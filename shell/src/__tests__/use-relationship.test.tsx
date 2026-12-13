// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useRelationship`: loads my local profile row of someone and runs the commands on it. */

import { jest } from '@jest/globals'
import { act, renderHook, waitFor } from '@testing-library/react'

import { mockCloudilloReact, mockI18n } from './helpers/mocks.js'

const api = {
	profiles: {
		get: jest.fn(async (_idTag: string) => ({ idTag: 'bob.tld', following: false }) as object),
		list: jest.fn(async () => [])
	},
	actions: {
		list: jest.fn(async () => []),
		create: jest.fn(async (_a: object) => ({}))
	}
}
const toast = { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() }
await mockCloudilloReact({
	useAuth: () => [{ idTag: 'me.tld' }],
	useApi: () => ({ api }),
	useToast: () => toast,
	useDialog: () => ({})
})
mockI18n()

const { activeContextAtom } = await import('../context/atoms.js')
// Stable, as the real hooks' are: they sit in the load effect's deps
const apiContext = { getTokenFor: () => undefined }
const trust = { rememberStoredTrust: () => {} }
const communities = { loadCommunities: () => {} }
jest.unstable_mockModule('../context/index.js', () => ({
	activeContextAtom,
	useApiContext: () => apiContext,
	useCommunitiesList: () => communities,
	useProfileTrust: () => trust
}))
jest.unstable_mockModule('../ws-bus.js', () => ({ useWsBus: () => {} }))

const { useRelationship } = await import('../profile/use-relationship.js')

const BOB = { idTag: 'bob.tld', name: 'Bob', type: 'person' }

beforeEach(() => {
	api.profiles.get.mockClear()
	api.actions.create.mockClear()
})

it('fetches nothing while disabled or without an idTag', async () => {
	renderHook(() => useRelationship('bob.tld', BOB, { enabled: false }))
	renderHook(() => useRelationship(undefined, BOB))
	await act(async () => {})
	expect(api.profiles.get).not.toHaveBeenCalled()
})

it('loads the local profile row', async () => {
	const { result } = renderHook(() => useRelationship('bob.tld', BOB))
	await waitFor(() => expect(result.current.localProfile).toBeDefined())
	expect(api.profiles.get).toHaveBeenCalledWith('bob.tld')
	expect(result.current.localProfile).toMatchObject({ following: false })
})

it('follows, and marks the row as followed', async () => {
	const { result } = renderHook(() => useRelationship('bob.tld', BOB))
	await waitFor(() => expect(result.current.localProfile).toBeDefined())

	await act(() => result.current.cmds.onFollow())
	expect(api.actions.create).toHaveBeenCalledWith({ type: 'FLLW', audienceTag: 'bob.tld' })
	expect(result.current.localProfile).toMatchObject({ following: true })
})

// vim: ts=4
