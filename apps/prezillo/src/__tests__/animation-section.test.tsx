// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The animation section adds, configures and removes entries in the real document. */

import { createEditor, type EditFn } from '@cloudillo/crdt'
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import * as Y from 'yjs'

import { AnimationSection } from '../components/PropertiesPanel/AnimationSection'
import {
	addEffect,
	changeKey,
	createCanvasUndo,
	createStep,
	createStepDoc,
	getEntries,
	getObject,
	getOrCreateDocument,
	getSteps,
	type StoredObject,
	toObjectId,
	toViewId
} from '../crdt'
import { EditProvider } from '../hooks/useEdit'

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const V1 = toViewId('V1')
const A = toObjectId('A')
const B = toObjectId('B')

let root: Root | undefined

afterEach(() => {
	act(() => root?.unmount())
	root = undefined
	document.body.replaceChildren()
})

/** Objects A and B on slide V1; `own` is merged into A */
function setUp(own: object = {}) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, false)
	const box = { t: 'R', vi: V1, xy: [0, 0], wh: [10, 10] }
	doc.vo.push([V1])
	doc.v.set(V1, { name: 'One', x: 0, y: 0, width: 1920, height: 1080 } as never)
	doc.o.set(A, { ...box, ...own } as unknown as StoredObject)
	doc.o.set(B, box as unknown as StoredObject)
	const editor = createEditor({
		yDoc,
		undo: createCanvasUndo(yDoc, doc),
		canEdit: () => true
	})
	const edit: EditFn = (fn, mergeKey) => editor.edit(null, fn, mergeKey)
	const host = document.createElement('div')
	document.body.append(host)
	const onSelectStep = jest.fn()
	const onPlayStep = jest.fn()

	function render(ids: Array<typeof A>, stepId: string | null) {
		root ??= createRoot(host)
		const shown = stepId ? createStepDoc(doc, V1, stepId) : doc
		act(() =>
			root?.render(
				<EditProvider value={edit}>
					<AnimationSection
						doc={shown}
						yDoc={yDoc}
						objects={ids.map((id) => getObject(shown, id)!)}
						baseDoc={doc}
						activeViewId={V1}
						activeStepId={stepId}
						onSelectStep={onSelectStep}
						onPlayStep={onPlayStep}
					/>
				</EditProvider>
			)
		)
	}
	return { yDoc, doc, host, onSelectStep, onPlayStep, render }
}

/** Clicks a button by its text or label. `Button` runs its handler after a short animation. */
async function click(name: string) {
	const button = [...document.querySelectorAll<HTMLButtonElement>('button')].find(
		(el) =>
			el.getAttribute('aria-label') === name ||
			(el.querySelector('.c-menu-item-label') ?? el).textContent?.trim() === name
	)
	if (!button) throw new Error(`No button "${name}"`)
	await act(async () => {
		button.click()
		await new Promise((resolve) => setTimeout(resolve, 300))
	})
}

function choose(host: HTMLElement, option: string) {
	const select = [...host.querySelectorAll('select')].find((el) =>
		[...el.options].some(({ value }) => value === option)
	)!
	act(() => {
		select.value = option
		select.dispatchEvent(new Event('change', { bubbles: true }))
	})
}

it('adds an effect of several objects in one new step and selects it', async () => {
	const { doc, onSelectStep, render } = setUp()
	render([A, B], null)
	await click('Add effect in a new step')
	await click('Fly in')

	const [step, ...others] = getSteps(doc, V1)
	expect(others).toEqual([])
	const { effects } = getEntries(doc, step.id)
	for (const id of [A, B]) {
		expect(effects.get(id)!.map(({ effect }) => effect)).toEqual([{ e: 'fly', m: 'in' }])
	}
	expect(onSelectStep).toHaveBeenCalledWith(step.id)
})

it('attaches an object without a slide first', async () => {
	const { yDoc, doc, render } = setUp({ vi: undefined })
	const step = createStep(yDoc, doc, V1)
	render([A], step)
	await click('Add effect')
	await click('Pulse')
	expect(doc.o.get(A)!.vi).toBe(V1)
	expect(
		getEntries(doc, step)
			.effects.get(A)!
			.map(({ effect }) => effect)
	).toEqual([{ e: 'pulse' }])
})

it('shows nothing for a template object', () => {
	const { doc, host, render } = setUp({ vi: undefined })
	doc.tpo.set('T1', Y.Array.from([A]) as never)
	render([A], null)
	expect(host.textContent).toBe('')
})

it('edits the options of an effect, and removes it', async () => {
	const { yDoc, doc, host, render } = setUp()
	const step = createStep(yDoc, doc, V1)
	const key = addEffect(yDoc, doc, step, A, { e: 'fly', m: 'in' })
	render([A], step)
	choose(host, 'u')
	choose(host, 'b')
	expect(doc.se.get(key)).toEqual({ e: 'fly', m: 'in', dir: 'u', cv: 'b' })
	act(() => host.querySelector<HTMLInputElement>('input[role="switch"]')!.click())
	expect(doc.se.get(key)).toHaveProperty('n', 0)
	await click('Remove effect: {{name}}')
	expect(doc.se.size).toBe(0)
})

it('plays the step after a timing change of a change', () => {
	const { yDoc, doc, host, onPlayStep, render } = setUp()
	const step = createStep(yDoc, doc, V1)
	doc.se.set(changeKey(step, A), { set: { xy: [50, 60] } } as never)
	render([A], step)
	choose(host, 'b')
	expect(doc.se.get(changeKey(step, A))).toHaveProperty('cv', 'b')
	expect(onPlayStep.mock.calls).toEqual([[step]])
})

it('resets a change, or applies it to the slide', async () => {
	const { yDoc, doc, render } = setUp()
	const step = createStep(yDoc, doc, V1)
	const change = { set: { xy: [50, 60] } }
	doc.se.set(changeKey(step, A), change as never)
	render([A], step)
	await click('Reset in this step')
	expect(doc.se.size).toBe(0)
	expect(doc.o.get(A)!.xy).toEqual([0, 0])

	act(() => {
		doc.se.set(changeKey(step, A), change as never)
	})
	await click('Apply to whole slide')
	expect(doc.se.size).toBe(0)
	expect(doc.o.get(A)!.xy).toEqual([50, 60])
})

it('selects a step on click', async () => {
	const { yDoc, doc, onSelectStep, render } = setUp()
	createStep(yDoc, doc, V1)
	const second = createStep(yDoc, doc, V1)
	addEffect(yDoc, doc, second, A, { e: 'spin' })
	render([A], null)
	// Without i18next set up, keys are shown as they are
	await click('Step {{n}}Spin')
	expect(onSelectStep).toHaveBeenCalledWith(second)
})

// vim: ts=4
