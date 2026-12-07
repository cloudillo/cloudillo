// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The profile header's relationship control: which forms it offers, and when. */

import { jest } from '@jest/globals'
import { fireEvent, render, screen } from '@testing-library/react'
import { atom, createStore, Provider } from 'jotai'
import * as React from 'react'

import { mockCloudilloReact, mockRealCore } from './helpers/mocks.js'

await mockRealCore()
await mockCloudilloReact()

jest.unstable_mockModule('react-i18next', () => ({
	useTranslation: () => ({
		t: (key: string, vars?: Record<string, string>) =>
			key.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars?.[k] ?? '')
	})
}))

const activeContextAtom = atom<{ type: string; name: string } | null>(null)
jest.unstable_mockModule('../context/index.js', () => ({
	activeContextAtom,
	useCtx: () => ({ base: '/~' })
}))

const { RelationshipControl } = await import('../profile/RelationshipControl.js')
type Props = React.ComponentProps<typeof RelationshipControl>

const OPTIONS: Props['options'] = {
	connectAllowed: true,
	followAllowed: true,
	defaultRelation: 'connect',
	inviteOnly: false
}

function setup(props: Partial<Props> = {}, community?: string) {
	const store = createStore()
	if (community) store.set(activeContextAtom, { type: 'community', name: community })
	const cmds = {
		onFollow: jest.fn(),
		onUnfollow: jest.fn(),
		onConnect: jest.fn(),
		onDisconnect: jest.fn(),
		onBlock: jest.fn(),
		onUnblock: jest.fn(),
		onMute: jest.fn(),
		onUnmute: jest.fn(),
		onAcceptRequest: jest.fn(),
		onDeclineRequest: jest.fn(),
		onAcceptInvite: jest.fn(),
		onDeclineInvite: jest.fn()
	}
	const result = render(
		<Provider store={store}>
			<RelationshipControl
				idTag="bob.tld"
				profileType="person"
				localProfile={{ idTag: 'bob.tld' }}
				options={OPTIONS}
				cmds={cmds}
				{...props}
			/>
		</Provider>
	)
	return { ...result, cmds }
}

const btn = (name: string) => screen.queryByRole('button', { name })

describe('RelationshipControl', () => {
	it('defaults to Connect with Follow in the menu', async () => {
		const { cmds } = setup()
		expect(btn('Connect')).toBeTruthy()
		fireEvent.click(btn('More options') as HTMLElement)
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Follow' }))
		expect(cmds.onFollow).toHaveBeenCalledTimes(1)
	})

	it('faces "Follow back" when following is the default and they follow me', () => {
		setup({
			options: { ...OPTIONS, defaultRelation: 'follow' },
			localProfile: { idTag: 'bob.tld', follower: true }
		})
		expect(btn('Follow back')).toBeTruthy()
	})

	it('answers an incoming request with Accept, not a second request', () => {
		setup({ incomingRequest: { actionId: 'a1' } })
		expect(btn('Accept')).toBeTruthy()
		expect(btn('Connect')).toBeNull()
		// Follow is the only form left, so no split button for it
		expect(btn('Follow')).toBeTruthy()
	})

	it('names the community when accepting in a community context', () => {
		setup({ incomingRequest: { actionId: 'a1' } }, 'Club')
		expect(btn('Accept as Club')).toBeTruthy()
	})

	it('shows the pending state instead of the split button', () => {
		setup({ localProfile: { idTag: 'bob.tld', connected: 'pending' } })
		expect(btn('Request sent')).toBeTruthy()
		expect(btn('Connect')).toBeNull()
	})

	it('renders nothing when blocked', () => {
		const { container } = setup({ localProfile: { idTag: 'bob.tld', status: 'blocked' } })
		expect(container.innerHTML).toBe('')
	})
})

// vim: ts=4
