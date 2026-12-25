// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'

import { createLivePresence } from '../live-presence.js'

// ESM: `jest` is not a global here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

let awareness: Awareness
let sent: Array<Record<string, unknown> | null>

beforeEach(() => {
	jest.useFakeTimers()
	awareness = new Awareness(new Y.Doc())
	awareness.setLocalStateField('user', 'me')
	sent = []
	awareness.on('update', () => {
		sent.push(awareness.getLocalState())
	})
})

afterEach(() => {
	awareness.destroy()
	jest.useRealTimers()
})

describe('createLivePresence', () => {
	it('sends the first publish at once and keeps the other fields', () => {
		createLivePresence(awareness).publish({ cursor: 1 })
		expect(sent).toEqual([{ user: 'me', cursor: 1 }])
	})

	it('sends the last value of a burst once per interval', () => {
		const live = createLivePresence(awareness)
		for (const cursor of [1, 2, 3]) live.publish({ cursor })
		expect(sent).toHaveLength(1)
		jest.advanceTimersByTime(49)
		expect(sent).toHaveLength(1)
		jest.advanceTimersByTime(1)
		expect(sent.map((s) => s?.cursor)).toEqual([1, 3])

		// The delayed send opens a new interval
		live.publish({ cursor: 4 })
		expect(sent).toHaveLength(2)
		jest.advanceTimersByTime(50)
		expect(sent.map((s) => s?.cursor)).toEqual([1, 3, 4])

		jest.advanceTimersByTime(500)
		expect(sent).toHaveLength(3)
		live.publish({ cursor: 5 })
		expect(sent).toHaveLength(4)
	})

	it('merges two fields into one send', () => {
		const live = createLivePresence(awareness)
		live.publish({ cursor: 1 })
		live.publish({ cursor: 2 })
		live.publish({ editing: 'x' })
		jest.advanceTimersByTime(50)
		expect(sent).toHaveLength(2)
		expect(sent[1]).toEqual({ user: 'me', cursor: 2, editing: 'x' })
	})

	it('clears at once, for good, and leaves other waiting fields alone', () => {
		const live = createLivePresence(awareness)
		live.publish({ editing: 1 })
		live.publish({ editing: 2, cursor: 2 })
		live.clear('editing')
		expect(sent).toHaveLength(2)
		expect(sent[1]?.editing).toBeUndefined()
		jest.advanceTimersByTime(500)
		expect(sent).toHaveLength(3)
		expect(sent[2]).toEqual({ user: 'me', cursor: 2 })
	})

	it('sends nothing when the cleared field was not set', () => {
		createLivePresence(awareness).clear('editing')
		expect(sent).toHaveLength(0)
	})

	it('cancels the waiting send on dispose', () => {
		const live = createLivePresence(awareness)
		live.publish({ cursor: 1 })
		live.publish({ cursor: 2 })
		live.dispose()
		jest.advanceTimersByTime(500)
		expect(sent).toHaveLength(1)
	})

	it('does not bring back a state that was removed', () => {
		const live = createLivePresence(awareness)
		live.publish({ cursor: 1 })
		live.publish({ cursor: 2 })
		awareness.setLocalState(null)
		jest.advanceTimersByTime(50)
		expect(awareness.getLocalState()).toBeNull()
	})
})

// vim: ts=4
