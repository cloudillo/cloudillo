// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Opening a document whose host is slow or unreachable: `useHostVersion` with `HostWaitNotice` in
 * a small stand-in for `ExternalApp` (the real one: `external-app-host.test.tsx`). The app must
 * never mount writable while the host is unknown.
 */

import { jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'

const { applySchemaChoices } = await import('../doc-schema/choice.js')
const { HostWaitNotice } = await import('../doc-schema/HostWaitNotice.js')
const { homeDocSchema, useHostVersion } = await import('../doc-schema/index.js')

const ours = homeDocSchema('quillo', 'cloudillo/quillo') ?? Number.NaN

/** What the host does with a request; swap to change it. */
let answer: () => Promise<unknown>
/** The same for our own node, which reports our schemas unless a test changes it */
let homeAnswer: () => Promise<unknown>
let homeIdTag: string
const dead = async () => {
	throw new TypeError('Failed to fetch')
}
const schema = (offset: number) => async () => ({
	ok: true,
	status: 200,
	text: async () =>
		JSON.stringify({
			data: {
				'cloudillo/quillo': { docSchema: ours + offset },
				'cloudillo/pagillo': {
					docSchema: (homeDocSchema('pagillo', 'cloudillo/pagillo') ?? 0) + offset
				}
			}
		})
})

/** Access of every app mount, in order */
let mounts: string[]
let nr = 0
let host: string

function FakeApp({ access }: { access: string }) {
	React.useEffect(() => {
		mounts.push(access)
	}, [access])
	return <div>app:{access}</div>
}

interface HarnessProps {
	app?: string
	write?: boolean
	/** The user's settings are loaded */
	loaded?: boolean
}

function Harness({ app = 'quillo', write = true, loaded = true }: HarnessProps) {
	const v = useHostVersion(app, `${host}:f1`, homeIdTag, write, loaded)
	if (v.pending) return <div>pending</div>
	if (v.host && v.wait) {
		return (
			<HostWaitNotice
				host={v.host}
				state={v.wait}
				onRetry={v.retry}
				onOpenReadOnly={() => v.choose('read')}
				onBack={() => {}}
			/>
		)
	}
	if (v.diff && !v.choice) {
		return (
			<button type="button" onClick={() => v.choose('read')}>
				prompt:{v.diff}
			</button>
		)
	}
	return (
		<>
			{v.canEdit && (
				<button type="button" onClick={v.switchToEditing}>
					edit
				</button>
			)}
			<FakeApp
				key={v.choice ?? ''}
				access={
					v.choice === 'host' ? 'host' : v.choice === 'read' || !write ? 'read' : 'write'
				}
			/>
		</>
	)
}

const advance = (ms: number) => act(() => jest.advanceTimersByTimeAsync(ms))
/** A `Button` fires `onClick` only after its press delay */
async function press(label: string) {
	fireEvent.click(screen.getByText(label))
	await advance(300)
}
const WAITING = 'Waiting for {{host}}…'
const FAILED = "{{host}} couldn't be reached"

const realFetch = globalThis.fetch

beforeEach(() => {
	jest.useFakeTimers()
	localStorage.clear()
	applySchemaChoices([])
	host = `wait${++nr}.example`
	// Its answer is cached, so a new node per test
	homeIdTag = `home${nr}.example`
	homeAnswer = schema(0)
	mounts = []
	globalThis.fetch = ((url: string | URL) =>
		String(url).includes(homeIdTag) ? homeAnswer() : answer()) as unknown as typeof fetch
	jest.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
	globalThis.fetch = realFetch
	jest.restoreAllMocks()
	jest.useRealTimers()
})

describe('a slow host', () => {
	it('shows nothing before 3 s, then waits, and opens by itself on the answer', async () => {
		let reply: (res: unknown) => void = () => {}
		answer = () => new Promise((resolve) => (reply = resolve))
		render(<Harness />)
		await advance(2900)
		expect(screen.getByText('pending')).toBeTruthy()

		await advance(200)
		expect(screen.getByText(WAITING).getAttribute('role')).toBe('status')
		expect(mounts).toEqual([])

		reply(await schema(0)())
		await advance(0)
		expect(mounts).toEqual(['write'])
	})

	it('goes on to the version prompt when the answer differs', async () => {
		let reply: (res: unknown) => void = () => {}
		answer = () => new Promise((resolve) => (reply = resolve))
		render(<Harness />)
		await advance(3100)
		reply(await schema(1)())
		await advance(0)
		expect(screen.getByText('prompt:newer')).toBeTruthy()
		expect(mounts).toEqual([])
	})

	it('keeps the keyboard focus when slow turns into failed', async () => {
		let fail: (err: unknown) => void = () => {}
		answer = () => new Promise((_, reject) => (fail = reject))
		render(<Harness />)
		await advance(3100)
		const button = screen.getByText('Open read-only').closest('button')
		button?.focus()

		answer = dead
		fail(new TypeError('Failed to fetch'))
		await advance(0)
		expect(screen.getByText(FAILED).getAttribute('role')).toBe('alert')
		expect(document.activeElement).toBe(button)
		expect(button?.textContent).toBe('Open read-only')
	})
})

describe('an unreachable host', () => {
	it('opens after Retry once the host answers, keeping the focus meanwhile', async () => {
		answer = dead
		render(<Harness />)
		await advance(0)
		expect(screen.getByText(FAILED)).toBeTruthy()

		let reply: (res: unknown) => void = () => {}
		answer = () => new Promise((resolve) => (reply = resolve))
		await press('Retry')
		expect(screen.getByText(WAITING)).toBeTruthy()
		expect(document.activeElement?.textContent).toBe('Open read-only')
		expect(mounts).toEqual([])

		reply(await schema(0)())
		await advance(0)
		expect(mounts).toEqual(['write'])
	})

	it('retries when the browser comes back online', async () => {
		answer = dead
		render(<Harness />)
		await advance(0)
		answer = schema(0)
		act(() => void window.dispatchEvent(new Event('online')))
		await advance(0)
		expect(mounts).toEqual(['write'])
	})

	it('opens without a screen when only reading was asked for, and offers nothing', async () => {
		answer = dead
		render(<Harness write={false} />)
		await advance(0)
		expect(mounts).toEqual(['read'])
		answer = schema(0)
		await advance(60_000)
		expect(screen.queryByText('edit')).toBeNull()
	})

	it('opens read-only without a screen when that is saved for the host', async () => {
		applySchemaChoices([{ key: `ui.doc_version.${host}`, value: 'read' }])
		answer = dead
		render(<Harness />)
		await advance(0)
		expect(mounts).toEqual(['read'])
		// Still the saved choice for a host that differs: nothing to offer
		answer = schema(1)
		await advance(60_000)
		expect(screen.queryByText('edit')).toBeNull()
	})

	it('still waits when the host version is saved', async () => {
		applySchemaChoices([{ key: `ui.doc_version.${host}`, value: 'host' }])
		answer = dead
		render(<Harness />)
		await advance(0)
		expect(screen.getByText(FAILED)).toBeTruthy()
		expect(mounts).toEqual([])
	})
})

const remember = async (offset: number) => {
	const { data } = JSON.parse(await (await schema(offset)()).text())
	localStorage.setItem(`cloudillo:hostSchemas:${host}`, JSON.stringify(data))
}

it('waits for our own slow node when a silent host is remembered to match', async () => {
	await remember(0)
	answer = () => new Promise(() => {})
	let reply: (res: unknown) => void = () => {}
	homeAnswer = () => new Promise((resolve) => (reply = resolve))
	render(<Harness />)
	await advance(5000)
	expect(screen.getByText('pending')).toBeTruthy()

	reply(await schema(0)())
	await advance(0)
	expect(mounts).toEqual(['write'])
})

describe('a host remembered to differ', () => {
	it('is asked about after 3 s without a waiting screen, and opens when it matches', async () => {
		await remember(-1)
		let reply: (res: unknown) => void = () => {}
		answer = () => new Promise((resolve) => (reply = resolve))
		render(<Harness />)
		await advance(3100)
		expect(screen.getByText('prompt:older')).toBeTruthy()

		reply(await schema(0)())
		await advance(0)
		expect(mounts).toEqual(['write'])
	})

	it('shows the live difference once the host is back', async () => {
		await remember(-1)
		answer = dead
		render(<Harness />)
		await advance(0)
		expect(screen.getByText('prompt:older')).toBeTruthy()

		answer = schema(1)
		await advance(10_000)
		expect(screen.getByText('prompt:newer')).toBeTruthy()
		expect(mounts).toEqual([])
	})

	it.each([
		[0, true],
		[1, false]
	])('offers editing after read-only only without a difference (%i)', async (offset, offered) => {
		await remember(-1)
		answer = dead
		render(<Harness />)
		await advance(0)
		fireEvent.click(screen.getByText('prompt:older'))
		expect(mounts).toEqual(['read'])

		answer = schema(offset)
		await advance(60_000)
		expect(!!screen.queryByText('edit')).toBe(offered)
		expect(mounts).toEqual(['read'])
	})
})

it('decides nothing before the settings are loaded', async () => {
	answer = schema(1)
	const { rerender } = render(<Harness loaded={false} />)
	await advance(5000)
	expect(screen.getByText('pending')).toBeTruthy()

	applySchemaChoices([{ key: `ui.doc_version.${host}`, value: 'host' }])
	rerender(<Harness />)
	await advance(0)
	expect(mounts).toEqual(['host'])
})

describe('after opening read-only', () => {
	async function openReadOnly(app?: string) {
		answer = dead
		render(<Harness app={app} />)
		await advance(0)
		await press('Open read-only')
		expect(mounts).toEqual(['read'])
	}

	it('offers editing on a later answer, and remounts only when taken', async () => {
		await openReadOnly()
		await advance(20_000)
		expect(screen.queryByText('edit')).toBeNull()

		answer = schema(0)
		await advance(15_000)
		expect(mounts).toEqual(['read'])
		fireEvent.click(screen.getByText('edit'))
		expect(mounts).toEqual(['read', 'write'])
		expect(screen.queryByText('edit')).toBeNull()
	})

	it('leads to the version prompt when the host differs', async () => {
		await openReadOnly()
		answer = schema(-1)
		act(() => void window.dispatchEvent(new Event('online')))
		await advance(0)
		expect(mounts).toEqual(['read'])
		fireEvent.click(screen.getByText('edit'))
		expect(screen.getByText('prompt:older')).toBeTruthy()
	})

	it('offers nothing for an app that cannot run the version of a differing host', async () => {
		await openReadOnly('pagillo')
		answer = schema(1)
		await advance(60_000)
		expect(screen.queryByText('edit')).toBeNull()
		expect(mounts).toEqual(['read'])
	})
})

// vim: ts=4
