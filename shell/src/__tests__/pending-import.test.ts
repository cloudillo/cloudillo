// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Which app gets the parked source of a converted file: delivering consumes it. */

import { jest } from '@jest/globals'

import { consumePendingImport, setPendingImport } from '../message-bus/handlers/import.js'
import { initLifecycleHandlers } from '../message-bus/handlers/lifecycle.js'
import type { ShellMessageBus } from '../message-bus/shell-bus.js'

const RES_ID = 'alice.org:c1'
const DATA = { sourceMimeType: 'text/csv', fileName: 'a.csv', data: 'YSxi' }

type Handler = (msg: { payload: { stage: string } }, source: unknown) => void

/** Parks an import; `synced` reports that stage from an app registered as `conn` */
function setup() {
	const handlers = new Map<string, Handler>()
	const sendNotify = jest.fn()
	let app: object
	const bus = {
		on: (type: string, handler: Handler) => handlers.set(type, handler),
		getAppTracker: () => ({ getApp: () => app }),
		sendNotify
	}
	initLifecycleHandlers(bus as unknown as ShellMessageBus)
	setPendingImport(RES_ID, DATA)
	const synced = (conn: { access: string; embed?: boolean }) => {
		app = { resId: RES_ID, ...conn }
		handlers.get('app:ready.notify')?.({ payload: { stage: 'synced' } }, {})
	}
	return { sendNotify, synced }
}

beforeEach(() => {
	// setPendingImport arms a 5-minute cleanup timer
	jest.useFakeTimers()
	jest.spyOn(console, 'log').mockImplementation(() => {})
})
afterEach(() => {
	consumePendingImport(RES_ID)
	jest.restoreAllMocks()
	jest.useRealTimers()
})

it('keeps the import for a read-only app until the document is opened for writing', () => {
	const { sendNotify, synced } = setup()
	synced({ access: 'read' })
	expect(sendNotify).not.toHaveBeenCalled()

	synced({ access: 'write' })
	synced({ access: 'write' })
	expect(sendNotify).toHaveBeenCalledTimes(1)
	expect(sendNotify).toHaveBeenCalledWith(expect.anything(), 'import:data.push', DATA)
})

it('never gives the import to an embed', () => {
	const { sendNotify, synced } = setup()
	synced({ access: 'write', embed: true })
	expect(sendNotify).not.toHaveBeenCalled()
	expect(consumePendingImport(RES_ID)).toEqual(DATA)
})

// vim: ts=4
