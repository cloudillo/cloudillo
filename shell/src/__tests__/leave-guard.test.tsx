// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `LeaveGuard`: leaving a document at risk asks first, by link and by Back, not on sign-out. */

import { jest } from '@jest/globals'
import { act, render } from '@testing-library/react'
import { atom, createStore, Provider, useAtom } from 'jotai'
import * as React from 'react'
import { createMemoryRouter, Navigate, RouterProvider } from 'react-router-dom'

import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

// jsdom has no `Request`, which the data router creates for every navigation
globalThis.Request ??= class {
	method: string
	signal: AbortSignal | undefined
	constructor(
		public url: string,
		init?: RequestInit
	) {
		this.method = init?.method ?? 'GET'
		this.signal = init?.signal ?? undefined
	}
} as unknown as typeof Request

/** Answers of the open dialogs, oldest first */
let answers: ((leave: boolean | undefined) => void)[] = []
const ask = jest.fn(() => new Promise<boolean | undefined>((resolve) => void answers.push(resolve)))

const authAtom = atom<{ idTag?: string } | null | undefined>(undefined)

await mockRealCore()
await mockCloudilloReact({ useDialog: () => ({ ask }), useAuth: () => useAtom(authAtom) })
mockI18n()

const { LeaveGuard } = await import('../sync/LeaveGuard.js')
const { documentTitleAtom } = await import('../title.js')

const DOC = '/~/app/quillo/bob.org:abc'
const FILES = '/~/app/files'
const FEED = '/~/app/feed'
const LOGIN = '/login'

/** Redirects in the commit where auth goes, as `RequireAuth` does; `null` is "signed out" */
function Redirect() {
	const [auth] = useAtom(authAtom)
	return auth === null ? <Navigate to={LOGIN} replace /> : null
}

function open(dirty: boolean, auth?: { idTag?: string }) {
	const store = createStore()
	store.set(documentTitleAtom, { resId: 'bob.org:abc', dirty })
	store.set(authAtom, auth)
	const element = (
		<>
			<LeaveGuard />
			<Redirect />
		</>
	)
	const router = createMemoryRouter([{ path: '*', element }], { initialEntries: [FILES, DOC] })
	render(
		<Provider store={store}>
			<RouterProvider router={router} />
		</Provider>
	)
	const go = (to: string | number) =>
		act(async () => {
			// A blocked history step never settles, so it is not awaited
			void (typeof to === 'number' ? router.navigate(to) : router.navigate(to))
		})
	const answer = (leave: boolean | undefined) =>
		act(async () => answers[answers.length - 1](leave))
	const signOut = () => act(async () => store.set(authAtom, null))
	return { go, answer, signOut, path: () => router.state.location.pathname }
}

beforeEach(() => {
	answers = []
	ask.mockClear()
})

it('does not ask when nothing is at risk', async () => {
	const { go, path } = open(false)
	await go(FEED)
	expect(ask).not.toHaveBeenCalled()
	expect(path()).toBe(FEED)
})

it('does not ask when only the query changes', async () => {
	const { go } = open(true)
	await go(`${DOC}?page=2`)
	expect(ask).not.toHaveBeenCalled()
})

it('stays on Stay and on a closed dialog, and asks again the next time', async () => {
	const { go, answer, path } = open(true)
	await go(FEED)
	expect(path()).toBe(DOC)
	await answer(false)
	expect(path()).toBe(DOC)
	await go(FEED)
	await answer(undefined)
	expect(path()).toBe(DOC)
	expect(ask).toHaveBeenCalledTimes(2)
})

it('guards a step back in history', async () => {
	const { go, answer, path } = open(true)
	await go(-1)
	expect(path()).toBe(DOC)
	await answer(true)
	expect(path()).toBe(FILES)
})

it('lets a redirect through in the commit that ends a signed-in session', async () => {
	const { signOut, path } = open(true, { idTag: 'bob.org' })
	await signOut()
	expect(ask).not.toHaveBeenCalled()
	expect(path()).toBe(LOGIN)
})

it('asks a signed-in user, but not after the session ended', async () => {
	const { go, answer, signOut, path } = open(true, { idTag: 'bob.org' })
	await go(FEED)
	expect(ask).toHaveBeenCalledTimes(1)
	await answer(false)
	await signOut()
	await go(FEED)
	expect(ask).toHaveBeenCalledTimes(1)
	expect(path()).toBe(FEED)
})

it('still asks a guest, who never signed in', async () => {
	const { signOut, path } = open(true)
	await signOut()
	expect(ask).toHaveBeenCalledTimes(1)
	expect(path()).toBe(DOC)
})

// vim: ts=4
