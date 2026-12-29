// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The show moves by positions: next and back across slides, finishing a step early, automatic steps,
 * and what followers and the cast screen get.
 */

import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'

import {
	getActivePresenters,
	getLocalVote,
	setPresenting,
	updatePresentingView
} from '../awareness'
import {
	FIRST_SLIDE,
	PresentationMode,
	type PresentationModeProps,
	receiveSlide
} from '../components/PresentationMode'
import {
	addEffect,
	buildPositions,
	createStep,
	deleteStep,
	getOrCreateDocument,
	getSteps,
	getView,
	moveStep,
	resolvePosition,
	setCamera,
	toViewId,
	updateStep,
	type ViewNode,
	type YPrezilloDocument
} from '../crdt'
import type { StoredObject } from '../crdt/stored-types'
import type { UsePrezilloDocumentResult } from '../hooks/usePrezilloDocument'
import type { PresentationMsg } from '../presentation-channel'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

const V1 = toViewId('V1')
const V2 = toViewId('V2')
const V3 = toViewId('V3')

/** Animations started and finished since the test began */
let played: Array<{ finished: boolean; cancelled: boolean }>
let unmount = () => {}

beforeEach(() => {
	jest.useFakeTimers()
	played = []
	// jsdom has neither
	Element.prototype.animate = () => {
		const animation = {
			finished: false,
			cancelled: false,
			finish() {
				this.finished = true
			},
			cancel() {
				this.cancelled = true
			}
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

/**
 * V1: rect A fades in at its 1st step, B at its 2nd, 600 ms each. V2: no steps.
 * V3: rect C fades in at an automatic step after 500 ms, D at an automatic one right after it.
 */
function setup(
	props: Partial<PresentationModeProps> = {},
	prepare: (yDoc: Y.Doc, doc: YPrezilloDocument) => void = () => {},
	awareness: Awareness | null = null
) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, false)
	for (const id of [V1, V2, V3]) {
		doc.v.set(id, { name: id, width: 1920, height: 1080 })
		doc.vo.push([id])
	}
	const fadeIn = (viewId: typeof V1, id: string) => {
		doc.o.set(id, { t: 'R', vi: viewId, xy: [0, 0], wh: [10, 10] } as unknown as StoredObject)
		doc.r.push([[0, id]])
		const stepId = createStep(yDoc, doc, viewId)
		addEffect(yDoc, doc, stepId, id, { e: 'fade', m: 'in' })
		return stepId
	}
	fadeIn(V1, 'A')
	fadeIn(V1, 'B')
	updateStep(yDoc, doc, fadeIn(V3, 'C'), { auto: true, w: 500 })
	updateStep(yDoc, doc, fadeIn(V3, 'D'), { auto: true })
	prepare(yDoc, doc)

	const views = [V1, V2, V3].map((id) => getView(doc, id) as ViewNode)
	const prezillo = {
		doc,
		awareness,
		cloudillo: { access: 'write' }
	} as unknown as UsePrezilloDocumentResult
	/** Slide, position and `done` of every move */
	const moves: string[] = []
	const onViewChange: PresentationModeProps['onViewChange'] = (_index, viewId, at, done) =>
		moves.push(`${viewId}:${at.position}${done ? ' done' : ''}`)

	const container = document.createElement('div')
	const root = createRoot(container)
	const render = (more: Partial<PresentationModeProps> = {}) =>
		act(() =>
			root.render(
				<PresentationMode
					prezillo={prezillo}
					views={views}
					initialViewId={V1}
					onExit={() => {}}
					fullscreen={false}
					onViewChange={onViewChange}
					{...props}
					{...more}
				/>
			)
		)
	render()
	unmount = () => act(() => root.unmount())

	const press = (key: string) =>
		act(() => {
			window.dispatchEvent(new KeyboardEvent('keydown', { key }))
		})
	const wait = (ms: number) =>
		act(() => {
			jest.advanceTimersByTime(ms)
		})
	/** Whether an object of the slide on show is seen; undefined = no such object there */
	const isShown = (id: string) => {
		const el = container.querySelector<SVGElement>(
			`.c-presentation-svg:not(.c-presentation-svg--hidden) [data-anim-move="${id}"]`
		)
		if (!el) return undefined
		return el.style.visibility !== 'hidden' && el.getAttribute('visibility') !== 'hidden'
	}
	/** The ids of the steps of V1 */
	const stepIds = () => getSteps(doc, V1).map(({ id }) => id)
	/** An edit by someone else while the show runs */
	const edit = (change: () => void) => act(change)
	/** A new empty step at the start of V1 */
	const insertFirst = () =>
		edit(() => {
			yDoc.transact(() => moveStep(yDoc, doc, createStep(yDoc, doc, V1), 0))
		})
	return {
		container,
		yDoc,
		doc,
		moves,
		render,
		press,
		wait,
		isShown,
		stepIds,
		edit,
		insertFirst
	}
}

/** Adds an object to V2 */
function addTo(doc: YPrezilloDocument, id: string, record: object = {}) {
	doc.o.set(id, { t: 'R', vi: V2, xy: [0, 0], wh: [9, 9], ...record } as unknown as StoredObject)
	doc.r.push([[0, id]])
}

/** A text on V2 shown by paragraph, and an endless pulse in the same step */
function addParagraphs(yDoc: Y.Doc, doc: YPrezilloDocument) {
	addTo(doc, 'T', { t: 'T' })
	doc.rt.set('T', new Y.Text('one\n\ntwo\n'))
	addTo(doc, 'P')
	const stepId = createStep(yDoc, doc, V2)
	addEffect(yDoc, doc, stepId, 'T', { e: 'para', m: 'in' })
	addEffect(yDoc, doc, stepId, 'P', { e: 'pulse', n: 0 })
}

describe('next and back', () => {
	it('goes through the positions, then to the next slide', () => {
		const { moves, press, wait, isShown } = setup()
		expect([isShown('A'), isShown('B')]).toEqual([false, false])
		press('ArrowRight')
		expect([isShown('A'), isShown('B')]).toEqual([true, false])
		expect(played.length).toBeGreaterThan(0)
		wait(600)
		press('ArrowRight')
		expect([isShown('A'), isShown('B')]).toEqual([true, true])
		wait(600)
		press('ArrowRight')
		expect(isShown('A')).toBeUndefined()
		expect(moves).toEqual(['V1:1', 'V1:2', 'V2:0'])
	})

	it('goes back without animation, to the end of the previous slide', () => {
		const { moves, press, isShown } = setup({ initialViewId: V2 })
		press('ArrowLeft')
		expect([isShown('A'), isShown('B')]).toEqual([true, true])
		press('ArrowLeft')
		expect([isShown('A'), isShown('B')]).toEqual([true, false])
		press('ArrowLeft')
		press('ArrowLeft')
		expect(moves).toEqual(['V1:2', 'V1:1', 'V1:0'])
		expect(played).toEqual([])
	})

	it('Home and End go to the start of a slide', () => {
		const { moves, press } = setup({ initialViewId: V2 })
		press('ArrowLeft')
		press('Home')
		press('End')
		expect(moves).toEqual(['V1:2', 'V1:0', 'V3:0'])
	})

	it('moves slide by slide in a deck without steps', () => {
		const { container, moves, press } = setup({ initialViewId: V2 })
		const buttons = container.querySelectorAll<HTMLButtonElement>(
			'.c-presentation-controls__btn'
		)
		press(' ')
		press('PageUp')
		expect(moves).toEqual(['V3:0', 'V2:0'])
		act(() => buttons[1].click())
		expect(moves).toEqual(['V3:0', 'V2:0', 'V3:0'])
	})
})

describe('what a position shows', () => {
	it('the paragraphs up to it, without a stop at a blank line', () => {
		const { container, press, wait } = setup({ initialViewId: V2 }, addParagraphs)
		const slide = '.c-presentation-svg:not(.c-presentation-svg--hidden)'
		const hidden = () =>
			['one', 'two'].filter((text) => {
				const line = [
					...container.querySelectorAll<HTMLElement>(
						`${slide} [data-anim-move="T"] div:has(> span)`
					)
				].find((el) => el.textContent === text)
				if (!line) throw new Error(`No line ${text}`)
				return line.style.visibility === 'hidden'
			})
		press('ArrowRight')
		expect(hidden()).toEqual(['two'])
		wait(600)
		press('ArrowRight')
		expect(hidden()).toEqual([])
		press('ArrowLeft')
		expect(hidden()).toEqual(['two'])
	})

	it('the others dimmed while a step highlights an object', () => {
		const { container, press } = setup({ initialViewId: V2 }, (yDoc, doc) => {
			addTo(doc, 'H')
			addTo(doc, 'O')
			addEffect(yDoc, doc, createStep(yDoc, doc, V2), 'H', { e: 'highlight' })
			createStep(yDoc, doc, V2)
		})
		const opacities = () =>
			['H', 'O'].map((id) => {
				const el = container.querySelector<SVGElement>(`[data-anim-move="${id}"]`)
				return Number(el?.style.opacity || el?.getAttribute('opacity') || 1)
			})
		expect(opacities()).toEqual([1, 1])
		press('ArrowRight')
		expect(opacities()).toEqual([1, 0.25])
		press('ArrowRight')
		expect(opacities()).toEqual([1, 1])
	})

	it('one rendition of an image that a step resizes', () => {
		const { container, press } = setup(
			{ initialViewId: V2, ownerTag: 'alice.example' },
			(yDoc, doc) => {
				addTo(doc, 'I', { t: 'I', fid: 'f1~resized', wh: [300, 200] })
				doc.se.set(`${createStep(yDoc, doc, V2)}/I`, { set: { wh: [900, 600] } })
			}
		)
		const image = () => {
			const el = container.querySelector('[data-anim-move="I"] image')
			return [el?.getAttribute('href'), el?.getAttribute('width')]
		}
		const [href, width] = image()
		expect(href).toContain('vis.md')
		expect(width).toBe('300')
		press('ArrowRight')
		expect(image()).toEqual([href, '900'])
	})

	it('pinned objects outside of what the camera moves', () => {
		const { container } = setup({ initialViewId: V2 }, (yDoc, doc) => {
			addTo(doc, 'PIN', { pin: true })
			addTo(doc, 'O')
			setCamera(yDoc, doc, createStep(yDoc, doc, V2), { c: [100, 100], z: 2 })
		})
		const inCamera = (id: string) => {
			const el = container.querySelector(`[data-anim-move="${id}"]`)
			return el && el.closest('[data-anim-camera]') !== null
		}
		expect([inCamera('PIN'), inCamera('O')]).toEqual([false, true])
	})
})

describe('steps changed by others during the show', () => {
	/** At the second step of V1, played to its end */
	function atSecond() {
		const show = setup()
		show.press('ArrowRight')
		show.wait(600)
		show.press('ArrowRight')
		show.wait(600)
		show.moves.length = 0
		played = []
		return show
	}

	it('stays on its step when the one before it is deleted', () => {
		const { yDoc, doc, edit, stepIds, isShown, moves, press } = atSecond()
		edit(() => deleteStep(yDoc, doc, stepIds()[0]))
		expect(isShown('B')).toBe(true)
		expect(moves).toEqual(['V1:1'])
		expect(played).toEqual([])
		press('ArrowLeft')
		expect(isShown('B')).toBe(false)
		expect(moves).toEqual(['V1:1', 'V1:0'])
	})

	it('stays on its step when one is inserted before it', () => {
		const { insertFirst, isShown, moves, press } = atSecond()
		insertFirst()
		expect([isShown('A'), isShown('B')]).toEqual([true, true])
		expect(moves).toEqual(['V1:3'])
		expect(played).toEqual([])
		press('ArrowRight')
		expect(moves).toEqual(['V1:3', 'V2:0'])
	})

	it('goes to the end of the step before when its step is deleted', () => {
		const { yDoc, doc, edit, stepIds, isShown, moves } = atSecond()
		edit(() => deleteStep(yDoc, doc, stepIds()[1]))
		expect(isShown('A')).toBe(true)
		expect(moves).toEqual(['V1:1'])
		expect(played).toEqual([])
	})

	it('a running step goes on', () => {
		const { insertFirst, press, moves } = setup()
		press('ArrowRight')
		const running = [...played]
		insertFirst()
		expect(moves).toEqual(['V1:1', 'V1:2'])
		expect(played).toEqual(running)
		expect(running.some(({ cancelled }) => cancelled)).toBe(false)
	})

	it('sends the cast screen one message per change', () => {
		const sent: PresentationMsg[] = []
		const { insertFirst, press, wait, stepIds } = setup({ castSend: (msg) => sent.push(msg) })
		const [first] = stepIds()
		press('ArrowRight')
		wait(600)
		insertFirst()
		expect(sent.filter(({ type }) => type === 'slide')).toEqual([
			{ type: 'slide', index: 0, step: 0 },
			{ type: 'slide', index: 0, step: 1, stepId: first },
			{ type: 'slide', index: 0, step: 2, stepId: first }
		])
	})

	it('a follower stays too, before and after the presenter tells the new position', () => {
		const at = (followingStep: number, followingStepId?: string) => ({
			isFollowing: true,
			followingViewIndex: 0,
			followingStep,
			followingStepId
		})
		const show = setup(at(0))
		const { yDoc, doc, edit, render, insertFirst, isShown, moves } = show
		const [first, second] = show.stepIds()
		render(at(2, second))
		played = []
		const expectSecond = () => {
			expect([isShown('A'), isShown('B')]).toEqual([true, true])
			expect(played).toEqual([])
		}
		expectSecond()
		insertFirst()
		expectSecond()
		render(at(3, second))
		expectSecond()
		edit(() => deleteStep(yDoc, doc, first))
		expect(isShown('B')).toBe(true)
		render(at(2, second))
		expect(isShown('B')).toBe(true)
		edit(() => deleteStep(yDoc, doc, second))
		expect(isShown('B')).toBe(true)
		expect(played).toEqual([])
		expect(moves).toEqual([])
	})

	it('the cast screen finds the step it received', () => {
		const { yDoc, doc, edit, insertFirst, stepIds } = setup()
		const [first, second] = stepIds()
		const slide = receiveSlide(FIRST_SLIDE, { index: 0, step: 2, stepId: second })
		const position = () =>
			resolvePosition(buildPositions(doc, V1), {
				position: slide.step,
				stepId: slide.stepId,
				paragraph: slide.para
			})
		expect(position()).toBe(2)
		insertFirst()
		expect(position()).toBe(3)
		// The message with the new number is no repeat
		const moved = receiveSlide(slide, { index: 0, step: 3, stepId: second })
		expect(moved).toMatchObject({ step: 3, finishTick: 0 })
		edit(() => deleteStep(yDoc, doc, first))
		expect(position()).toBe(2)
		edit(() => deleteStep(yDoc, doc, second))
		expect(position()).toBe(1)
	})

	it('Back to the previous paragraph keeps an endless effect', () => {
		const { press, moves } = setup({ initialViewId: V2 }, addParagraphs)
		press('ArrowRight')
		const running = [...played]
		expect(running.length).toBeGreaterThan(0)
		press('ArrowRight')
		press('ArrowRight')
		press('ArrowLeft')
		expect(moves).toContain('V2:2')
		expect(moves.at(-1)).toBe('V2:1')
		expect(running.some(({ cancelled }) => cancelled)).toBe(false)
		press('ArrowLeft')
		expect(running.every(({ cancelled }) => cancelled)).toBe(true)
	})
})

describe('endless effects', () => {
	const isRunning = () => played.some(({ cancelled }) => !cancelled)

	it('run again after Back onto their step', () => {
		const { press, moves } = setup({ initialViewId: V2 }, (yDoc, doc) => {
			addParagraphs(yDoc, doc)
			createStep(yDoc, doc, V2)
		})
		for (let i = 0; i < 6 && moves.at(-1) !== 'V2:3'; i++) press('ArrowRight')
		expect(moves.at(-1)).toBe('V2:3')
		expect(isRunning()).toBe(false)
		press('ArrowLeft')
		expect(moves.at(-1)).toBe('V2:2')
		expect(isRunning()).toBe(true)
	})

	it('run for a follower who joins at their step', () => {
		setup({ isFollowing: true, followingViewIndex: 1, followingStep: 1 }, addParagraphs)
		expect(isRunning()).toBe(true)
	})

	it('do not run on a slide that is only preloaded', () => {
		const { container, press } = setup({ initialViewId: V3 }, addParagraphs)
		// Mounted at its end, for Back
		expect(container.querySelector('[data-anim-move="P"]')).not.toBeNull()
		expect(played).toEqual([])
		press('ArrowLeft')
		expect(isRunning()).toBe(true)
	})
})

describe('polls', () => {
	it('cannot be voted on before their step shows them', () => {
		const awareness = new Awareness(new Y.Doc())
		const { moves, press, wait } = setup(
			{ initialViewId: V2 },
			(yDoc, doc) => {
				const box = { t: 'F', vi: V2, xy: [0, 0], wh: [9, 9] }
				doc.o.set('POLL', box as unknown as StoredObject)
				doc.r.push([[0, 'POLL']])
				addEffect(yDoc, doc, createStep(yDoc, doc, V2), 'POLL', { e: 'fade', m: 'in' })
			},
			awareness
		)
		press('Tab')
		press(' ')
		expect(moves).toEqual(['V2:1'])
		expect(getLocalVote(awareness)).toBeFalsy()
		wait(600)
		press('Tab')
		press(' ')
		expect(moves).toEqual(['V2:1'])
		expect(getLocalVote(awareness)).toMatchObject({ frameId: 'POLL', viewId: V2 })
		awareness.destroy()
	})
})

describe('button labels', () => {
	it.each<[string, string, Partial<PresentationModeProps>]>([
		['the windowed controls', '.c-presentation-controls__btn[aria-label]', {}],
		['the presenter view', '.c-presenter__bar .c-button.icon', { castSend: () => {} }]
	])('%s tell steps from slides', (_name, selector, props) => {
		const { container, press, wait } = setup(props)
		const labels = () =>
			[...container.querySelectorAll<HTMLElement>(selector)].map((button) => {
				expect(button.title).toBe(button.getAttribute('aria-label'))
				return button.title
			})
		expect(labels()).toEqual(['Previous slide', 'Next step'])
		press('ArrowRight')
		expect(labels()).toEqual(['Previous step', 'Next step'])
		wait(600)
		press('ArrowRight')
		expect(labels()).toEqual(['Previous step', 'Next slide'])
	})
})

describe('finishing a step', () => {
	it('Next ends the running step first, and repeats the cast message', () => {
		const sent: PresentationMsg[] = []
		const { moves, press, wait, stepIds } = setup({ castSend: (msg) => sent.push(msg) })
		const [stepId] = stepIds()
		const slides = () => sent.filter((msg) => msg.type === 'slide')
		press('ArrowRight')
		wait(100)
		press('ArrowRight')
		expect(moves).toEqual(['V1:1', 'V1:1 done'])
		expect(played.length).toBeGreaterThan(0)
		expect(played.every(({ finished }) => finished)).toBe(true)
		expect(slides()).toEqual([
			{ type: 'slide', index: 0, step: 0 },
			{ type: 'slide', index: 0, step: 1, stepId },
			{ type: 'slide', index: 0, step: 1, stepId }
		])
		press('ArrowRight')
		expect(moves).toEqual(['V1:1', 'V1:1 done', 'V1:2'])
	})

	it('the receiver takes an identical repeat as finish', () => {
		const first = receiveSlide(FIRST_SLIDE, { index: 0, step: 1 })
		expect(first).toEqual({ index: 0, step: 1, finishTick: 0 })
		const repeated = receiveSlide(first, { index: 0, step: 1 })
		expect(repeated).toEqual({ index: 0, step: 1, finishTick: 1 })
		expect(receiveSlide(repeated, { index: 1, step: 1 })).toEqual({
			index: 1,
			step: 1,
			finishTick: 1
		})
		expect(receiveSlide(first, { index: 2, step: 1.5 }).step).toBe(0)
		expect(receiveSlide(first, { index: 2, step: -1 }).step).toBe(0)
	})

	it('the receiver takes another step or paragraph as a move, and drops invalid ones', () => {
		const at = { index: 0, step: 2, stepId: 's', para: 1 }
		const first = receiveSlide(FIRST_SLIDE, at)
		expect(first).toEqual({ ...at, finishTick: 0 })
		expect(receiveSlide(first, at).finishTick).toBe(1)
		expect(receiveSlide(first, { ...at, stepId: 'x' }).finishTick).toBe(0)
		expect(receiveSlide(first, { ...at, para: 0 }).finishTick).toBe(0)
		for (const bad of [null, -1, 1.5, {}]) {
			const { stepId, para } = receiveSlide(FIRST_SLIDE, { ...at, stepId: bad, para: bad })
			expect([stepId, para]).toEqual([undefined, undefined])
		}
	})
})

describe('automatic steps', () => {
	it('start after their wait on arriving at the slide, then after the running step', () => {
		const { moves, press, wait } = setup({ initialViewId: V2 })
		press('ArrowRight')
		wait(499)
		expect(moves).toEqual(['V3:0'])
		wait(1)
		expect(moves).toEqual(['V3:0', 'V3:1'])
		wait(599)
		expect(moves).toHaveLength(2)
		wait(1)
		expect(moves).toEqual(['V3:0', 'V3:1', 'V3:2'])
	})

	it('a render does not start the wait again', () => {
		const { moves, render, wait } = setup({ initialViewId: V3 })
		wait(400)
		render()
		wait(100)
		expect(moves).toEqual(['V3:1'])
	})

	it('do not start after Back', () => {
		const { moves, press, wait } = setup({ initialViewId: V3 })
		wait(500)
		press('ArrowLeft')
		wait(10_000)
		expect(moves).toEqual(['V3:1', 'V3:0'])
		press('ArrowRight')
		wait(600)
		expect(moves).toEqual(['V3:1', 'V3:0', 'V3:1', 'V3:2'])
	})

	describe('made automatic by someone else', () => {
		/** At the 1st step of V1, whose 2nd becomes automatic after `ms` */
		function automaticAfter(ms: number) {
			const show = setup()
			const { yDoc, doc, edit, press, wait, stepIds, render } = show
			press('ArrowRight')
			wait(ms)
			edit(() => updateStep(yDoc, doc, stepIds()[1], { auto: true }))
			// As the app does on every change of a step
			render()
			return show
		}

		it('wait for a click when their time has passed', () => {
			const { moves, press, wait } = automaticAfter(5000)
			wait(10_000)
			expect(moves).toEqual(['V1:1'])
			press('ArrowRight')
			expect(moves).toEqual(['V1:1', 'V1:2'])
		})

		it('start after the step that is still playing', () => {
			const { moves, wait } = automaticAfter(200)
			wait(399)
			expect(moves).toEqual(['V1:1'])
			wait(1)
			expect(moves).toEqual(['V1:1', 'V1:2'])
		})
	})

	it('do not run for a follower', () => {
		const { isShown, wait } = setup({
			initialViewId: V3,
			isFollowing: true,
			followingViewIndex: 2,
			followingStep: 0
		})
		wait(10_000)
		expect(isShown('C')).toBe(false)
	})
})

describe('following', () => {
	const at = (followingStep: number | undefined, followingDone?: boolean) => ({
		isFollowing: true,
		followingViewIndex: 0,
		followingStep,
		followingDone
	})

	it('lands on the position without animation, then plays and finishes', () => {
		const { render, isShown } = setup(at(1))
		expect([isShown('A'), isShown('B')]).toEqual([true, false])
		expect(played).toEqual([])
		render(at(2))
		expect(isShown('B')).toBe(true)
		expect(played.length).toBeGreaterThan(0)
		expect(played.some(({ finished }) => finished)).toBe(false)
		render(at(2, true))
		expect(played.every(({ finished }) => finished)).toBe(true)
	})

	it('does not play a step that arrives finished', () => {
		const { render, isShown } = setup(at(0))
		render(at(1, true))
		expect(isShown('A')).toBe(true)
		expect(played).toEqual([])
	})

	it('shows the base layout of an older presenter', () => {
		const { container } = setup(at(undefined))
		expect(container.querySelector('.c-presentation-svg rect')).not.toBeNull()
		expect(container.querySelector('[data-anim-camera]')).toBeNull()
	})
})

describe('presence', () => {
	function presence() {
		const awareness = new Awareness(new Y.Doc())
		unmount = () => awareness.destroy()
		awareness.setLocalStateField('user', { name: 'Presenter' })
		return awareness
	}

	it('carries the position and `done`, which the next position clears', () => {
		const awareness = presence()
		setPresenting(awareness, V1, 0, true)
		expect(getActivePresenters(awareness)[0]).toMatchObject({ viewId: V1, step: 0 })
		updatePresentingView(awareness, V1, 0, { position: 1, stepId: 's', paragraph: 1 }, true)
		expect(getActivePresenters(awareness)[0]).toMatchObject({
			step: 1,
			stepId: 's',
			para: 1,
			done: true
		})
		updatePresentingView(awareness, V1, 0, { position: 2 }, false)
		expect(getActivePresenters(awareness)[0].step).toBe(2)
		expect(getActivePresenters(awareness)[0].done).toBeUndefined()
		expect(getActivePresenters(awareness)[0].stepId).toBeUndefined()
		expect(getActivePresenters(awareness)[0].para).toBeUndefined()
	})

	it('drops what is not a position or not exactly true', () => {
		const awareness = presence()
		for (const step of [undefined, null, -1, 1.5, '1', Number.NaN]) {
			awareness.setLocalStateField('presenting', { viewId: V1, step, done: 1 })
			expect(getActivePresenters(awareness)[0].step).toBeUndefined()
			expect(getActivePresenters(awareness)[0].done).toBeUndefined()
		}
		for (const bad of [null, -1, 1.5, {}, true]) {
			awareness.setLocalStateField('presenting', { viewId: V1, stepId: bad, para: bad })
			expect(getActivePresenters(awareness)[0].stepId).toBeUndefined()
			expect(getActivePresenters(awareness)[0].para).toBeUndefined()
		}
	})
})

// vim: ts=4
