// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** What the version prompt lets the user choose, and that trust is never assumed. */

import { jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'

import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

await mockRealCore()
await mockCloudilloReact()
mockI18n()

const { HostVersionDialog } = await import('../doc-schema/HostVersionDialog.js')
type Props = React.ComponentProps<typeof HostVersionDialog>

const HOST_VERSION = "Open with {{host}}'s version"
const READ_ONLY = 'Open read-only'
const TRUST = 'Trust this app from {{host}}'
const NEEDS_TRUST = "This app can only run in {{host}}'s version if you trust it."
const NEEDS_ACCOUNT =
	"This app can only run in {{host}}'s version if it is trusted, which needs an account. You can open the document read-only."
const REMEMBER = 'Always do this for {{host}}'

const onChoose = jest.fn()

function open(props: Partial<Props> = {}) {
	render(
		<HostVersionDialog
			host="host.example"
			diff="newer"
			canSave
			onChoose={onChoose}
			onCancel={() => {}}
			{...props}
		/>
	)
}
const button = (label: string) => screen.queryByText(label)?.closest('button') ?? null
/** A `Button` fires `onClick` only after its press delay */
async function press(label: string) {
	fireEvent.click(button(label) as HTMLButtonElement)
	await act(() => jest.advanceTimersByTimeAsync(300))
}
const tick = (label: string) => fireEvent.click(screen.getByText(label))

beforeEach(() => {
	jest.useFakeTimers()
	onChoose.mockClear()
})
afterEach(() => jest.useRealTimers())

describe('an app that needs trust', () => {
	it("opens the host's version only once it is trusted", async () => {
		open({ needsTrust: true })
		expect(button(HOST_VERSION)?.disabled).toBe(true)
		const note = screen.getByText(NEEDS_TRUST)
		expect(note.id).toBeTruthy()
		expect(button(HOST_VERSION)?.getAttribute('aria-describedby')).toBe(note.id)
		expect(screen.queryByText(NEEDS_ACCOUNT)).toBeNull()
		// Enter submits the form without the button
		fireEvent.submit(document.querySelector('form') as HTMLFormElement)
		expect(onChoose).not.toHaveBeenCalled()

		tick(TRUST)
		expect(button(HOST_VERSION)?.disabled).toBe(false)
		await press(HOST_VERSION)
		expect(onChoose.mock.calls).toEqual([['host', { remember: false, trust: true }]])
	})

	it('can only be read by a guest', async () => {
		open({ needsTrust: true, canSave: false })
		expect(button(HOST_VERSION)).toBeNull()
		expect(screen.getByText(NEEDS_ACCOUNT)).toBeTruthy()
		expect(screen.queryByText(NEEDS_TRUST)).toBeNull()
		expect(document.querySelectorAll('input')).toHaveLength(0)
		await press(READ_ONLY)
		expect(onChoose.mock.calls).toEqual([['read', { remember: false, trust: false }]])
	})
})

it.each([true, false])('explains no trust the app does not need (account: %s)', (canSave) => {
	open({ canSave })
	expect(screen.queryByText(NEEDS_TRUST)).toBeNull()
	expect(screen.queryByText(NEEDS_ACCOUNT)).toBeNull()
})

it('does not ask for trust that is given already', () => {
	open({ trusted: true })
	expect(screen.queryByText(TRUST)).toBeNull()
	expect(screen.getByText(REMEMBER)).toBeTruthy()
})

it('passes on both decisions', async () => {
	open()
	tick(TRUST)
	tick(REMEMBER)
	await press(HOST_VERSION)
	expect(onChoose.mock.calls).toEqual([['host', { remember: true, trust: true }]])
})

it('never trusts when opening read-only', async () => {
	open()
	tick(TRUST)
	tick(REMEMBER)
	await press(READ_ONLY)
	expect(onChoose.mock.calls).toEqual([['read', { remember: true, trust: false }]])
})

// vim: ts=4
