// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The flag that makes the shell ask before the user leaves: when `guardUnsaved` sets it, and that
 * nothing but its own reason clears it.
 */

import { getAppBus, resetAppBus } from '../message-bus/app-bus'
import { guardUnsaved } from '../unsaved-guard'
import { fakeSource } from './helpers'

// No `@jest/globals` here: this package does not depend on it, and ESM has no `jest` global
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

type Message = { type: string; payload: { title?: string; dirty?: boolean; unsaved?: boolean } }

let sent: Message[]
/** The flags sent to the shell or the host */
const flags = () =>
	sent.map((m) => (m.type === 'embed:unsaved.notify' ? m.payload.unsaved : m.payload.dirty))

function openBus(embedMode?: string) {
	resetAppBus()
	const bus = getAppBus()
	const internals = bus as unknown as {
		isEmbed: boolean
		state: { mode?: string }
		sendToShell: (m: Message) => void
	}
	internals.isEmbed = embedMode !== undefined
	internals.state.mode = embedMode
	internals.sendToShell = (m) => void sent.push(m)
	return bus
}

const AT_RISK = { connected: false, pending: true }

const realParent = Object.getOwnPropertyDescriptor(window, 'parent') as PropertyDescriptor
let online = true
Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => online })

beforeEach(() => {
	jest.useFakeTimers()
	sent = []
	online = true
	Object.defineProperty(window, 'parent', { configurable: true, value: {} })
})
afterEach(() => {
	resetAppBus()
	Object.defineProperty(window, 'parent', realParent)
	jest.useRealTimers()
})

it('flags edits at risk at once while disconnected, until they are safe', () => {
	const s = fakeSource()
	const stop = guardUnsaved(openBus(), s)
	s.set({ pending: true })
	expect(flags()).toEqual([])
	s.set({ connected: false })
	expect(sent).toEqual([
		expect.objectContaining({ type: 'app:title.push', payload: { dirty: true } })
	])
	s.set({ safeOnDevice: true })
	expect(flags()).toEqual([true, false])
	s.set({ safeOnDevice: false })
	stop()
	expect(flags()).toEqual([true, false, true, false])
	s.set({ pending: false })
	s.set({ pending: true })
	expect(s.count()).toBe(0)
	expect(flags()).toHaveLength(4)
})

it('flags a save that takes 2 s, or at once when the browser is offline', () => {
	const s = fakeSource()
	guardUnsaved(openBus(), s)
	s.set({ pending: true })
	jest.advanceTimersByTime(1999)
	expect(flags()).toEqual([])
	jest.advanceTimersByTime(1)
	expect(flags()).toEqual([true])
	s.set({ pending: false })
	expect(flags()).toEqual([true, false])

	s.set({ pending: true })
	expect(flags()).toHaveLength(2)
	online = false
	window.dispatchEvent(new Event('offline'))
	expect(flags()).toEqual([true, false, true])
	online = true
	window.dispatchEvent(new Event('online'))
	expect(flags()).toEqual([true, false, true, false])
})

it('does not flag steady typing whose saves are quick', () => {
	const s = fakeSource()
	guardUnsaved(openBus(), s)
	for (let i = 0; i < 5; i++) {
		s.set({ pending: true, pendingSince: Date.now() })
		jest.advanceTimersByTime(1500)
	}
	expect(flags()).toEqual([])
	jest.advanceTimersByTime(500)
	expect(flags()).toEqual([true])
})

it('does not flag a lost write, which waiting cannot save', () => {
	guardUnsaved(openBus(), fakeSource({ lost: true }))
	jest.advanceTimersByTime(5000)
	expect(flags()).toEqual([])
})

it('a rename keeps the flag', () => {
	const bus = openBus()
	bus.setTitle('Before')
	guardUnsaved(bus, fakeSource(AT_RISK))
	bus.setTitle('After')
	expect(sent.map((m) => m.payload)).toEqual([
		{ title: 'Before', dirty: false },
		{ dirty: true },
		{ title: 'After', dirty: true }
	])
})

it('stays while one of several reasons is left', () => {
	const bus = openBus()
	const [a, b] = [fakeSource(AT_RISK), fakeSource(AT_RISK)]
	guardUnsaved(bus, a)
	guardUnsaved(bus, b)
	expect(flags()).toEqual([true])
	a.set({ pending: false })
	expect(flags()).toEqual([true])
	// An app's own flag is a reason like any other
	bus.setTitle(undefined, { dirty: false })
	expect(flags().at(-1)).toBe(true)
	b.set({ pending: false })
	expect(flags().at(-1)).toBe(false)
})

it('goes to the host app in an embed', () => {
	const s = fakeSource(AT_RISK)
	guardUnsaved(openBus('view'), s)
	s.set({ pending: false })
	expect(sent.map((m) => m.type)).toEqual(['embed:unsaved.notify', 'embed:unsaved.notify'])
	expect(flags()).toEqual([true, false])
})

it.each(['render', 'migrate'])('is not sent when headless (%s)', (mode) => {
	guardUnsaved(openBus(mode), fakeSource(AT_RISK))
	expect(sent).toEqual([])
})

// vim: ts=4
