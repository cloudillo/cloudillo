// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useRtdbDocument` and its client: it is disconnected when the document closes or changes. */

import { jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'

import { clients, FakeClient } from './fake-rtdb-client.js'

const bus = {
	init: async () => ({}),
	idTag: 'alice.org',
	access: 'write',
	accessToken: 't',
	refreshToken: async () => 't'
}
jest.unstable_mockModule('@cloudillo/core', () => ({
	getAppBus: () => bus,
	getDocWsUrl: () => 'wss://x'
}))
jest.unstable_mockModule('@cloudillo/rtdb', () => ({
	RtdbClient: FakeClient,
	buildPresenceUser: () => ({})
}))
jest.unstable_mockModule('react-i18next', () => ({ getI18n: () => undefined }))

const { useRtdbDocument } = await import('../useRtdbDocument.js')

/** Mounts the hook and waits until its client has started to connect */
async function mount() {
	const view = renderHook(() => useRtdbDocument('test'))
	await act(async () => {})
	expect(clients).toHaveLength(1)
	return view
}

beforeEach(() => {
	clients.length = 0
	window.location.hash = '#bob.org:f1'
})

it('disconnects a connected client on unmount', async () => {
	const { result, unmount } = await mount()
	await act(async () => clients[0].open())
	expect(result.current).toMatchObject({ connected: true, client: clients[0] })

	unmount()
	expect(clients[0].disconnected).toBe(true)
})

it('replaces a connected client when the hash names another document', async () => {
	const { result } = await mount()
	await act(async () => clients[0].open())

	await act(async () => {
		window.location.hash = '#bob.org:f2'
		window.dispatchEvent(new HashChangeEvent('hashchange'))
	})
	expect(clients[0].disconnected).toBe(true)
	expect(result.current).toMatchObject({ connected: false, client: undefined })
	expect(clients).toHaveLength(2)
	expect(clients[1].options.dbId).toBe('f2')
})

// vim: ts=4
