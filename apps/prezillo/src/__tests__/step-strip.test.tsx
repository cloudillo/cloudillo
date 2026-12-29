// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The strip of steps: going through them by keyboard, also for readers; adding, copying, deleting and
 * moving steps, the focus after it, and the wait; what the cards and the start marks say
 */

import i18next from 'i18next'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { initReactI18next } from 'react-i18next'
import * as Y from 'yjs'

import type { StepStripProps } from '../components/StepStrip'
import {
	createStep,
	getOrCreateDocument,
	getSteps,
	type StoredObject,
	type StoredStepEntry,
	toViewId,
	updateStep
} from '../crdt'

// The labels have numbers and names in them
await i18next.use(initReactI18next).init({
	lng: 'en',
	keySeparator: '@',
	nsSeparator: '$',
	interpolation: { escapeValue: false }
})

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as {
	jest: typeof globalThis.jest & {
		unstable_mockModule: (name: string, factory: () => unknown) => void
	}
}

/** What the user types into the dialog, each time it opens; then it is cancelled */
let answers: string[] = []
const cloudilloReact = await import('@cloudillo/react')
const askText = async () => answers.shift()
jest.unstable_mockModule('@cloudillo/react', () => ({
	...cloudilloReact,
	useDialog: () => ({ askText })
}))
const { StepStrip } = await import('../components/StepStrip')

const V1 = toViewId('V1')

let cleanUp = () => {}
beforeEach(() => {
	// jsdom has neither
	Element.prototype.scrollIntoView = () => {}
	globalThis.CSS ??= { escape: (text: string) => text } as typeof CSS
})
afterEach(() => cleanUp())

/** `count` steps, with step number `active` selected; `entries` by "<step number>/<rest of the key>" */
function setup(
	count: number,
	active = 0,
	readOnly = false,
	entries: Record<string, StoredStepEntry> = {}
) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, false)
	doc.v.set(V1, { name: 'One', width: 1920, height: 1080 })
	doc.vo.push([V1])
	const created = Array.from({ length: count }, () => createStep(yDoc, doc, V1))
	const ids = () => getSteps(doc, V1).map(({ id }) => id)
	for (const [id, t] of [
		['A', 'R'],
		['B', 'E'],
		['C', 'T']
	]) {
		doc.o.set(id, { t, vi: V1, xy: [0, 0], wh: [10, 10] } as StoredObject)
	}
	doc.rt.set('C', new Y.Text('one\ntwo'))
	for (const [key, entry] of Object.entries(entries)) {
		const [n, ...rest] = key.split('/')
		doc.se.set([created[Number(n) - 1], ...rest].join('/'), entry)
	}
	const onPlayFrom = jest.fn()

	const host = document.body.appendChild(document.createElement('div'))
	const root = createRoot(host)
	const shown: { select?: (id: string | null) => void; activeStepId?: string | null } = {}
	function Harness() {
		const [selected, select] = React.useState<string | null>(created[active - 1] ?? null)
		const [, rerender] = React.useReducer((n: number) => n + 1, 0)
		// As in the app: a deleted step is no longer selected
		const activeStepId = selected && doc.sp.has(selected) ? selected : null
		shown.activeStepId = activeStepId
		const edit = <R,>(fn: () => R) => {
			const result = fn()
			rerender()
			return result
		}
		return (
			<StepStrip
				prezillo={{ yDoc, baseDoc: doc, edit, activeStepId } as StepStripProps['prezillo']}
				viewId={V1}
				steps={getSteps(doc, V1)}
				onSelectStep={select}
				onPlayFrom={onPlayFrom}
				readOnly={readOnly}
			/>
		)
	}
	act(() => root.render(<Harness />))
	cleanUp = () => {
		act(() => root.unmount())
		host.remove()
	}

	const buttonOf = (id: string) => host.querySelector<HTMLElement>(`[data-step="${id}"]`)!
	/** `Button` runs its handler after a short animation */
	const click = (button: HTMLElement) =>
		act(async () => {
			button.click()
			await new Promise((resolve) => setTimeout(resolve, 300))
		})
	return {
		...{ yDoc, doc, host, created, ids, buttonOf, click, onPlayFrom },
		marks: () => [...host.querySelectorAll<HTMLElement>('.c-step-start')],
		selected: () => shown.activeStepId,
		focused: () => (document.activeElement as HTMLElement | null)?.dataset.step,
		/** The steps that Tab reaches; '' is *Slide* */
		tabStops: () =>
			[...host.querySelectorAll<HTMLElement>('[data-step]')]
				.filter(({ tabIndex }) => tabIndex === 0)
				.map(({ dataset }) => dataset.step),
		press: (id: string, init: KeyboardEventInit) =>
			act(() => {
				const button = buttonOf(id)
				button.focus()
				const event = new KeyboardEvent('keydown', {
					...{ bubbles: true, cancelable: true },
					...init
				})
				button.dispatchEvent(event)
			}),
		clickLabel: (label: string) =>
			click(host.querySelector<HTMLElement>(`[aria-label="${label}"]`)!)
	}
}

it.each([
	['an editor', false],
	['a reader', true]
])('selects and focuses by keyboard, as one Tab stop, for %s', (_name, readOnly) => {
	const { created, press, selected, focused, tabStops } = setup(2, 0, readOnly)
	const [a, b] = created
	expect(tabStops()).toEqual([''])
	/** Presses the key on the focused button; '' is *Slide* */
	const expectAfter = (key: string, step: string) => {
		press(focused() ?? '', { key })
		expect([selected() ?? '', focused(), tabStops()]).toEqual([step, step, [step]])
	}
	expectAfter('ArrowLeft', '')
	expectAfter('ArrowRight', a)
	expectAfter('ArrowRight', b)
	expectAfter('ArrowRight', b)
	expectAfter('ArrowLeft', a)
	expectAfter('End', b)
	expectAfter('Home', '')
	expectAfter('End', b)
	expectAfter('Escape', '')
})

it('lets a reader change nothing', () => {
	const { host, doc, created, ids, press, selected } = setup(3, 2, true)
	const before = doc.sp.toJSON()
	for (const init of [
		{ key: 'Delete' },
		{ key: 'd', ctrlKey: true },
		{ key: 'ArrowLeft', altKey: true },
		{ key: 'ArrowRight', altKey: true },
		{ key: 'ContextMenu' },
		{ key: 'F10', shiftKey: true }
	]) {
		press(created[1], init)
	}
	expect(doc.sp.toJSON()).toEqual(before)
	expect(ids()).toEqual(created)
	expect(selected()).toBe(created[1])
	expect(document.querySelector('[role="menu"]')).toBeNull()
	// *Slide*, the steps and "Play from here", without "Add step", the start marks and the actions
	expect(host.querySelectorAll('button')).toHaveLength(5)
	expect(host.querySelectorAll('[data-step]')).toHaveLength(4)
	expect(host.querySelectorAll('span.c-step-start')).toHaveLength(3)
})

it('plays from the selected step for a reader', async () => {
	const { host, created, click, onPlayFrom } = setup(2, 2, true)
	await click([...host.querySelectorAll('button')].at(-1)!)
	expect(onPlayFrom.mock.calls).toEqual([[created[1]]])
})

const fade = { e: 'fade', m: 'in' } as StoredStepEntry
const change = { set: { o: 0.5 }, at: 300 } as StoredStepEntry
const camera = { c: [0, 0], z: 2 } as StoredStepEntry
it.each([
	['nothing', {}, 'Empty', 'Step 1, Empty', ''],
	['a camera', { '1/@camera': camera }, 'Camera0.6 s', 'Step 1, Camera, 0.6 s', 'Camera'],
	[
		'one object and a camera',
		{ '1/A': change, '1/A/a': fade, '1/@camera': camera },
		'Fade in, Change · Rectangle0.9 s',
		'Step 1, Fade in, Change · Rectangle, Camera, 0.9 s',
		'Rectangle: Fade in, Change\nCamera'
	],
	[
		'several objects',
		{ '1/A/a': fade, '1/B/a': fade, '1/C/a': fade },
		'Fade in · 3 objects0.6 s',
		'Step 1, Fade in · 3 objects, 0.6 s',
		'Rectangle: Fade in\nEllipse: Fade in\nText, one two: Fade in'
	]
])('says what a step with %s does', (_name, entries, text, label, details) => {
	const { created, buttonOf } = setup(1, 0, false, entries)
	const card = buttonOf(created[0])
	expect(card.textContent).toBe(`1${text}`)
	expect(card.getAttribute('aria-label')).toBe(label)
	expect(card.title).toBe(details)
	expect(card.querySelectorAll('svg')).toHaveLength('1/@camera' in entries ? 1 : 0)
})

/** An item of the open menu */
const menuItem = (label: string) =>
	[...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((el) =>
		el.textContent?.includes(label)
	)!

it('shows how each step starts, and changes it without selecting the step', async () => {
	const { yDoc, doc, created, marks, press, click, selected } = setup(3, 1)
	act(() => {
		updateStep(yDoc, doc, created[1], { auto: true })
		updateStep(yDoc, doc, created[2], { auto: true, w: 500 })
	})
	// Renders the strip again
	press(created[0], { key: 'Home' })
	press('', { key: 'ArrowRight' })
	expect(marks().map((el) => el.textContent)).toEqual(['Click', 'Auto', '+0.5 s'])
	expect(marks().map((el) => el.getAttribute('aria-label'))).toEqual([
		'Start of step 1: Click',
		'Start of step 2: Auto',
		'Start of step 3: Auto +0.5 s'
	])

	await click(marks()[2])
	expect(document.querySelectorAll('[role^="menuitem"]')).toHaveLength(3)
	await click(menuItem('Start on click'))
	expect(doc.sp.get(created[2])).toEqual({ v: V1, k: expect.any(Number) })
	expect(marks()[2].textContent).toBe('Click')
	expect(document.activeElement).toBe(marks()[2])
	expect(selected()).toBe(created[0])
})

it('acts on the selected step with the menu at the right', async () => {
	const { created, ids, click, clickLabel, onPlayFrom } = setup(3, 2)
	await clickLabel('Actions for step 2')
	await click(menuItem('Play from here'))
	expect(onPlayFrom.mock.calls).toEqual([[created[1]]])
	await clickLabel('Actions for step 2')
	await click(menuItem('Delete'))
	expect(ids()).toEqual([created[0], created[2]])
})

it('adds the first step and more at the end, selected and focused', async () => {
	const { ids, buttonOf, click, clickLabel, selected, focused } = setup(0)
	await click(buttonOf(''))
	expect(ids()).toHaveLength(1)
	expect([selected(), focused()]).toEqual([ids()[0], ids()[0]])
	await clickLabel('Add step')
	expect(ids()).toHaveLength(2)
	expect([selected(), focused()]).toEqual([ids()[1], ids()[1]])
})

it('duplicates with Ctrl+D, and selects the copy', () => {
	const { created, ids, press, selected, focused } = setup(2, 1)
	press(created[0], { key: 'd', ctrlKey: true })
	const [first, copy, last] = ids()
	expect([first, last]).toEqual(created)
	expect([selected(), focused()]).toEqual([copy, copy])
})

it('deletes the selected step, and focuses the slide', () => {
	const { created, ids, press, selected, focused } = setup(2, 1)
	press(created[0], { key: 'Delete' })
	expect(ids()).toEqual([created[1]])
	expect([selected(), focused()]).toEqual([null, ''])
})

it('deletes another step, and focuses the selected one', () => {
	const { created, ids, press, selected, focused } = setup(2, 1)
	press(created[1], { key: 'Delete' })
	expect(ids()).toEqual([created[0]])
	expect([selected(), focused()]).toEqual([created[0], created[0]])
})

it('moves a step with Alt+arrow, which keeps the focus and stops at the ends', () => {
	const { created, ids, press, focused } = setup(3, 1)
	const [a, b, c] = created
	press(a, { key: 'ArrowRight', altKey: true })
	expect(ids()).toEqual([b, a, c])
	expect(focused()).toBe(a)
	press(a, { key: 'ArrowRight', altKey: true })
	press(a, { key: 'ArrowRight', altKey: true })
	expect(ids()).toEqual([b, c, a])
	press(a, { key: 'ArrowLeft', altKey: true })
	expect(ids()).toEqual([b, a, c])
	expect(focused()).toBe(a)
})

/** Opens the menu of a step and chooses the wait, with these answers */
async function chooseWait(
	{ press, click }: ReturnType<typeof setup>,
	step: string,
	texts: string[]
) {
	press(step, { key: 'ContextMenu' })
	answers = [...texts]
	const item = [...document.querySelectorAll<HTMLElement>('[role^="menuitem"]')].find((el) =>
		el.textContent?.includes('Wait before start…')
	)
	await click(item!)
}

it.each([
	[['1,5'], 1500],
	[['0.25'], 250],
	[['0'], undefined],
	// Cancelled: unchanged
	[[], 700],
	[['-1'], 700],
	// Asked again
	[['soon', '-1', '2'], 2000],
	// A longer one would make the step invalid
	[['99999'], 3_600_000]
])('takes the wait %j as %j ms', async (texts, wait) => {
	const strip = setup(1, 1)
	const { yDoc, doc, created, press, ids } = strip
	act(() => updateStep(yDoc, doc, created[0], { auto: true, w: 700 }))
	// Renders the strip with the new start mode
	press(created[0], { key: 'Home' })
	await chooseWait(strip, created[0], texts)
	expect(doc.sp.get(created[0])).toMatchObject({ auto: true })
	expect(doc.sp.get(created[0])?.w).toBe(wait)
	expect(ids()).toEqual(created)
})

it('makes a step that starts on click automatic by its wait', async () => {
	const strip = setup(1, 1)
	await chooseWait(strip, strip.created[0], ['2'])
	expect(strip.doc.sp.get(strip.created[0])).toMatchObject({ auto: true, w: 2000 })
})

// vim: ts=4
