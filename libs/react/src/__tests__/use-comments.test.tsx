// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useComments` and its client: one that is closed or has failed is never used again. */

import { jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'

import { clients, FakeClient } from './fake-rtdb-client.js'

jest.unstable_mockModule('@cloudillo/core', () => ({ getMetaDbId: (id: string) => `${id}~meta` }))
jest.unstable_mockModule('@cloudillo/rtdb', () => ({
	RtdbClient: FakeClient,
	increment: () => ({})
}))

const { useComments } = await import('../comments/useComments.js')

const mount = () =>
	renderHook(
		({ fileId }) =>
			useComments({ fileId, serverUrl: 'wss://x', getToken: () => 't', access: 'write' }),
		{ initialProps: { fileId: 'f1' } }
	)

beforeEach(() => {
	clients.length = 0
})

it('drops a client whose document changed while it was connecting', async () => {
	const { result, rerender } = mount()
	const stop = result.current.subscribeThreads('p:1', () => {})
	stop()
	rerender({ fileId: 'f2' })
	expect(clients[0].disconnected).toBe(true)
	// Its connect may have succeeded just before
	await act(async () => clients[0].open())
	expect(result.current).toMatchObject({ connected: false, sync: undefined })

	result.current.subscribeThreads('p:1', () => {})
	expect(clients).toHaveLength(2)
	expect(clients[1].options.dbId).toBe('f2~meta')
	await act(async () => clients[1].open())
	expect(result.current).toMatchObject({ connected: true, sync: clients[1] })
	expect(clients[1].disconnected).toBe(false)
})

it('disconnects a client that failed, and makes a new one on the next use', async () => {
	const error = jest.spyOn(console, 'error').mockImplementation(() => {})
	const { result } = mount()
	result.current.subscribeThreads('p:1', () => {})
	await act(async () => clients[0].fail(new Error('no')))
	expect(clients[0].disconnected).toBe(true)
	expect(error).toHaveBeenCalledTimes(1)
	result.current.subscribeThreads('p:1', () => {})
	expect(clients).toHaveLength(2)
	error.mockRestore()
})

it('drops a connected client when the document changes', async () => {
	const { result, rerender } = mount()
	result.current.subscribeThreads('p:1', () => {})
	await act(async () => clients[0].open())
	expect(result.current.sync).toBe(clients[0])

	rerender({ fileId: 'f2' })
	expect(clients[0].disconnected).toBe(true)
	expect(result.current).toMatchObject({ connected: false, sync: undefined })

	result.current.subscribeThreads('p:1', () => {})
	expect(clients).toHaveLength(2)
	expect(clients[1].options.dbId).toBe('f2~meta')
})

it('disconnects a connected client on unmount', async () => {
	const { result, unmount } = mount()
	result.current.subscribeThreads('p:1', () => {})
	await act(async () => clients[0].open())
	expect(result.current.sync).toBe(clients[0])

	unmount()
	expect(clients[0].disconnected).toBe(true)
})

// vim: ts=4
