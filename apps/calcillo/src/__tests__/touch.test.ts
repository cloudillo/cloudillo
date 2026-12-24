// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	DOUBLE_TAP_MS,
	DOUBLE_TAP_SLOP,
	ECHO_MS,
	LONG_PRESS_MS,
	TAP_SLOP,
	TouchGestures
} from '../grid/touch'

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

beforeEach(() => {
	jest.useFakeTimers()
	jest.advanceTimersByTime(10_000)
})
afterEach(() => {
	jest.useRealTimers()
})

const event = (type: string, clientX: number, clientY: number, pointerId = 1) =>
	({ type, clientX, clientY, pointerId }) as PointerEvent

function setup() {
	const log: unknown[][] = []
	const g = new TouchGestures({
		tap: (...a) => log.push(['tap', ...a]),
		longPress: (...a) => log.push(['long', ...a])
	})
	/** The host starts at viewport (100, 50) */
	const down = (x: number, y: number) => g.start(event('pointerdown', x + 100, y + 50), x, y)
	const up = (x: number, y: number) => g.end(event('pointerup', x + 100, y + 50))
	const tap = (x: number, y: number) => {
		down(x, y)
		up(x, y)
	}
	return { g, log, down, up, tap }
}

describe('TouchGestures', () => {
	it('tap', () => {
		const { log, tap } = setup()
		tap(20, 30)
		jest.advanceTimersByTime(LONG_PRESS_MS * 2)
		expect(log).toEqual([['tap', 20, 30, false]])
	})

	it('double tap, and a third one starts over', () => {
		const { log, tap } = setup()
		tap(20, 30)
		jest.advanceTimersByTime(DOUBLE_TAP_MS)
		tap(20 + DOUBLE_TAP_SLOP, 30)
		tap(20, 30)
		expect(log.map((l) => l[3])).toEqual([false, true, false])
	})

	it('two taps too late or too far apart', () => {
		const { log, tap } = setup()
		tap(20, 30)
		jest.advanceTimersByTime(DOUBLE_TAP_MS + 1)
		tap(20, 30)
		tap(20 + DOUBLE_TAP_SLOP + 1, 30)
		expect(log.map((l) => l[3])).toEqual([false, false, false])
	})

	it('long press at viewport px, and lifting the finger is no tap', () => {
		const { log, down, up } = setup()
		down(20, 30)
		jest.advanceTimersByTime(LONG_PRESS_MS - 1)
		expect(log).toEqual([])
		jest.advanceTimersByTime(1)
		up(20, 30)
		expect(log).toEqual([['long', 120, 80]])
	})

	it('a move past the slop drops the gesture, a shaking finger does not', () => {
		const { g, log, down, up } = setup()
		down(20, 30)
		g.move(event('pointermove', 120 + TAP_SLOP, 80))
		g.move(event('pointermove', 500, 500, 2)) // another finger
		up(20, 30)
		expect(log).toHaveLength(1)
		down(20, 30)
		g.move(event('pointermove', 120 + TAP_SLOP + 1, 80))
		jest.advanceTimersByTime(LONG_PRESS_MS)
		up(20, 30)
		expect(log).toHaveLength(1)
	})

	it('pointercancel is no tap', () => {
		const { g, log, down } = setup()
		down(20, 30)
		g.end(event('pointercancel', 120, 80))
		jest.advanceTimersByTime(LONG_PRESS_MS)
		expect(log).toEqual([])
	})

	it('echo: while a finger is down and shortly after', () => {
		const { g, down, up } = setup()
		expect(g.echo()).toBe(false)
		down(20, 30)
		expect(g.echo()).toBe(true)
		up(20, 30)
		jest.advanceTimersByTime(ECHO_MS - 1)
		expect(g.echo()).toBe(true)
		jest.advanceTimersByTime(1)
		expect(g.echo()).toBe(false)
	})
})

// vim: ts=4
