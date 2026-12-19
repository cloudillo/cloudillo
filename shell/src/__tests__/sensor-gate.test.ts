// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Another node's app bundle gets no compass until the user trusts it. */

import { jest } from '@jest/globals'

import { applySchemaChoices } from '../doc-schema/choice.js'
import { initSensorHandlers } from '../message-bus/handlers/sensor.js'
import type { ShellMessageBus } from '../message-bus/shell-bus.js'

const requestPermission = jest.fn(async () => 'granted')

/** Sends `sensor:compass.sub` as `appName`; whether the shell accepted it */
async function subscribe(appName: string, enabled = true): Promise<boolean> {
	type Handler = (msg: unknown, source: unknown) => Promise<void>
	let handler: Handler | undefined
	const sendResponse = jest.fn()
	initSensorHandlers({
		on: (_type: string, fn: Handler) => {
			handler = fn
		},
		getAppTracker: () => ({ validateSource: () => ({ appName }) }),
		sendResponse
	} as unknown as ShellMessageBus)
	await handler?.({ id: 1, payload: { enabled } }, {})
	expect(sendResponse).toHaveBeenCalledTimes(1)
	return sendResponse.mock.calls[0][3] as boolean
}

beforeEach(() => {
	// No orientation events: accepting a subscriber then starts no listener
	Object.assign(globalThis, { window: {}, DeviceOrientationEvent: { requestPermission } })
	jest.spyOn(console, 'log').mockImplementation(() => {})
	jest.spyOn(console, 'warn').mockImplementation(() => {})
	requestPermission.mockClear()
	applySchemaChoices([])
})
afterEach(() => {
	Reflect.deleteProperty(globalThis, 'window')
	Reflect.deleteProperty(globalThis, 'DeviceOrientationEvent')
	jest.restoreAllMocks()
})

it("refuses an untrusted host's version, without asking for the permission", async () => {
	expect(await subscribe('mapillo@host.example')).toBe(false)
	expect(requestPermission).not.toHaveBeenCalled()
})

it('lets it unsubscribe', async () => {
	expect(await subscribe('mapillo@host.example', false)).toBe(true)
})

it("accepts our own app, and a trusted host's version", async () => {
	expect(await subscribe('mapillo')).toBe(true)
	applySchemaChoices([{ key: 'ui.app_trust.host.example:mapillo', value: true }])
	expect(await subscribe('mapillo@host.example')).toBe(true)
	expect(requestPermission).toHaveBeenCalledTimes(2)
})

// vim: ts=4
