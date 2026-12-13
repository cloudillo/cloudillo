// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { PresenceEntry } from '@cloudillo/core'
import { jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'

import { DocBarPresence as DocBarPresenceBare } from '../components/DocBar/DocBarPresence.js'
import { PersonActionsContext } from '../components/Person/PersonActionsContext.js'

/**
 * Faces and roster icons are bare `PresenceAvatar`s (no profile card in the
 * presence stack). An empty node keeps avatars off the app bus and the network.
 */
function DocBarPresence(props: React.ComponentProps<typeof DocBarPresenceBare>) {
	return (
		<PersonActionsContext.Provider value={{ node: {} }}>
			<DocBarPresenceBare {...props} />
		</PersonActionsContext.Provider>
	)
}

const SIGNED_IN: PresenceEntry = {
	name: 'Szilárd Hajba',
	idTag: '@szilu.cloudillo.net',
	connId: '1',
	self: false,
	connections: 1,
	hue: 210
}

const GUEST: PresenceEntry = {
	name: 'Anon',
	connId: '2',
	self: false,
	connections: 1,
	hue: 40
}

/** The faces in the trigger stack, in roster order. */
function faces(container: HTMLElement) {
	return Array.from(container.querySelectorAll('.c-avatar-group .c-avatar')) as HTMLElement[]
}

describe('DocBarPresence', () => {
	// jsdom has no matchMedia; Menu's sheet query stays false, so the roster is a dropdown.
	beforeEach(() => {
		window.matchMedia = ((query: string) => ({
			matches: query === '(hover: hover)',
			media: query,
			addEventListener() {},
			removeEventListener() {}
		})) as unknown as typeof window.matchMedia
	})

	afterEach(() => {
		;(window as { matchMedia?: unknown }).matchMedia = undefined
	})

	it('renders nothing for an empty roster', () => {
		const { container } = render(<DocBarPresence users={[]} />)
		expect(container.firstChild).toBeNull()
	})

	/**
	 * A guest is exactly "no idTag" — nothing about them is verified, so their
	 * ring is dashed. Everyone else wears a solid ring in their identity colour.
	 */
	it('marks a guest avatar and only a guest avatar', () => {
		const { container } = render(<DocBarPresence users={[SIGNED_IN, GUEST]} />)
		const [signedIn, guest] = faces(container)

		expect(signedIn.classList.contains('id-ring')).toBe(true)
		expect(signedIn.classList.contains('guest')).toBe(false)

		expect(guest.classList.contains('id-ring')).toBe(true)
		expect(guest.classList.contains('guest')).toBe(true)
	})

	// A photo carries no identity colour of its own, so the ring has to be told
	// the hue. The initials branch derives the same hue from its own seed.
	it('pins the roster hue on a picture avatar', () => {
		const { container } = render(
			<DocBarPresence users={[{ ...SIGNED_IN, profilePic: 'https://example/pic.webp' }]} />
		)
		const face = faces(container)[0]

		expect(face.style.getPropertyValue('--id-hue')).toBe('210')
		expect(face.classList.contains('c-id-color')).toBe(true)
		expect(face.classList.contains('id-ring')).toBe(true)
	})

	// The idTag, capitalised as a word — not the display name's initials ('SH')
	// and not a shouted tag ('SZ').
	it('draws a monogram from the idTag, not the name', () => {
		const { container } = render(<DocBarPresence users={[SIGNED_IN]} />)
		expect(faces(container)[0].textContent).toBe('Sz')
	})

	it('labels the roster rows', () => {
		const { container } = render(
			<DocBarPresence users={[{ ...SIGNED_IN, self: true }, GUEST]} />
		)
		fireEvent.click(container.querySelector('.c-dropdown-host__trigger') as HTMLElement)

		expect(screen.getByText('Szilárd Hajba (you)')).toBeTruthy()
		expect(screen.getByText('Anon (guest)')).toBeTruthy()
	})

	describe('roster row', () => {
		// The card's full-profile fetch: offline here
		const realFetch = globalThis.fetch
		beforeEach(() => {
			globalThis.fetch = (() => Promise.reject(new Error('offline'))) as typeof fetch
			jest.spyOn(console, 'warn').mockImplementation(() => {})
		})
		afterEach(() => {
			globalThis.fetch = realFetch
			jest.restoreAllMocks()
		})

		async function clickRow(props: React.ComponentProps<typeof DocBarPresenceBare>) {
			const { container } = render(<DocBarPresence {...props} />)
			fireEvent.click(container.querySelector('.c-dropdown-host__trigger') as HTMLElement)
			fireEvent.click(screen.getByText('Szilárd Hajba'))
			await act(async () => {})
		}

		it('opens the profile card, keeping the roster open', async () => {
			await clickRow({ users: [SIGNED_IN, GUEST] })
			expect(screen.getByRole('dialog', { name: SIGNED_IN.idTag })).toBeTruthy()
			expect(screen.getByRole('menu')).toBeTruthy()
		})

		it('calls onUserClick instead when set', async () => {
			const onUserClick = jest.fn()
			await clickRow({ users: [SIGNED_IN, GUEST], onUserClick })
			expect(onUserClick).toHaveBeenCalledWith(SIGNED_IN)
			expect(screen.queryByRole('dialog')).toBeNull()
		})
	})
})

// vim: ts=4
