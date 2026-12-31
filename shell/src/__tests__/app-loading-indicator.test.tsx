// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The overlay must never be left mounted at `opacity: 0`.
 *
 * `AppLoadingIndicator` resets `fadingOut` only from the 200ms fade timer, and `stage`
 * is an effect dependency — so a stage change during the fade ran the cleanup, killed
 * the timer and stranded `fadingOut === true`. The embed hits this every time: the app
 * bus fires `notifyReady('auth')` on a successful handshake, and the CRDT socket then
 * closes 4403 ~50ms later. Spinner → "You no longer have access" → blank box.
 */

import { jest } from '@jest/globals'
import { act, render } from '@testing-library/react'
import * as React from 'react'

jest.unstable_mockModule('react-i18next', () => ({
	useTranslation: () => ({ t: (key: string, fallback?: string) => fallback ?? key })
}))

// the real generic icon concepts, so the mock never lacks an `Ic*` the shell imports
const icons = await import('../../../libs/react/src/icons.js')

jest.unstable_mockModule('@cloudillo/react', () => ({
	...icons,
	Button: ({ children }: { children?: React.ReactNode }) => (
		<button type="button">{children}</button>
	),
	EmptyState: ({ title }: { title?: React.ReactNode }) => <div>{title}</div>,
	// The real spinner is itself the status region, labelled with the stage text.
	LoadingSpinner: ({ label }: { label?: string }) => <div role="status" aria-label={label} />,
	VBox: (props: React.HTMLAttributes<HTMLDivElement>) => <div {...props} />,
	mergeClasses: (...c: unknown[]) => c.filter(Boolean).join(' ')
}))

const { AppLoadingIndicator } = await import('../apps/AppLoadingIndicator.js')

const SHOW_DELAY_MS = 300
const FADE_MS = 200

beforeEach(() => {
	jest.useFakeTimers()
})

afterEach(() => {
	jest.useRealTimers()
})

function advance(ms: number) {
	act(() => {
		jest.advanceTimersByTime(ms)
	})
}

describe('AppLoadingIndicator', () => {
	it('should show the error at full opacity when it arrives mid-fade', () => {
		const { container, rerender } = render(<AppLoadingIndicator stage="connecting" />)
		advance(SHOW_DELAY_MS + 1)

		rerender(<AppLoadingIndicator stage="ready" />)
		// Inside the fade window: the timer that resets `fadingOut` has not fired yet.
		advance(100)

		rerender(<AppLoadingIndicator stage="error" errorCode={4403} />)
		advance(FADE_MS + 1)

		const overlay = container.querySelector('.c-app-loading')
		expect(overlay).not.toBeNull()
		expect(overlay?.className).not.toContain('c-app-loading--fade-out')
		expect(overlay?.textContent).toContain('You no longer have access')
	})

	it('should still hide once ready with no error', () => {
		const { container, rerender } = render(<AppLoadingIndicator stage="connecting" />)
		advance(SHOW_DELAY_MS + 1)
		const overlay = container.querySelector('.c-app-loading')
		expect(overlay).not.toBeNull()
		// Progress is a status; only a failure interrupts a screen reader.
		expect(overlay?.getAttribute('role')).toBeNull()
		expect(overlay?.querySelector('[role="status"]')).not.toBeNull()

		rerender(<AppLoadingIndicator stage="ready" />)
		advance(FADE_MS + 1)

		expect(container.innerHTML).toBe('')
	})

	// The key remounts the container, so the alert is a fresh live region rather than a
	// status region whose role was swapped underneath the screen reader.
	it('should become an alert when the error follows a spinner', () => {
		const { container, rerender } = render(<AppLoadingIndicator stage="syncing" />)
		advance(SHOW_DELAY_MS + 1)
		expect(container.querySelector('.c-app-loading [role="status"]')).not.toBeNull()

		rerender(<AppLoadingIndicator stage="error" errorCode={4404} />)

		const overlay = container.querySelector('.c-app-loading')
		expect(overlay?.getAttribute('role')).toBe('alert')
	})

	it('should map the error code to text from a cold mount', () => {
		const { container } = render(<AppLoadingIndicator stage="error" errorCode={4403} />)
		advance(SHOW_DELAY_MS + 1)

		const overlay = container.querySelector('.c-app-loading')
		expect(overlay?.textContent).toContain('You no longer have access')
		expect(overlay?.getAttribute('role')).toBe('alert')
	})

	it.each([
		[4413, 'Document too large to sync'],
		[4414, 'Storage is full'],
		[4422, "Couldn't save your changes"],
		[4429, "Couldn't save your changes"]
	])('should map close code %s to "%s"', (code, text) => {
		const { container } = render(<AppLoadingIndicator stage="error" errorCode={code} />)
		advance(SHOW_DELAY_MS + 1)

		expect(container.querySelector('.c-app-loading')?.textContent).toContain(text)
	})

	it('should keep the fallback message for an unmapped 44xx code', () => {
		const { container } = render(
			<AppLoadingIndicator stage="error" errorCode={4499} errorMessage="boom" />
		)
		advance(SHOW_DELAY_MS + 1)

		expect(container.querySelector('.c-app-loading')?.textContent).toContain('boom')
	})
})

// vim: ts=4
