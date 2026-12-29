// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The timing bars: what pointer and arrow keys write to the entries of the step */

import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import { StepTimeline, type StepTimelineProps } from '../components/StepTimeline'
import {
	getOrCreateDocument,
	type StoredObject,
	type StoredStepEntry,
	toObjectId,
	toViewId
} from '../crdt'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

const V1 = toViewId('V1')
const A = toObjectId('A')

let cleanUp = () => {}
beforeEach(() => {
	// jsdom has no layout. The axis is 2000 ms long, so 1 px is 2 ms
	jest.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(1000)
})
afterEach(() => {
	cleanUp()
	jest.restoreAllMocks()
})

/** A fades in from 200 to 800 ms, B from 1000 to 1500 ms */
function setup(own: object = {}, timingOfB: object = {}) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, false)
	doc.v.set(V1, { name: 'One', width: 1920, height: 1080 })
	doc.vo.push([V1])
	for (const id of ['A', 'B']) {
		const box = { t: 'R', vi: V1, xy: [0, 0], wh: [10, 10] }
		doc.o.set(id, { ...box, ...own } as unknown as StoredObject)
		doc.r.push([[0, id]])
	}
	doc.sp.set('s', { v: V1, k: 0 })
	const entry = (key: string, value: StoredStepEntry) => doc.se.set(key, value)
	entry('s/A/x', { e: 'fade', m: 'in', at: 200 })
	entry('s/B/x', { e: 'fade', m: 'in', at: 1000, d: 500, ...timingOfB })
	entry('s/B/y', { e: 'highlight' })

	const selectObject = jest.fn()
	const host = document.body.appendChild(document.createElement('div'))
	const root = createRoot(host)
	const onPlayStep = jest.fn()
	const render = () =>
		root.render(<StepTimeline prezillo={prezillo} stepId="s" onPlayStep={onPlayStep} />)
	const prezillo = {
		yDoc,
		baseDoc: doc,
		edit(fn: () => void) {
			fn()
			render()
		},
		nudgeKey: () => Symbol(),
		selectedIds: new Set(),
		selectObject
	} as unknown as StepTimelineProps['prezillo']
	act(render)
	cleanUp = () => {
		act(() => root.unmount())
		host.remove()
	}

	const bars = () => [...host.querySelectorAll<HTMLElement>('.c-step-timeline__bar')]
	const barA = () => bars()[0]
	const pointer = (target: EventTarget, type: string, clientX: number) =>
		act(() => {
			const event = new MouseEvent(type, { clientX, bubbles: true })
			target.dispatchEvent(Object.assign(event, { pointerId: 1 }))
		})
	return {
		bars,
		host,
		selectObject,
		onPlayStep,
		timing() {
			const { at, d } = doc.se.get('s/A/x')!
			return { at, d }
		},
		/** Drags the bar of A, or its edge; `end` is the event that ends it */
		drag(dx: number, { edge = false, end = 'pointerup' } = {}) {
			const bar = barA()
			const target = edge ? bar.querySelector('.c-step-timeline__edge') : bar
			pointer(target ?? bar, 'pointerdown', 100)
			pointer(window, 'pointermove', 100 + dx)
			pointer(window, end, 100 + dx)
			act(() => bar.click())
		},
		key: (key: string, shiftKey = false) =>
			act(() => {
				barA().dispatchEvent(new KeyboardEvent('keydown', { key, shiftKey, bubbles: true }))
			})
	}
}

it('has a bar for each entry that plays over time', () => {
	expect(setup().bars()).toHaveLength(2)
})

it('moves the start, on the grid', () => {
	const { drag, timing, selectObject } = setup()
	drag(52)
	expect(timing()).toEqual({ at: 300, d: undefined })
	expect(selectObject).not.toHaveBeenCalled()
})

it('does not start before the step', () => {
	const { drag, timing } = setup()
	drag(-500)
	expect(timing()).toEqual({ at: undefined, d: undefined })
})

it('changes the duration by the edge, down to one grid step', () => {
	const { drag, timing } = setup()
	drag(-100, { edge: true })
	expect(timing()).toEqual({ at: 200, d: 400 })
	drag(-900, { edge: true })
	expect(timing()).toEqual({ at: 200, d: 50 })
})

it('snaps to the edges of other bars', () => {
	const { drag, timing } = setup()
	// To 1490 ms: the end of B is nearer than the reach of 6 px = 12 ms
	drag(645)
	expect(timing().at).toBe(1500)
})

it('only selects on a press that hardly moves', () => {
	const { drag, timing, selectObject } = setup()
	drag(3)
	expect(timing()).toEqual({ at: 200, d: undefined })
	expect(selectObject).toHaveBeenCalledWith(A, false)
})

it('writes nothing when the pointer is cancelled', () => {
	const { drag, timing, onPlayStep } = setup()
	drag(100, { end: 'pointercancel' })
	expect(timing()).toEqual({ at: 200, d: undefined })
	expect(onPlayStep).not.toHaveBeenCalled()
})

it('plays the step after a drag, a key and an arrange button', async () => {
	const { host, drag, key, onPlayStep } = setup()
	drag(52)
	expect(onPlayStep.mock.calls).toEqual([['s']])
	key('ArrowRight')
	expect(onPlayStep).toHaveBeenCalledTimes(2)
	const together = [...host.querySelectorAll('button')].find(
		(el) => el.textContent === 'Together'
	)
	// `Button` runs its handler after a short animation
	await act(async () => {
		together!.click()
		await new Promise((resolve) => setTimeout(resolve, 300))
	})
	expect(onPlayStep).toHaveBeenCalledTimes(3)
})

it.each([
	// 2 s: every half second
	[{}, 4, '25%'],
	// 75 s: every 10 s
	[{ at: 0, d: 60_000 }, 8, `${(10_000 / 75_000) * 100}%`],
	// Repeats make it longer than any fixed distance is for
	[{ at: 0, d: 3_600_000, n: 1000 }, 8, `${(565_200_000 / 4_500_000_000) * 100}%`]
])('has a readable scale with %j', (timing, count, second) => {
	const { host } = setup({}, timing)
	const labels = [...host.querySelectorAll<HTMLElement>('.c-step-timeline__scale > span')]
	expect(labels).toHaveLength(count)
	expect(labels.slice(0, 2).map(({ style }) => style.left)).toEqual(['0%', second])
})

it('moves by arrow keys, and changes the duration with Shift', () => {
	const { key, timing } = setup()
	key('ArrowRight', true)
	expect(timing()).toEqual({ at: 200, d: 650 })
	key('ArrowLeft', true)
	expect(timing()).toEqual({ at: 200, d: undefined })
	key('ArrowLeft')
	expect(timing()).toEqual({ at: 150, d: undefined })
})

it('leaves locked objects as they are', () => {
	const { bars, drag, key, timing } = setup({ k: true })
	expect(bars()[0].hasAttribute('aria-describedby')).toBe(false)
	drag(100)
	key('ArrowRight')
	key('ArrowRight', true)
	expect(timing()).toEqual({ at: 200, d: undefined })
})

// vim: ts=4
