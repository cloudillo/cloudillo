// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Editing with a step selected: what goes to the step, what to the slide, and what ends it. */

import { getAppBus, type MediaFileResolvedPush, type MediaPickResult } from '@cloudillo/core'
import * as React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'

import {
	addObjectToTemplate,
	applyTemplateToView,
	createObject,
	createStep,
	createTemplate,
	createView,
	deleteStep,
	getAbsoluteBounds,
	getEntries,
	getOrCreateDocument,
	type ObjectId,
	toObjectId,
	toViewId,
	updateObject,
	updateObjectPosition
} from '../crdt'
import type { UseCanvasEventHandlersOptions } from '../hooks/useCanvasEventHandlers'
import { type UseObjectDragOptions, useObjectDrag } from '../hooks/useObjectDrag'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as {
	jest: typeof globalThis.jest & {
		unstable_mockModule: (name: string, factory: () => unknown) => void
	}
}

// Everything is real but the connection: it needs a shell and a server
let connection: unknown
const cloudilloReact = await import('@cloudillo/react')
jest.unstable_mockModule('@cloudillo/react', () => ({
	...cloudilloReact,
	useCloudilloEditor: () => connection
}))
const { usePrezilloDocument } = await import('../hooks/usePrezilloDocument')
const { useCanvasEventHandlers } = await import('../hooks/useCanvasEventHandlers')
const { useImageHandler } = await import('../hooks/useMediaInsertHandler')
const { useViewNavigation } = await import('../hooks/useViewNavigation')

const PRESENTER = 99

let cleanUp = () => {}
afterEach(() => {
	cleanUp()
	jest.restoreAllMocks()
})

/** Slides V1 (rect A, INST of a template object; steps s1 and s2) and V2, opened on V1 */
function load() {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	const V1 = toViewId(doc.vo.get(0))
	const V2 = createView(yDoc, doc)
	const box = [100, 100, 200, 100] as const
	const A = createObject(yDoc, doc, 'rect', ...box, undefined, undefined, V1)
	const TPL = createTemplate(yDoc, doc, { name: 'Template' })
	const PROTO = createObject(yDoc, doc, 'rect', ...box)
	addObjectToTemplate(yDoc, doc, TPL, PROTO)
	applyTemplateToView(yDoc, doc, V1, TPL)
	const INST = toObjectId([...doc.o.entries()].find(([, o]) => o.proto === PROTO)![0])
	const s1 = createStep(yDoc, doc, V1)
	const s2 = createStep(yDoc, doc, V1)

	const awareness = new Awareness(yDoc)
	connection = {
		yDoc,
		provider: { awareness },
		synced: true,
		access: 'write',
		idTag: 'alice.example',
		ownerTag: 'alice.example',
		displayName: 'Alice',
		authenticated: true,
		fileId: 'deck'
	}

	const bus = getAppBus()
	let onResolved: ((msg: MediaFileResolvedPush) => void) | undefined
	jest.spyOn(bus, 'on').mockImplementation((type, handler) => {
		if (type === 'media:file.resolved') onResolved = handler as typeof onResolved
		return bus
	})
	jest.spyOn(bus, 'pickMedia').mockImplementation(async () => {
		return { fileId: '@temp', dim: [100, 50] } as unknown as MediaPickResult
	})
	// console.log of the image handler
	jest.spyOn(console, 'log').mockImplementation(() => {})

	let prezillo!: ReturnType<typeof usePrezilloDocument>
	let canvas!: ReturnType<typeof useCanvasEventHandlers>
	let navigation!: ReturnType<typeof useViewNavigation>
	let image!: ReturnType<typeof useImageHandler>
	let startDrag!: ReturnType<typeof useObjectDrag>['handleObjectPointerDown']
	let inserted: ObjectId | undefined
	const canvasOptions = {
		canvasObjects: [],
		viewObjects: [],
		isReadOnly: false,
		dialog: { confirm: async () => true },
		justFinishedInteractionRef: { current: false },
		objectMenuRef: { current: null }
	}
	const dragOptions = {
		canvasContextRef: { current: { translateTo: (x: number, y: number) => [x, y] } },
		templateLayouts: new Map(),
		snapDragRef: { current: null },
		clearSnaps: () => {},
		grabPointRef: { current: { x: 0, y: 0 } },
		justFinishedInteractionRef: { current: false },
		setTempObjectState: () => {}
	}
	const forceZoomRef = { current: false }
	function Harness() {
		prezillo = usePrezilloDocument()
		canvas = useCanvasEventHandlers({
			...canvasOptions,
			prezillo
		} as unknown as UseCanvasEventHandlersOptions)
		const box = prezillo.doc.o.has(A) ? getAbsoluteBounds(prezillo.doc, A) : null
		startDrag = useObjectDrag({
			prezillo,
			isReadOnly: false,
			canvasObjects: box ? [{ id: A, ...box }] : [],
			...dragOptions
		} as unknown as UseObjectDragOptions).handleObjectPointerDown
		navigation = useViewNavigation({
			prezillo,
			viewsLength: 2,
			isReadOnly: false,
			forceZoomRef
		})
		image = useImageHandler({
			yDoc: prezillo.yDoc,
			doc: prezillo.doc,
			baseDoc: prezillo.baseDoc,
			templateSelected: !!prezillo.selectedTemplateId,
			edit: prezillo.edit,
			followUp: prezillo.docEditor.followUp,
			enabled: true,
			onObjectCreated: (id) => {
				inserted = id
				prezillo.selectObject(id)
			}
		})
		return null
	}
	const root: Root = createRoot(document.createElement('div'))
	act(() => root.render(<Harness />))
	cleanUp = () => {
		act(() => root.unmount())
		awareness.destroy()
		cleanUp = () => {}
	}

	return {
		...{ yDoc, doc, V1, V2, A, INST, TPL, s1, s2 },
		app: () => prezillo,
		select: (stepId: string | null) => act(() => prezillo.setActiveStepId(stepId)),
		move: (id: ObjectId, x: number, y: number) =>
			act(() => {
				prezillo.edit(() => updateObjectPosition(yDoc, prezillo.doc, id, x, y))
			}),
		/** Drag rect A with the pointer; `during` runs before the drop */
		drag(dx: number, dy: number, during = () => {}) {
			const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
			const target = svg.appendChild(document.createElementNS(svg.namespaceURI!, 'rect'))
			const down = {
				...{ button: 0, clientX: 0, clientY: 0, target },
				stopPropagation() {},
				preventDefault() {}
			} as unknown as React.PointerEvent
			const pointer = (type: string) =>
				act(() => {
					window.dispatchEvent(new MouseEvent(type, { clientX: dx, clientY: dy }))
				})
			act(() => startDrag(down, A, { forceStartDrag: true }))
			pointer('pointermove')
			act(during)
			pointer('pointerup')
		},
		async remove(id: ObjectId) {
			act(() => prezillo.selectObject(id))
			await act(() => canvas.handleDelete())
		},
		duplicate(id: ObjectId) {
			act(() => prezillo.selectObject(id))
			act(() => navigation.handleDuplicate())
			return [...prezillo.selectedIds][0]
		},
		async insertImage(x: number, y: number) {
			await act(() => image.insertImage(x, y))
			return inserted!
		},
		resolve: (finalId: string) =>
			act(() =>
				onResolved?.({ payload: { tempId: '@temp', finalId } } as MediaFileResolvedPush)
			),
		/** A peer starts presenting `viewId` */
		present: (viewId: string) =>
			act(() => {
				awareness.getStates().set(PRESENTER, {
					user: { name: 'Bob' },
					presenting: { viewId, viewIndex: 0, step: 0, isOwner: false, startedAt: 1 }
				})
				awareness.emit('change', [{ added: [PRESENTER], updated: [], removed: [] }, 'peer'])
			}),
		change: (stepId: string, id: ObjectId) => getEntries(doc, stepId).changes.get(id)?.set,
		effects: (stepId: string, id: ObjectId) =>
			(getEntries(doc, stepId).effects.get(id) ?? []).map(({ effect }) => effect)
	}
}

it('records a move in the step and leaves the slide alone', () => {
	const { app, doc, A, s1, select, move, change } = load()
	select(s1)
	move(A, 500, 300)
	expect(doc.o.get(A)?.xy).toEqual([100, 100])
	expect(change(s1, A)).toEqual({ xy: [500, 300] })
	expect(app().doc.o.get(A)?.xy).toEqual([500, 300])
	expect(app().objects?.[A]).toMatchObject({ xy: [500, 300] })
	expect(app().baseDoc.o.get(A)?.xy).toEqual([100, 100])
})

describe('a drag to a place outside the slide', () => {
	const places: Array<[string, number, number]> = [
		['off all slides', -3000, 0],
		['onto the next slide', 0, 1200]
	]

	it.each(places)('is a movement at a step: %s', (_where, dx, dy) => {
		const { doc, V1, A, s1, s2, select, move, drag, change } = load()
		select(s2)
		move(A, 700, 300)
		select(s1)
		drag(dx, dy)
		expect(doc.o.get(A)).toMatchObject({ vi: V1, xy: [100, 100] })
		expect(change(s1, A)).toEqual({ xy: [100 + dx, 100 + dy] })
		expect(change(s2, A)).toEqual({ xy: [700, 300] })
	})

	it.each(places)('takes the object off the slide otherwise: %s', (_where, dx, dy) => {
		const { doc, V1, V2, A, drag } = load()
		drag(dx, dy)
		expect(doc.o.get(A)?.vi).toBe(dy ? V2 : undefined)
		expect(doc.o.get(A)?.vi).not.toBe(V1)
	})

	it('takes it off the slide when a peer deletes the step during the drag', () => {
		const { yDoc, doc, V2, A, s1, select, drag } = load()
		select(s1)
		drag(0, 1200, () => deleteStep(yDoc, doc, s1))
		expect(doc.o.get(A)?.vi).toBe(V2)
	})
})

it('deletes from the slide, not in the step', async () => {
	const { app, doc, A, INST, s1, select, move, remove, change } = load()
	select(s1)
	move(A, 500, 300)
	await remove(A)
	expect(doc.o.has(A)).toBe(false)
	expect(change(s1, A)).toBeUndefined()
	// An instance is hidden instead
	await remove(INST)
	expect(doc.o.get(INST)?.hid).toBe(true)
	expect(change(s1, INST)).toBeUndefined()
	expect(app().activeStepId).toBe(s1)
})

it('duplicates an object as it looks at the step, with a fade-in only', () => {
	const { doc, A, s1, select, move, duplicate, change, effects } = load()
	select(s1)
	move(A, 500, 300)
	const copy = duplicate(A)
	expect(copy).not.toBe(A)
	expect(doc.o.get(copy)?.xy).toEqual([520, 320])
	expect(change(s1, copy)).toBeUndefined()
	expect(effects(s1, copy)).toEqual([{ e: 'fade', m: 'in' }])
})

describe('returns to the slide', () => {
	type Loaded = ReturnType<typeof load>
	it.each<[string, (deck: Loaded) => void, (deck: Loaded) => void]>([
		[
			'on another slide',
			({ app, V2 }) => app().setActiveViewId(V2),
			({ app, V1 }) => app().setActiveViewId(V1)
		],
		[
			'when a template is selected',
			({ app, TPL }) => app().selectTemplate(TPL),
			({ app }) => app().clearTemplateSelection()
		],
		[
			'when the show starts',
			({ app }) => app().startPresenting(),
			({ app }) => app().stopPresenting()
		],
		['when a peer deletes the step', ({ yDoc, doc, s1 }) => deleteStep(yDoc, doc, s1), () => {}]
	])('%s, and stays there', (_when, leave, comeBack) => {
		const deck = load()
		deck.select(deck.s1)
		expect(deck.app().activeStepId).toBe(deck.s1)
		act(() => leave(deck))
		expect(deck.app().activeStepId).toBeNull()
		expect(deck.app().doc).toBe(deck.app().baseDoc)
		act(() => comeBack(deck))
		expect(deck.app().activeStepId).toBeNull()
	})

	it('when following a presenter who is on the same slide', () => {
		const { app, V1, s1, select, present } = load()
		present(V1)
		select(s1)
		expect(app().activeStepId).toBe(s1)
		act(() => app().followPresenter(PRESENTER))
		expect(app().activeStepId).toBeNull()
		expect(app().activeViewId).toBe(V1)
	})

	it('but not when an object of the slide is selected', () => {
		const { app, A, s1, select } = load()
		select(s1)
		act(() => app().selectObject(A))
		expect(app().activeStepId).toBe(s1)
	})
})

it('does not select a step of another slide', () => {
	const { app, yDoc, doc, V2, select } = load()
	const other = createStep(yDoc, doc, V2)
	select(other)
	expect(app().activeStepId).toBeNull()
})

it('undoes the edits of a step after another one is selected', () => {
	const { app, doc, A, s1, s2, select, move, change } = load()
	select(s1)
	move(A, 500, 300)
	select(s2)
	move(A, 700, 300)
	expect(change(s2, A)).toEqual({ xy: [700, 300] })
	select(null)
	act(() => app().undo())
	expect(change(s2, A)).toBeUndefined()
	expect(change(s1, A)).toEqual({ xy: [500, 300] })
	act(() => app().undo())
	expect(change(s1, A)).toBeUndefined()
	act(() => app().redo())
	expect(change(s1, A)).toEqual({ xy: [500, 300] })
	expect(doc.o.get(A)?.xy).toEqual([100, 100])
})

describe('an image inserted at a step', () => {
	it('goes on the slide, with a fade-in, and gets its final file id', async () => {
		const { app, doc, V1, s1, select, insertImage, resolve, effects, change } = load()
		select(s1)
		const id = await insertImage(960, 540)
		expect(doc.o.get(id)).toMatchObject({ vi: V1, xy: [910, 515], fid: '@temp' })
		expect(effects(s1, id)).toEqual([{ e: 'fade', m: 'in' }])
		expect(app().activeStepId).toBe(s1)

		// The upload can end when the step is no longer selected
		select(null)
		resolve('final')
		expect(doc.o.get(id)).toMatchObject({ fid: 'final' })
		expect(change(s1, id)).toBeUndefined()

		// One undo step: the insert and its final id
		act(() => app().undo())
		expect(doc.o.has(id)).toBe(false)
		expect(effects(s1, id)).toEqual([])
	})

	it('keeps the file id when it is resolved while the step is selected', async () => {
		const { app, yDoc, doc, s1, select, insertImage, resolve } = load()
		select(s1)
		const id = await insertImage(960, 540)
		act(() => {
			app().edit(() => updateObject(yDoc, app().doc, id, { x: 0 }))
		})
		resolve('final')
		// It first appears at the step, so the move is one of the slide
		expect(doc.o.get(id)).toMatchObject({ fid: 'final', xy: [0, 515] })
		expect(app().doc.o.get(id)).toMatchObject({ fid: 'final', xy: [0, 515] })
	})
})

// vim: ts=4
