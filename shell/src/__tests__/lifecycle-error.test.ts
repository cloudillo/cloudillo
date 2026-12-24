// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** An app's error reaches its frame's callback; one relayed from a nested embed is marked so. */

import { jest } from '@jest/globals'

import { initLifecycleHandlers, onAppError } from '../message-bus/handlers/lifecycle.js'
import type { ShellMessageBus } from '../message-bus/shell-bus.js'

type Handler = (msg: object, source: unknown) => void

it('tells the errors of the app itself from those of its embeds', () => {
	jest.spyOn(console, 'log').mockImplementation(() => {})
	const handlers = new Map<string, Handler>()
	initLifecycleHandlers({
		on: (type: string, handler: Handler) => handlers.set(type, handler)
	} as unknown as ShellMessageBus)
	const win = {} as Window
	const callback = jest.fn()
	onAppError(win, callback)
	const report = (relayed?: boolean) =>
		handlers.get('app:error.notify')?.(
			{ relayed, payload: { code: 4410, message: 'document replaced' } },
			win
		)

	report(true)
	expect(callback).toHaveBeenLastCalledWith(win, 4410, 'document replaced', true)
	report()
	expect(callback).toHaveBeenLastCalledWith(win, 4410, 'document replaced', false)
})

// vim: ts=4
