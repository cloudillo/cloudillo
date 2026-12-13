// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * `ProfilePopover`: a plain click, tap or Enter/Space opens the card (never the
 * child's navigation), modifier clicks pass through, and actions go to
 * `PersonActionsContext`.
 */

import { jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'

import type { PersonActions } from '../components/Person/PersonActionsContext.js'

/**
 * Stand in for `@cloudillo/core`, built from its submodules — re-importing the
 * package index inside this factory hands back the mock and recurses. Covers
 * `getAppBus`, `delay` (Button), `getFileUrl`/`idHue` (avatars), `createApiClient`
 * (the profile cache), `fetchRemoteFullProfile` (the full profile) and
 * `decodePartners` (the card's partner row).
 */
/** The full-profile fetch; a test may make it fail. */
const fullFetch = jest.fn(async (idTag: string) => ({ idTag, name: 'Ada Lovelace' }))

jest.unstable_mockModule('@cloudillo/core', async () => {
	return {
		...(await (await import('./helpers.js')).coreSubmodules()),
		fetchRemoteFullProfile: fullFetch,
		docBaseName: () => undefined,
		getAppBus: () => ({ idTag: 'node.example', ownerTag: undefined, accessToken: undefined }),
		createApiClient: () => ({
			profiles: {
				getBatch: async (idTags: string[]) =>
					idTags
						.filter((t) => t === '@ada.example')
						.map((idTag) => ({ idTag, name: 'Ada Lovelace' }))
			}
		})
	}
})

const { ProfilePopover } = await import('../components/Person/ProfilePopover.js')
const { PersonActionsContext } = await import('../components/Person/PersonActionsContext.js')
const { resetProfileCache } = await import('../profile-cache.js')

/** `(hover: hover)` matches only on a mouse device; everything else is false. */
function stubMedia(canHover: boolean) {
	window.matchMedia = ((query: string) => ({
		matches: canHover && query === '(hover: hover)',
		media: query,
		addEventListener() {},
		removeEventListener() {}
	})) as unknown as typeof window.matchMedia
}

const actions = {
	node: { tag: 'node.example' },
	openProfile: jest.fn<(idTag: string) => void>(),
	message: jest.fn<(idTag: string) => void>(),
	more: jest.fn<(idTag: string, anchor: HTMLElement) => void>()
}
const childClick = jest.fn()

function renderPopover(
	{
		idTag = '@ada.example',
		value = actions,
		child = (
			<a href="/profile/ada" onClick={() => childClick()}>
				avatar
			</a>
		)
	}: { idTag?: string; value?: PersonActions; child?: React.ReactElement } = {},
	wrap: (el: React.ReactElement) => React.ReactElement = (el) => el
) {
	render(
		wrap(
			<PersonActionsContext.Provider value={value}>
				<ProfilePopover idTag={idTag}>{child}</ProfilePopover>
			</PersonActionsContext.Provider>
		)
	)
	return screen.getByText('avatar')
}

const card = () => document.body.querySelector('.c-popper')

describe('ProfilePopover', () => {
	beforeEach(() => {
		resetProfileCache()
		stubMedia(true)
		actions.openProfile.mockClear()
		actions.message.mockClear()
		actions.more.mockClear()
		childClick.mockClear()
	})

	afterEach(() => {
		;(window as { matchMedia?: unknown }).matchMedia = undefined
	})

	it('opens the card on click instead of following the link', async () => {
		const trigger = renderPopover()
		expect(trigger.getAttribute('aria-haspopup')).toBe('dialog')
		expect(trigger.getAttribute('aria-expanded')).toBe('false')

		// fireEvent returns false when the default (navigation) was prevented
		expect(fireEvent.click(trigger)).toBe(false)
		expect(childClick).not.toHaveBeenCalled()
		expect(card()).not.toBeNull()
		expect(trigger.getAttribute('aria-expanded')).toBe('true')
		await act(async () => {})
		expect(card()?.textContent).toContain('Ada Lovelace')
	})

	it('lets a Ctrl-click through to the child', () => {
		const trigger = renderPopover()
		expect(fireEvent.click(trigger, { ctrlKey: true })).toBe(true)
		expect(childClick).toHaveBeenCalledTimes(1)
		expect(card()).toBeNull()
	})

	it('closes on Escape and returns focus to the trigger', async () => {
		const trigger = renderPopover()
		fireEvent.click(trigger)
		await act(async () => {})

		fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' })
		expect(card()).toBeNull()
		expect(document.activeElement).toBe(trigger)
	})

	it('renders the primary action slot, focus inside the card and first in Tab order', async () => {
		const primaryAction = jest.fn((_idTag: string) => <button type="button">Join</button>)
		const trigger = renderPopover({ value: { ...actions, primaryAction } })
		fireEvent.click(trigger)
		await act(async () => {})

		const surface = card() as HTMLElement
		expect(surface.getAttribute('role')).toBe('dialog')
		expect(surface.contains(document.activeElement)).toBe(true)
		expect(primaryAction).toHaveBeenCalledWith(
			'@ada.example',
			expect.anything(),
			expect.any(Function)
		)

		// Tab from the focused container lands on the first tabbable inside it
		const tabbable = surface.querySelectorAll<HTMLElement>(
			'button, a[href], [tabindex]:not([tabindex="-1"])'
		)
		expect(tabbable[0]?.textContent).toBe('Join')
		// The slot covers messaging in the shell; no footer "Message"
		expect(screen.queryByRole('button', { name: 'Message' })).toBeNull()
	})

	it('shows no ⋯ on your own card', async () => {
		const trigger = renderPopover({ idTag: 'node.example' })
		fireEvent.click(trigger)
		await act(async () => {})

		expect(screen.getByRole('button', { name: 'Open profile' })).toBeTruthy()
		expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
	})

	it('makes a non-interactive child focusable and opens it on Enter', () => {
		const trigger = renderPopover({ child: <span>avatar</span> })
		expect(trigger.getAttribute('tabindex')).toBe('0')
		expect(trigger.getAttribute('role')).toBe('button')
		// Visible text is the accessible name
		expect(trigger.getAttribute('aria-label')).toBeNull()

		fireEvent.keyDown(trigger, { key: 'Enter' })
		expect(card()).not.toBeNull()
	})

	it('inside an open <dialog>, Escape closes the card and not the dialog', async () => {
		const dialogKey = jest.fn()
		const trigger = renderPopover({}, (el) => (
			<dialog open onKeyDown={dialogKey}>
				{el}
			</dialog>
		))
		fireEvent.click(trigger)
		await act(async () => {})
		const dialog = document.querySelector('dialog') as HTMLDialogElement
		expect(dialog.contains(card())).toBe(true)

		fireEvent.keyDown(document.activeElement ?? document, { key: 'Escape' })
		expect(card()).toBeNull()
		expect(dialogKey).not.toHaveBeenCalled()
		expect(dialog.open).toBe(true)
	})

	it('runs the context’s actions and closes', async () => {
		const trigger = renderPopover()
		fireEvent.click(trigger)
		await act(async () => {})
		fireEvent.click(screen.getByRole('button', { name: 'Open profile' }))
		expect(actions.openProfile).toHaveBeenCalledWith('@ada.example')
		expect(card()).toBeNull()

		fireEvent.click(trigger)
		fireEvent.click(screen.getByRole('button', { name: 'More' }))
		expect(actions.more).toHaveBeenCalledWith('@ada.example', trigger)
	})

	it('hands the primary action a close callback', async () => {
		let close: (() => void) | undefined
		const primaryAction = (_idTag: string, _p: unknown, c: () => void) => {
			close = c
			return <button type="button">Join</button>
		}
		const trigger = renderPopover({ value: { ...actions, primaryAction } })
		fireEvent.click(trigger)
		await act(async () => {})
		expect(card()).not.toBeNull()

		act(() => close?.())
		expect(card()).toBeNull()
	})

	it('retries the full profile after a failed fetch', async () => {
		jest.spyOn(console, 'warn').mockImplementation(() => {})
		fullFetch.mockClear()
		fullFetch.mockImplementationOnce(async () => {
			throw new Error('offline')
		})
		const trigger = renderPopover({ idTag: '@retry.example' })
		fireEvent.click(trigger)
		await act(async () => {})
		expect(fullFetch).toHaveBeenCalledTimes(1)
		fireEvent.click(trigger)
		expect(card()).toBeNull()

		// A remount (another avatar, a later page) asks the node again
		document.body.innerHTML = ''
		const again = renderPopover({ idTag: '@retry.example' })
		fireEvent.click(again)
		await act(async () => {})
		expect(fullFetch).toHaveBeenCalledTimes(2)
	})

	it('gives focus back to the trigger when Tab leaves the card', async () => {
		const trigger = renderPopover()
		fireEvent.click(trigger)
		await act(async () => {})

		// Tab off the last button (⋯)
		const more = screen.getByRole('button', { name: 'More' })
		more.focus()
		fireEvent.keyDown(more, { key: 'Tab' })
		expect(card()).toBeNull()
		expect(document.activeElement).toBe(trigger)

		// Shift+Tab off the focused card itself
		fireEvent.click(trigger)
		await act(async () => {})
		const surface = card() as HTMLElement
		expect(document.activeElement).toBe(surface)
		fireEvent.keyDown(surface, { key: 'Tab', shiftKey: true })
		expect(card()).toBeNull()
		expect(document.activeElement).toBe(trigger)
	})

	it('keeps Tab inside the card between its buttons', async () => {
		const trigger = renderPopover()
		fireEvent.click(trigger)
		await act(async () => {})
		const open = screen.getByRole('button', { name: 'Open profile' })
		open.focus()
		fireEvent.keyDown(open, { key: 'Tab' })
		expect(card()).not.toBeNull()
	})

	it('opens on Space on a link trigger, leaving Enter to the link', () => {
		const trigger = renderPopover()
		// Enter on a link fires its click natively; the handler leaves it alone
		expect(fireEvent.keyDown(trigger, { key: 'Enter' })).toBe(true)
		expect(card()).toBeNull()
		expect(fireEvent.keyDown(trigger, { key: ' ' })).toBe(false)
		expect(card()).not.toBeNull()
	})

	it('asks the context who is self', async () => {
		const isSelf = jest.fn((idTag: string) => idTag === '@ada.example')
		const trigger = renderPopover({ value: { ...actions, isSelf } })
		fireEvent.click(trigger)
		await act(async () => {})
		expect(isSelf).toHaveBeenCalledWith('@ada.example')
		expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
	})

	it('opens a sheet on a touch device', async () => {
		stubMedia(false)
		const trigger = renderPopover()
		fireEvent.click(trigger)
		expect(childClick).not.toHaveBeenCalled()

		fireEvent.click(await screen.findByText('Open profile'))
		expect(actions.openProfile).toHaveBeenCalledWith('@ada.example')
	})
})

describe('aboutExcerpt', () => {
	it('strips markdown to one line of plain text', async () => {
		const { aboutExcerpt } = await import('../full-profile.js')
		expect(aboutExcerpt(undefined)).toBeUndefined()
		expect(aboutExcerpt({ about: '' })).toBeUndefined()
		expect(
			aboutExcerpt({
				about: '# Hi\n> **Bold** and _it_ ![pic](a.png)\n- see [site](https://x.y) `code`\n1. done'
			})
		).toBe('Hi Bold and it see site code done')
	})
})

// vim: ts=4
