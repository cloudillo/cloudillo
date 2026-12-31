// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * `useSyncIndicator` (what the bar says, and when) and `AppDocBar`'s use of it. Also what an
 * embed's host does with its unsaved edits; for those of a document itself see
 * `unsaved-guard.test.ts` in core.
 */

import type { DocInfo, SyncSource, SyncState } from '@cloudillo/core'
import { jest } from '@jest/globals'
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react'
import type { WebsocketProvider } from 'y-websocket'

/** Each change of the bus's flag: whether anything reports unsaved edits */
let flags: boolean[] = []
const unsavedKeys = new Set<object>()
function setUnsaved(key: object, unsaved: boolean) {
	const before = unsavedKeys.size > 0
	if (unsaved) unsavedKeys.add(key)
	else unsavedKeys.delete(key)
	if (unsavedKeys.size > 0 !== before) flags.push(!before)
}

/** What the relay of the last embed hands to its host */
let fromEmbed: (type: string, payload: unknown) => void = () => {}
const setupEmbedRelay = (
	_iframe: unknown,
	opts: { onChildNotification: (type: string, payload: unknown) => void }
) => {
	fromEmbed = (type, payload) => act(() => opts.onChildNotification(type, payload))
	return { cleanup: () => {}, sendToChild: () => {} }
}

/** `doc:info` subscribers, so a test can push as the shell would. */
const docInfoHandlers = new Set<(info: DocInfo) => void>()

/** Same stand-in as `docbar-rename.test.tsx` — see the reasoning there. */
jest.unstable_mockModule('@cloudillo/core', async () => {
	const bus = {
		resId: '@node.example:doc1',
		access: 'write',
		onIdentityChange: () => () => {},
		onDocInfo: (cb: (info: DocInfo) => void) => {
			docInfoHandlers.add(cb)
			return () => docInfoHandlers.delete(cb)
		},
		setUnsaved
	}
	return {
		...(await (await import('./helpers.js')).coreSubmodules()),
		docBaseName: () => undefined,
		getAppBus: () => bus,
		parseAppHash: () => ({ isEmbed: false }),
		setupEmbedRelay,
		appSandbox: () => 'allow-scripts',
		createApiClient: () => ({ profiles: { getBatch: async () => [] } })
	}
})

jest.unstable_mockModule('../components/Toast/index.js', () => ({
	useToast: () => ({ error: () => 'toast-1', success: () => 'toast-2' })
}))

const { AppDocBar, useSyncIndicator } = await import('../docbar.js')
const { DocumentEmbedIframe } = await import('../components/DocumentEmbed/DocumentEmbedIframe.js')

const SAVED: SyncState = { connected: true, pending: false, safeOnDevice: true }

function fakeSource(init: Partial<SyncState> = {}) {
	const listeners = new Set<() => void>()
	let state: SyncState = { ...SAVED, ...init }
	return {
		getSyncState: () => state,
		onSyncChange: (cb: () => void) => {
			listeners.add(cb)
			return () => {
				listeners.delete(cb)
			}
		},
		set: (change: Partial<SyncState>) => {
			act(() => {
				state = { ...state, ...change }
				for (const cb of [...listeners]) cb()
			})
		},
		count: () => listeners.size
	} satisfies SyncSource & Record<string, unknown>
}

let online = true
Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })

function setOnline(value: boolean) {
	act(() => {
		online = value
		window.dispatchEvent(new Event(value ? 'online' : 'offline'))
	})
}

const advance = (ms: number) => {
	act(() => {
		jest.advanceTimersByTime(ms)
	})
}

beforeEach(() => {
	jest.useFakeTimers()
	online = true
	flags = []
	unsavedKeys.clear()
	docInfoHandlers.clear()
	// jsdom has no matchMedia; `DocBar` asks via `useIsMobile`
	window.matchMedia = ((query: string) => ({
		matches: false,
		media: query,
		addEventListener() {},
		removeEventListener() {}
	})) as unknown as typeof window.matchMedia
})

afterEach(() => {
	jest.useRealTimers()
	;(window as { matchMedia?: unknown }).matchMedia = undefined
})

describe('useSyncIndicator', () => {
	const mount = (source?: SyncSource) => renderHook(() => useSyncIndicator(source))

	it('says "Saving…" only after 5 s', () => {
		const s = fakeSource()
		const { result } = mount(s)
		expect(result.current).toMatchObject({ state: 'synced', text: undefined })
		s.set({ pending: true })
		advance(4999)
		expect(result.current).toMatchObject({ state: 'saving', text: undefined })
		advance(1)
		expect(result.current).toMatchObject({ state: 'saving', text: 'Saving…' })
		s.set({ pending: false })
		expect(result.current).toMatchObject({ state: 'synced', text: undefined })
	})

	it('says "Saving…" by the age of the oldest edit, not of the typing', () => {
		const s = fakeSource()
		const { result } = mount(s)
		for (let i = 0; i < 5; i++) {
			s.set({ pending: true, pendingSince: Date.now() })
			advance(2000)
			expect(result.current).toMatchObject({ state: 'saving', text: undefined })
		}
		advance(2999)
		expect(result.current?.text).toBeUndefined()
		advance(1)
		expect(result.current?.text).toBe('Saving…')
		// The next oldest edit is a recent one, then one that waits too long as well
		s.set({ pendingSince: Date.now() - 1000 })
		expect(result.current?.text).toBeUndefined()
		advance(4000)
		expect(result.current?.text).toBe('Saving…')
		s.set({ pendingSince: Date.now() - 5000 })
		expect(result.current?.text).toBe('Saving…')
	})

	it('says "Reconnecting…" only after 3 s down', () => {
		const s = fakeSource()
		const { result } = mount(s)
		s.set({ connected: false })
		advance(2999)
		expect(result.current).toMatchObject({ state: 'synced', text: undefined })
		advance(1)
		expect(result.current).toMatchObject({ state: 'reconnecting', text: 'Reconnecting…' })
	})

	it('says "Offline" at once, then "Reconnecting…" without a gap', () => {
		const s = fakeSource()
		const { result } = mount(s)
		setOnline(false)
		expect(result.current).toMatchObject({ state: 'offline', text: 'Offline' })
		s.set({ connected: false })
		setOnline(true)
		expect(result.current?.state).toBe('reconnecting')
		s.set({ connected: true })
		expect(result.current?.state).toBe('synced')
	})

	it('tells safe edits from those at risk', () => {
		const s = fakeSource({ connected: false, pending: true })
		const { result } = mount(s)
		advance(3000)
		expect(result.current).toMatchObject({
			text: 'Reconnecting… · unsynced changes',
			atRisk: false
		})
		s.set({ safeOnDevice: false })
		expect(result.current).toMatchObject({
			text: "Reconnecting… · keep this tab open, changes aren't saved yet",
			atRisk: true
		})
	})

	it('warns about a lost write until the document is reopened', () => {
		const s = fakeSource({ lost: true })
		const { result } = mount(s)
		const warning = { state: 'unsynced', text: 'Some changes may not be saved', atRisk: true }
		expect(result.current).toMatchObject(warning)
		s.set({ pending: true })
		expect(result.current?.state).toBe('saving')
		s.set({ pending: false })
		expect(result.current).toMatchObject(warning)
		s.set({ connected: false })
		advance(3000)
		expect(result.current).toMatchObject({
			text: 'Reconnecting… · some changes may not be saved',
			atRisk: true
		})
	})

	it('says at once why the link is closed for good, and never "Reconnecting…"', () => {
		const s = fakeSource()
		const { result } = mount(s)
		s.set({ connected: false, closeCode: 4403 })
		const closed = { state: 'unsynced', text: 'You no longer have access', atRisk: true }
		expect(result.current).toMatchObject(closed)
		advance(10_000)
		expect(result.current).toMatchObject(closed)
		// It is final, so it matters more than being offline
		setOnline(false)
		expect(result.current).toMatchObject(closed)
		s.set({ lost: true })
		expect(result.current?.text).toBe(
			'You no longer have access · some changes may not be saved'
		)
	})
})

describe('AppDocBar', () => {
	it('shows the icon with a source, and nothing without one', () => {
		const { rerender } = render(<AppDocBar />)
		expect(screen.queryByRole('status')).toBeNull()
		rerender(<AppDocBar connection={fakeSource()} />)
		expect(screen.getByRole('button', { name: 'All changes saved' })).toBeTruthy()
		expect(screen.getAllByRole('status')).toHaveLength(1)
	})

	it('shows the document of a Yjs provider, which wins over `connection`', () => {
		const s = fakeSource({ safeOnDevice: false })
		const provider = { syncSource: s } as unknown as WebsocketProvider
		const other = fakeSource({ lost: true })
		render(<AppDocBar provider={provider} connection={other} />)
		expect(screen.getByRole('button', { name: 'All changes saved' })).toBeTruthy()
		expect(other.count()).toBe(0)
	})

	it('announces the end of a trouble, for 2 s', () => {
		const s = fakeSource()
		render(<AppDocBar connection={s} />)
		const status = screen.getByRole('status')
		setOnline(false)
		expect(status.textContent).toBe('Offline')
		setOnline(true)
		expect(status.textContent).toBe('All changes saved')
		advance(1999)
		expect(status.textContent).toBe('All changes saved')
		advance(1)
		expect(status.textContent).toBe('')
	})

	it('announces nothing after an ordinary save', () => {
		const s = fakeSource()
		render(<AppDocBar connection={s} />)
		s.set({ pending: true })
		advance(5000)
		expect(screen.getByRole('status').textContent).toBe('Saving…')
		s.set({ pending: false })
		expect(screen.getByRole('status').textContent).toBe('')
	})

	it('never says all is saved after a lost write', async () => {
		render(<AppDocBar connection={fakeSource({ lost: true, safeOnDevice: false })} />)
		expect(screen.queryByRole('button', { name: 'All changes saved' })).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: 'Some changes may not be saved' }))
		await act(async () => {
			await jest.advanceTimersByTimeAsync(200)
		})
		expect(screen.getByText(/Some changes could not be saved\./)).toBeTruthy()
		expect(screen.queryByText('All changes are saved on the server.')).toBeNull()
		expect(screen.queryByText(/Last synced:/)).toBeNull()
	})

	it('opens the details', async () => {
		online = false
		const s = fakeSource({ connected: false, pending: true, lastSyncedAt: Date.now() })
		render(<AppDocBar connection={s} />)
		fireEvent.click(screen.getByRole('button', { name: 'Offline · unsynced changes' }))
		// `Button` calls back after its press animation
		await act(async () => {
			await jest.advanceTimersByTimeAsync(200)
		})
		expect(screen.getByText('Unsynced changes are saved on this device.')).toBeTruthy()
		expect(screen.getByText(/Last synced:/)).toBeTruthy()
		expect(screen.queryByText(/Size:/)).toBeNull()
		act(() => {
			for (const cb of docInfoHandlers) {
				cb({
					resId: '@node.example:doc1',
					fileId: 'doc1',
					fileName: 'Notes',
					state: 'ready',
					isCrossOwner: false,
					canRename: false,
					canPost: false,
					size: 512
				})
			}
		})
		expect(screen.getByText('Size: ~512 B')).toBeTruthy()
	})
})

describe('an embed with unsaved edits', () => {
	it('flags a host for its embed, until that saves, changes, reloads or goes away', () => {
		const view = (src?: string) => <>{src && <DocumentEmbedIframe src={src} active />}</>
		const { container, rerender } = render(view('about:blank#1'))
		const report = (unsaved: boolean) => fromEmbed('embed:unsaved.notify', { unsaved })

		report(true)
		expect(flags).toEqual([true])
		report(false)
		expect(flags).toEqual([true, false])

		report(true)
		rerender(view('about:blank#2'))
		expect(flags).toEqual([true, false, true, false])

		report(true)
		fireEvent.load(container.querySelector('iframe') as HTMLIFrameElement)
		expect(flags.slice(4)).toEqual([true, false])

		report(true)
		rerender(view())
		expect(flags.slice(6)).toEqual([true, false])
	})

	it('counts what an embed reports only once the user has activated it', () => {
		const view = (src: string, active: boolean) => (
			<DocumentEmbedIframe src={src} active={active} />
		)
		const { container, rerender } = render(view('about:blank#1', false))
		const report = (unsaved: boolean) => fromEmbed('embed:unsaved.notify', { unsaved })
		report(true)
		expect(flags).toEqual([])

		// The embed sends only changes, so it does not report this again
		rerender(view('about:blank#1', true))
		expect(flags).toEqual([true])
		report(false)
		expect(flags).toEqual([true, false])

		// It may still be saving after the user has left it
		flags = []
		rerender(view('about:blank#1', false))
		report(true)
		expect(flags).toEqual([true])
		report(false)

		// What the last document reported does not count for the next one, nor after a reload
		flags = []
		rerender(view('about:blank#2', false))
		report(true)
		rerender(view('about:blank#3', false))
		rerender(view('about:blank#3', true))
		expect(flags).toEqual([])

		rerender(view('about:blank#4', false))
		report(true)
		fireEvent.load(container.querySelector('iframe') as HTMLIFrameElement)
		rerender(view('about:blank#4', true))
		expect(flags).toEqual([])
	})
})

// vim: ts=4
