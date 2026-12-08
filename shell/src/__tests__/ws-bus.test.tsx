// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useWsBus` through the real socket handler: every frame, in order, filtered, isolated. */

import { jest } from '@jest/globals'
import { act, render } from '@testing-library/react'
import * as React from 'react'

import { mockCloudilloReact, mockRealCore } from './helpers/mocks.js'

await mockRealCore()
await mockCloudilloReact({ useAuth: () => [{ idTag: 'me.tld', token: 'tok' }] })

class FakeSocket {
	static OPEN = 1
	static last: FakeSocket | undefined
	readyState = 0
	onopen?: () => void
	onclose?: (e: { code: number; reason: string }) => void
	onmessage?: (e: { data: string }) => void
	constructor(public url: string) {
		FakeSocket.last = this
	}
	send() {}
	close() {}
}
globalThis.WebSocket = FakeSocket as unknown as typeof WebSocket

const { useWsBus, WsBusRoot } = await import('../ws-bus.js')
type Msg = { type: string; data?: unknown }

function Listener({ types, cb }: { types?: string[]; cb: (m: Msg) => void }) {
	useWsBus(types ? { types } : {}, cb)
	return null
}

it('delivers back-to-back frames in order, filtered, past a throwing listener', () => {
	const filtered: Msg[] = []
	const all: Msg[] = []
	const err = jest.spyOn(console, 'error').mockImplementation(() => {})
	render(
		<WsBusRoot>
			<Listener
				types={['a']}
				cb={(m) => {
					filtered.push(m)
					throw new Error('boom')
				}}
			/>
			<Listener cb={(m) => all.push(m)} />
		</WsBusRoot>
	)
	const sock = FakeSocket.last
	expect(sock).toBeDefined()

	act(() => {
		for (const f of [
			{ type: 'a', data: 1 },
			{ type: 'b', data: 2 },
			{ type: 'a', data: 3 }
		]) {
			sock?.onmessage?.({ data: JSON.stringify(f) })
		}
	})

	expect(all.map((m) => m.data)).toEqual([1, 2, 3])
	expect(filtered.map((m) => m.data)).toEqual([1, 3])
	expect(err).toHaveBeenCalled()
	err.mockRestore()
})

// vim: ts=4
