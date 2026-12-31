// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * An app reports 4410 when its document was replaced on the server: the shell reloads the frame,
 * once. A repeat right after that shows the error with Retry instead of looping.
 */

import { jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import * as React from 'react'

import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

const HOME = 'home.example'

await mockRealCore()
const toast = { warning: jest.fn() }
await mockCloudilloReact({
	useApi: () => ({ api: { idTag: HOME } }),
	useAuth: () => [null],
	useToast: () => toast
})
mockI18n()

jest.unstable_mockModule('../../package.json', () => ({ version: '1', default: {} }))
jest.unstable_mockModule('../apps/useDocInfo.js', () => ({ useDocInfo: () => undefined }))
const appToken = {
	requestToken: async () => undefined,
	scheduleRenewal: () => {},
	triggerAccessRefresh: async () => {},
	apiRef: { current: { idTag: HOME } },
	authRef: { current: null },
	accessRef: { current: 'write' },
	refIdRef: { current: undefined }
}
jest.unstable_mockModule('../apps/useAppToken.js', () => ({ useAppToken: () => appToken }))

const setPendingRegistration = jest.fn()
const shellBus = { setPendingRegistration, preRegisterApp: () => {}, initApp: () => {} }
const realShellBus = await import('../message-bus/shell-bus.js')
const realBus = await import('../message-bus/index.js')
jest.unstable_mockModule('../message-bus/shell-bus.js', () => ({
	...realShellBus,
	getShellBus: () => shellBus
}))
let reportError:
	| ((win: Window, code: number, message: string, relayed: boolean) => void)
	| undefined
let pushTitle: ((win: Window, title: string | undefined, dirty?: boolean) => void) | undefined
jest.unstable_mockModule('../message-bus/index.js', () => ({
	...realBus,
	onAppTitle: (_win: Window, callback: typeof pushTitle) => {
		pushTitle = callback
	},
	onAppError: (_win: Window, callback: typeof reportError) => {
		reportError = callback
	}
}))

// The shell's own record of a drop that lost edits, set by the `crdt:cache.drop.req` handler
let lostDrop = false
const realCrdt = await import('../message-bus/handlers/crdt.js')
jest.unstable_mockModule('../message-bus/handlers/crdt.js', () => ({
	...realCrdt,
	takeLostDrop: () => {
		const had = lostDrop
		lostDrop = false
		return had
	}
}))

const { MicrofrontendContainer } = await import('../apps/index.js')
const { documentTitleAtom } = await import('../title.js')

beforeEach(() => {
	jest.useFakeTimers()
	toast.warning.mockClear()
	lostDrop = false
})
afterEach(() => jest.useRealTimers())

it('reloads the app of a replaced document once, then shows the error with Retry', () => {
	const { container } = render(
		<MicrofrontendContainer
			app="quillo"
			resId={`${HOME}:f1`}
			appUrl="/apps/quillo/index.html"
		/>
	)
	const frame = container.querySelector('iframe') as HTMLIFrameElement
	const src = frame.getAttribute('src')
	expect(src).toContain('/apps/quillo/index.html')

	const replaced = () => {
		fireEvent.load(frame)
		act(() => reportError?.(window, 4410, 'Document replaced', false))
	}
	replaced()
	expect(frame.getAttribute('src')).toBe('')
	act(() => {
		jest.advanceTimersByTime(100)
	})
	expect(frame.getAttribute('src')).toBe(src)
	expect(setPendingRegistration).toHaveBeenCalledTimes(2)
	expect(screen.queryByText('Retry')).toBeNull()

	replaced()
	// The indicator shows up with a delay
	act(() => {
		jest.advanceTimersByTime(300)
	})
	expect(frame.getAttribute('src')).toBe(src)
	expect(setPendingRegistration).toHaveBeenCalledTimes(2)
	expect(screen.getByText('Retry')).toBeTruthy()
	expect(toast.warning).not.toHaveBeenCalled()
})

it.each([
	['clears the unsaved flag of the document', `${HOME}:f1`, false],
	["leaves another document's flag alone", `${HOME}:f2`, true]
])('Retry %s', async (_name, resId, dirty) => {
	const store = createStore()
	const { container } = render(
		<Provider store={store}>
			<MicrofrontendContainer
				app="quillo"
				resId={`${HOME}:f1`}
				appUrl="/apps/quillo/index.html"
			/>
		</Provider>
	)
	const frame = container.querySelector('iframe') as HTMLIFrameElement
	for (let i = 0; i < 2; i++) {
		fireEvent.load(frame)
		act(() => reportError?.(window, 4410, 'Document replaced', false))
		// The reload, or the delay of the error
		act(() => {
			jest.advanceTimersByTime(300)
		})
	}
	// Only now: the automatic reload clears the flag too
	act(() => store.set(documentTitleAtom, { resId, title: 'Notes', dirty: true }))
	fireEvent.click(screen.getByText('Retry'))
	// `Button` calls back after its press animation
	await act(async () => {
		await jest.advanceTimersByTimeAsync(300)
	})
	expect(store.get(documentTitleAtom)).toEqual({ resId, title: 'Notes', dirty })
})

it('cuts the title that an app pushes, and keeps it on a push without one', () => {
	const store = createStore()
	const { container } = render(
		<Provider store={store}>
			<MicrofrontendContainer
				app="quillo"
				resId={`${HOME}:f1`}
				appUrl="/apps/quillo/index.html"
			/>
		</Provider>
	)
	fireEvent.load(container.querySelector('iframe') as HTMLIFrameElement)
	act(() => pushTitle?.(window, 'x'.repeat(300)))
	expect(store.get(documentTitleAtom).title).toBe('x'.repeat(200))
	act(() => pushTitle?.(window, undefined, true))
	expect(store.get(documentTitleAtom)).toMatchObject({ title: 'x'.repeat(200), dirty: true })
})

it('warns when the replacement dropped unsynced edits, and still reloads', () => {
	const { container } = render(
		<MicrofrontendContainer
			app="quillo"
			resId={`${HOME}:f1`}
			appUrl="/apps/quillo/index.html"
		/>
	)
	const frame = container.querySelector('iframe') as HTMLIFrameElement
	fireEvent.load(frame)
	lostDrop = true
	act(() => reportError?.(window, 4410, 'unsynced edits lost', false))
	expect(toast.warning).toHaveBeenCalledTimes(1)
	expect(frame.getAttribute('src')).toBe('')
})

it("does not take the app's word for lost edits, and still reloads", () => {
	const { container } = render(
		<MicrofrontendContainer
			app="quillo"
			resId={`${HOME}:f1`}
			appUrl="/apps/quillo/index.html"
		/>
	)
	const frame = container.querySelector('iframe') as HTMLIFrameElement
	fireEvent.load(frame)
	act(() => reportError?.(window, 4410, 'unsynced edits lost', false))
	expect(toast.warning).not.toHaveBeenCalled()
	expect(frame.getAttribute('src')).toBe('')
})

it('warns about the lost edits of an embed, and leaves the host app alone', () => {
	const { container } = render(
		<MicrofrontendContainer
			app="quillo"
			resId={`${HOME}:f1`}
			appUrl="/apps/quillo/index.html"
		/>
	)
	const frame = container.querySelector('iframe') as HTMLIFrameElement
	const src = frame.getAttribute('src')
	fireEvent.load(frame)
	lostDrop = true
	act(() => reportError?.(window, 4410, 'unsynced edits lost', true))
	expect(toast.warning).toHaveBeenCalledTimes(1)
	expect(frame.getAttribute('src')).toBe(src)
	expect(screen.queryByText('Retry')).toBeNull()
	// the host's own document is replaced later: no edits of its own were lost
	act(() => reportError?.(window, 4410, 'Document replaced', false))
	expect(toast.warning).toHaveBeenCalledTimes(1)
	expect(frame.getAttribute('src')).toBe('')
})

// vim: ts=4
