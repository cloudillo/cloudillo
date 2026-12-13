// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `ProfilePrimaryAction`: the person card's one next step in my relationship to them. */

import { jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { createStore, Provider } from 'jotai'
import * as React from 'react'

import { mockCloudilloReact, mockI18n } from './helpers/mocks.js'

let auth: { idTag: string } | undefined
await mockCloudilloReact({ useAuth: () => [auth] })
mockI18n()

type Rel = {
	localProfile?: Record<string, unknown>
	incomingRequest?: { actionId: string }
	pendingInvite?: { actionId: string }
	options: {
		connectAllowed: boolean
		followAllowed: boolean
		defaultRelation: 'follow' | 'connect'
	}
	cmds: Record<string, unknown>
}
const cmds = {
	onFollow: jest.fn(),
	onConnect: jest.fn(),
	onAcceptRequest: jest.fn(),
	onAcceptInvite: jest.fn(),
	busy: undefined
}
let rel: Rel
const useRelationship = jest.fn((..._args: unknown[]) => rel)
jest.unstable_mockModule('../profile/use-relationship.js', () => ({ useRelationship }))

const enterContext = jest.fn(async () => {})
const hatEntry = await import('../context/hat-entry.js')
jest.unstable_mockModule('../context/hat-entry.js', () => ({
	...hatEntry,
	useEnterContext: () => enterContext
}))

const navigate = jest.fn()
const router = await import('react-router-dom')
jest.unstable_mockModule('react-router-dom', () => ({ ...router, useNavigate: () => navigate }))

const { ProfilePrimaryAction } = await import('../profile/ProfilePrimaryAction.js')
const { activeContextAtom } = await import('../context/atoms.js')

const PERSON = { idTag: 'bob.tld', name: 'Bob', type: 'person', settings: {} }
const COMMUNITY = { idTag: 'club.tld', name: 'Club', type: 'community', settings: {} }

function setup(
	profile: Record<string, unknown> | undefined,
	{ context }: { context?: Record<string, unknown> } = {}
) {
	const store = createStore()
	if (context) store.set(activeContextAtom, context as never)
	const onDone = jest.fn()
	const idTag = (profile?.idTag as string | undefined) ?? 'bob.tld'
	const { container } = render(
		<Provider store={store}>
			<ProfilePrimaryAction idTag={idTag} profile={profile as never} onDone={onDone} />
		</Provider>
	)
	return { container, onDone }
}

const button = (name: string) => screen.getByRole('button', { name })
/** Click, then wait out Button's 200ms press animation */
async function press(name: string) {
	await act(async () => {
		fireEvent.click(button(name))
		await new Promise((resolve) => setTimeout(resolve, 250))
	})
}

beforeEach(() => {
	auth = { idTag: 'me.tld' }
	rel = {
		localProfile: {},
		options: { connectAllowed: true, followAllowed: true, defaultRelation: 'connect' },
		cmds
	}
	navigate.mockClear()
	enterContext.mockClear()
	useRelationship.mockClear()
})

it('renders nothing for a guest or my own card', () => {
	auth = undefined
	expect(setup(PERSON).container.innerHTML).toBe('')
	auth = { idTag: 'Bob.TLD' }
	expect(setup(PERSON).container.innerHTML).toBe('')
})

it('renders nothing on the card of the community I act as', () => {
	expect(
		setup(COMMUNITY, { context: { idTag: 'CLUB.tld', type: 'community', roles: [] } }).container
			.innerHTML
	).toBe('')
	expect(useRelationship).toHaveBeenCalledWith(
		undefined,
		COMMUNITY,
		expect.objectContaining({ enabled: false })
	)
})

it('shows a disabled button while loading', () => {
	rel.localProfile = undefined
	setup(PERSON)
	expect((button('Follow') as HTMLButtonElement).disabled).toBe(true)
})

it('shows nothing when blocked', () => {
	rel.localProfile = { status: 'blocked' }
	expect(setup(PERSON).container.innerHTML).toBe('')
})

it('offers to accept a community invitation', async () => {
	rel.pendingInvite = { actionId: 'a1' }
	setup(COMMUNITY)
	await press('Accept invitation')
	expect(cmds.onAcceptInvite).toHaveBeenCalled()
})

it('names the community I accept an invitation as', () => {
	rel.pendingInvite = { actionId: 'a1' }
	setup(COMMUNITY, { context: { idTag: 'guild.tld', type: 'community', name: 'Guild' } })
	expect(button('Accept invitation as {{name}}')).toBeTruthy()
})

it('offers to accept an incoming request', async () => {
	rel.incomingRequest = { actionId: 'a2' }
	setup(PERSON)
	await press('Accept')
	expect(cmds.onAcceptRequest).toHaveBeenCalled()
})

it('messages a connected person, closing the card first', async () => {
	rel.localProfile = { connected: true }
	const { onDone } = setup(PERSON)
	await press('Message')
	expect(onDone).toHaveBeenCalled()
	expect(navigate).toHaveBeenCalledWith(expect.stringContaining('bob.tld'))
})

it('enters a connected community, closing the card first', async () => {
	rel.localProfile = { connected: true }
	const { onDone } = setup(COMMUNITY)
	await press('Enter')
	expect(onDone).toHaveBeenCalled()
	expect(enterContext).toHaveBeenCalledWith('club.tld', { hat: '', feed: true })
})

it('shows a sent request', () => {
	rel.localProfile = { connected: 'pending' }
	setup(PERSON)
	expect(screen.getByText('Request sent')).toBeTruthy()
})

it('offers Connect to someone I follow, when requests are allowed', async () => {
	rel.localProfile = { following: true }
	setup(PERSON)
	await press('Connect')
	expect(cmds.onConnect).toHaveBeenCalled()
})

it('shows Following when requests are not allowed', () => {
	rel.localProfile = { following: true }
	rel.options.connectAllowed = false
	setup(PERSON)
	expect(screen.getByText('Following')).toBeTruthy()
	expect(screen.queryByRole('button')).toBeNull()
})

it('picks Follow or Connect for no relation by defaultRelation', () => {
	setup(PERSON)
	expect(button('Connect')).toBeTruthy()
	expect(screen.queryByRole('button', { name: 'Follow' })).toBeNull()
})

it('offers Follow when that is the default', async () => {
	rel.options.defaultRelation = 'follow'
	setup(PERSON)
	await press('Follow')
	expect(cmds.onFollow).toHaveBeenCalled()
})

it('offers Follow back to a follower', () => {
	rel.localProfile = { follower: true }
	rel.options.defaultRelation = 'follow'
	setup(PERSON)
	expect(button('Follow back')).toBeTruthy()
})

it('offers nothing for no relation when the settings are unknown', () => {
	const { container } = setup({ ...PERSON, settings: undefined })
	expect(container.innerHTML).toBe('')
})

// vim: ts=4
