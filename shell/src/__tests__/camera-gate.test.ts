// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Who may open the camera, and who may read the frames of an open one. */

import { jest } from '@jest/globals'

import { applySchemaChoices } from '../doc-schema/choice.js'
import {
	cleanupCameraSessions,
	initCameraHandlers,
	setCameraCaptureCallback,
	setCameraPreviewCallbacks
} from '../message-bus/handlers/camera.js'
import type { ShellMessageBus } from '../message-bus/shell-bus.js'

type Handler = (msg: unknown, source: unknown) => unknown

const openDialog = jest.fn()
const onPreviewStart = jest.fn()
const onPreviewStop = jest.fn()
const onOverlay = jest.fn()
const sendResponse = jest.fn()

const app = {} as Window
const other = {} as Window
let appName: string
const handlers = new Map<string, Handler>()

/** Sends `camera:capture.req` as `name`; whether the shell accepted it */
async function capture(name: string): Promise<boolean> {
	appName = name
	sendResponse.mockClear()
	await handlers.get('camera:capture.req')?.({ id: 1, payload: { sessionId: 's1' } }, app)
	expect(sendResponse).toHaveBeenCalledTimes(1)
	return sendResponse.mock.calls[0][3] as boolean
}

/** Sends the three messages about an open session */
function useSession(sessionId: string, source: Window) {
	for (const type of ['camera:preview.start', 'camera:overlay.update', 'camera:preview.stop']) {
		handlers.get(type)?.({ payload: { sessionId, frameSeq: 1, overlays: [] } }, source)
	}
}

beforeEach(() => {
	jest.clearAllMocks()
	jest.spyOn(console, 'log').mockImplementation(() => {})
	jest.spyOn(console, 'warn').mockImplementation(() => {})
	applySchemaChoices([])
	setCameraCaptureCallback(openDialog)
	setCameraPreviewCallbacks({ onPreviewStart, onPreviewStop, onOverlay })
	initCameraHandlers({
		on: (type: string, fn: Handler) => handlers.set(type, fn),
		getAppTracker: () => ({ validateSource: () => ({ appName }) }),
		sendResponse
	} as unknown as ShellMessageBus)
})
afterEach(() => {
	cleanupCameraSessions(app)
	jest.restoreAllMocks()
})

it("refuses an untrusted host's version, without opening the dialog or a session", async () => {
	expect(await capture('scanillo@host.example')).toBe(false)
	expect(openDialog).not.toHaveBeenCalled()
	useSession('s1', app)
	expect(onPreviewStart).not.toHaveBeenCalled()
})

it("accepts our own app, and a trusted host's version", async () => {
	expect(await capture('scanillo')).toBe(true)
	applySchemaChoices([{ key: 'ui.app_trust.host.example:scanillo', value: true }])
	expect(await capture('scanillo@host.example')).toBe(true)
	expect(openDialog).toHaveBeenCalledTimes(2)
})

it.each([
	['an unknown session', 'invented', app],
	['the session of another window', 's1', other]
])('ignores messages about %s', async (_name, sessionId, source) => {
	await capture('scanillo')
	useSession(sessionId, source)
	expect(onPreviewStart).not.toHaveBeenCalled()
	expect(onOverlay).not.toHaveBeenCalled()
	expect(onPreviewStop).not.toHaveBeenCalled()
})

it('forwards the messages of the owner', async () => {
	await capture('scanillo')
	useSession('s1', app)
	expect(onPreviewStart).toHaveBeenCalledWith('s1', app, expect.anything())
	expect(onOverlay).toHaveBeenCalledWith('s1', 1, [])
	expect(onPreviewStop).toHaveBeenCalledWith('s1')
})

// vim: ts=4
