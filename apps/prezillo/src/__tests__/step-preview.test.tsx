// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Playing steps over the canvas: when a preview goes on or ends by itself, by click and by key */

import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import { StepPreview, type StepPreviewProps } from '../components/StepPreview'
import {
	addEffect,
	createStep,
	getOrCreateDocument,
	getView,
	type StoredObject,
	toViewId,
	updateStep,
	type ViewNode
} from '../crdt'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

const V1 = toViewId('V1')
const LEAD_IN = 250
const HOLD = 500

/** Animations started and finished since the test began */
let played: Array<{ finished: boolean }>
let unmount = () => {}

beforeEach(() => {
	jest.useFakeTimers()
	played = []
	// jsdom has neither
	Element.prototype.animate = () => {
		const animation = {
			finished: false,
			finish() {
				this.finished = true
			},
			cancel() {}
		}
		played.push(animation)
		return animation as unknown as Animation
	}
	window.matchMedia = ((query: string) => ({
		matches: false,
		media: query,
		addEventListener() {},
		removeEventListener() {}
	})) as unknown as typeof window.matchMedia
})

afterEach(() => {
	unmount()
	unmount = () => {}
	jest.useRealTimers()
	// biome-ignore lint/suspicious/noExplicitAny: removes the stub
	delete (Element.prototype as any).animate
	;(window as { matchMedia?: unknown }).matchMedia = undefined
})

/** A, B and C fade in at a step each, 600 ms; C's starts by itself 300 ms after B's */
function setup(props: Partial<StepPreviewProps> = {}) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, false)
	doc.v.set(V1, { name: 'One', width: 1920, height: 1080 })
	doc.vo.push([V1])
	const steps = ['A', 'B', 'C'].map((id) => {
		doc.o.set(id, { t: 'R', vi: V1, xy: [0, 0], wh: [10, 10] } as unknown as StoredObject)
		doc.r.push([[0, id]])
		const stepId = createStep(yDoc, doc, V1)
		addEffect(yDoc, doc, stepId, id, { e: 'fade', m: 'in' })
		return stepId
	})
	updateStep(yDoc, doc, steps[2], { auto: true, w: 300 })

	const onEnd = jest.fn()
	const box = { x: 0, y: 0, width: 960, height: 540 }
	const host = document.body.appendChild(document.createElement('div'))
	const root = createRoot(host)
	act(() =>
		root.render(
			<StepPreview
				doc={doc}
				view={getView(doc, V1) as ViewNode}
				stepId={steps[0]}
				toEnd={false}
				canvas={box}
				rect={box}
				onEnd={onEnd}
				{...props}
			/>
		)
	)
	unmount = () => {
		act(() => root.unmount())
		host.remove()
	}
	return {
		onEnd,
		wait: (ms: number) =>
			act(() => {
				jest.advanceTimersByTime(ms)
			}),
		click: () => act(() => host.querySelector<HTMLElement>('.c-step-preview')!.click()),
		press: (key: string) =>
			act(() => {
				window.dispatchEvent(new KeyboardEvent('keydown', { key }))
			}),
		shown: () =>
			['A', 'B', 'C']
				.filter((id) => {
					const el = host.querySelector<SVGElement>(`[data-anim-move="${id}"]`)
					return (
						el?.style.visibility !== 'hidden' &&
						el?.getAttribute('visibility') !== 'hidden'
					)
				})
				.join('')
	}
}

it('plays a single step, then ends by itself', () => {
	const { wait, shown, onEnd } = setup()
	expect(shown()).toBe('')
	wait(LEAD_IN)
	expect(shown()).toBe('A')
	expect(played.length).toBeGreaterThan(0)
	wait(600 + HOLD - 1)
	expect(onEnd).not.toHaveBeenCalled()
	wait(1)
	expect(onEnd).toHaveBeenCalledTimes(1)
	expect(shown()).toBe('A')
})

it('ends a single step by click', () => {
	const { click, onEnd } = setup()
	click()
	expect(onEnd).toHaveBeenCalledTimes(1)
})

it('waits for a click between steps when it plays to the end', () => {
	const { wait, click, shown, onEnd } = setup({ toEnd: true })
	wait(LEAD_IN)
	wait(60_000)
	expect(shown()).toBe('A')
	click()
	expect(shown()).toBe('AB')
	expect(onEnd).not.toHaveBeenCalled()
})

it('starts an automatic step after its wait, and ends after the last one', () => {
	const { wait, click, shown, onEnd } = setup({ toEnd: true })
	wait(LEAD_IN + 600)
	click()
	wait(600 + 299)
	expect(shown()).toBe('AB')
	wait(1)
	expect(shown()).toBe('ABC')
	wait(600 + HOLD - 1)
	expect(onEnd).not.toHaveBeenCalled()
	wait(1)
	expect(onEnd).toHaveBeenCalledTimes(1)
})

it('finishes the running step by click first', () => {
	const { wait, click, shown } = setup({ toEnd: true })
	wait(LEAD_IN + 100)
	click()
	expect(shown()).toBe('A')
	expect(played.length).toBeGreaterThan(0)
	expect(played.every(({ finished }) => finished)).toBe(true)
	click()
	expect(shown()).toBe('AB')
})

it('leaves the keys of a focused field alone, except Escape', () => {
	const { wait, shown, onEnd } = setup({ toEnd: true })
	wait(LEAD_IN + 600)
	const input = document.body.appendChild(document.createElement('input'))
	const pressIn = (key: string) => {
		const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })
		act(() => {
			input.dispatchEvent(event)
		})
		return event.defaultPrevented
	}
	try {
		input.focus()
		expect(pressIn(' ')).toBe(false)
		expect(shown()).toBe('A')
		expect(pressIn('Escape')).toBe(true)
		expect(onEnd).toHaveBeenCalledTimes(1)
	} finally {
		input.remove()
	}
})

it('goes on by Space while it has the focus', () => {
	const { wait, shown, press } = setup({ toEnd: true })
	wait(LEAD_IN + 600)
	press(' ')
	expect(shown()).toBe('AB')
})

// vim: ts=4
