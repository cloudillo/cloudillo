// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** What the canvas shows of the selected step: when it has a path, and what its handles write */

import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { SvgCanvas } from 'react-svg-canvas'
import * as Y from 'yjs'

import { StepCanvasLayer, type StepCanvasLayerProps } from '../components/StepCanvasLayer'
import {
	cameraKey,
	changeKey,
	getOrCreateDocument,
	type PrezilloObject,
	type StoredCamera,
	type StoredChange,
	type StoredObject,
	toObjectId,
	toViewId,
	type ViewNode
} from '../crdt'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

const VIEW: ViewNode = { id: toViewId('V1'), name: 'One', x: 0, y: 0, width: 1000, height: 500 }
const A = toObjectId('A')
const CHANGE = changeKey('s2', A)
const CAMERA = cameraKey('s2')

let cleanUp = () => {}
beforeEach(() => {
	// jsdom has no pointer capture
	Element.prototype.setPointerCapture ??= () => {}
})
afterEach(() => cleanUp())

interface Options {
	/** Where the 2nd step, which is selected, moves the object */
	to?: [number, number]
	camera?: StoredCamera
	/** The object is not in the document */
	missing?: boolean
	motionEnabled?: boolean
	/** The object has a badge */
	badge?: boolean
	selectedIds?: StepCanvasLayerProps['selectedIds']
}

/** A is 100 × 40 with its pivot at a quarter of the width; the 1st step moves it to [100, 100] */
function setup({
	to = [300, 100],
	camera,
	missing,
	motionEnabled = true,
	badge,
	selectedIds = new Set()
}: Options = {}) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, false)
	doc.v.set(VIEW.id, { name: 'One', width: VIEW.width, height: VIEW.height })
	doc.vo.push([VIEW.id])
	if (!missing) {
		const record = { t: 'R', vi: VIEW.id, xy: [0, 0], wh: [100, 40], pv: [0.25, 0.5] }
		doc.o.set(A, record as unknown as StoredObject)
		doc.r.push([[0, A]])
	}
	doc.sp.set('s1', { v: VIEW.id, k: 0 })
	doc.sp.set('s2', { v: VIEW.id, k: 1 })
	doc.se.set(changeKey('s1', A), { set: { xy: [100, 100] } })
	const change: StoredChange = { set: { xy: to }, d: 900 }
	doc.se.set(CHANGE, change)
	if (camera) doc.se.set(CAMERA, camera)
	const before = doc.se.toJSON()

	const onHandleDragEnd = jest.fn()
	const onSelectObject = jest.fn()
	const onToolStart = jest.fn()
	const object = { id: A, x: to[0], y: to[1], width: 100, height: 40 } as PrezilloObject
	const fade = { key: 's2/A/aaaa', effect: { e: 'fade', m: 'in' } as const }
	const prezillo = {
		yDoc,
		baseDoc: doc,
		activeStepId: 's2',
		edit: (fn: () => void) => fn(),
		nudgeKey: () => Symbol()
	} as unknown as StepCanvasLayerProps['prezillo']
	const host = document.body.appendChild(document.createElement('div'))
	const root = createRoot(host)
	act(() =>
		root.render(
			<SvgCanvas
				onToolStart={onToolStart}
				fixed={
					<StepCanvasLayer
						prezillo={prezillo}
						view={VIEW}
						stepEditing={{
							activeStepNumber: 2,
							stepObjects: badge ? [object] : [],
							stepCamera: camera,
							stepChanges: new Map([[A as string, change]]),
							stepEffects: new Map([[A as string, [fade]]])
						}}
						temp={null}
						selected={{ id: A, pivotX: 0.25, pivotY: 0.5 }}
						selectionBounds={{ x: to[0], y: to[1], width: 100, height: 40 }}
						selectedIds={selectedIds}
						badgesInteractive
						cameraEditable
						motionEnabled={motionEnabled}
						coarsePointer={false}
						onHandleDragEnd={onHandleDragEnd}
						onHandleClick={() => {}}
						onSelectObject={onSelectObject}
					/>
				}
			/>
		)
	)
	cleanUp = () => {
		act(() => root.unmount())
		host.remove()
	}
	return {
		...{ doc, before, onHandleDragEnd, onSelectObject, onToolStart },
		canvas: () => host.querySelector('svg')!,
		star: () => host.querySelector('.canvas-step-badge'),
		path: () => host.querySelector('.canvas-motion-path')?.getAttribute('d'),
		bend: () => host.querySelector('.canvas-motion .canvas-handle-hit')!,
		grip: () => host.querySelector('.canvas-camera-grip')!
	}
}

const pointer = (target: EventTarget, type: string, clientX: number, clientY: number) =>
	act(() => {
		const event = new MouseEvent(type, { clientX, clientY, bubbles: true })
		target.dispatchEvent(Object.assign(event, { pointerId: 1 }))
	})

/** `end` is the event that ends it */
function drag(target: Element, dx: number, dy: number, end = 'pointerup') {
	pointer(target, 'pointerdown', 100, 100)
	pointer(window, 'pointermove', 100 + dx / 2, 100 + dy / 2)
	pointer(window, 'pointermove', 100 + dx, 100 + dy)
	pointer(window, end, 100 + dx, 100 + dy)
}

it('draws the path of the pivot from where the step before left it', () => {
	expect(setup().path()).toBe('M125 120Q225 120 325 120')
})

it.each<[string, Options]>([
	['a move by a rounding error', { to: [100.3, 100.3] }],
	['an object that is missing before the step', { missing: true }],
	['a canvas that is in another mode', { motionEnabled: false }]
])('draws no path for %s', (_name, options) => {
	expect(setup(options).path()).toBeUndefined()
})

it('writes the bend to the change', () => {
	const { doc, bend, onHandleDragEnd } = setup()
	drag(bend(), 10, -20)
	expect(doc.se.get(CHANGE)).toEqual({ set: { xy: [300, 100] }, d: 900, p: [20, -40] })
	expect(onHandleDragEnd).toHaveBeenCalledTimes(1)
})

it('writes the place of the camera, and keeps its timing', () => {
	const { doc, grip, onHandleDragEnd } = setup({ camera: { c: [500, 250], z: 2, d: 700 } })
	drag(grip(), 30, -20)
	expect(doc.se.get(CAMERA)).toEqual({ c: [530, 230], z: 2, d: 700 })
	expect(onHandleDragEnd).toHaveBeenCalledTimes(1)
})

it('writes nothing for a cancelled drag, but tells that it ended', () => {
	const { doc, before, bend, grip, onHandleDragEnd } = setup({ camera: { c: [500, 250], z: 2 } })
	drag(bend(), 10, -20, 'pointercancel')
	drag(grip(), 30, -20, 'pointercancel')
	expect(doc.se.toJSON()).toEqual(before)
	expect(onHandleDragEnd).toHaveBeenCalledTimes(2)
})

/** A press of the left mouse button */
const press = (target: Element) =>
	act(() => {
		const event = new MouseEvent('pointerdown', { button: 0, buttons: 1, bubbles: true })
		target.dispatchEvent(Object.assign(event, { pointerId: 1, pointerType: 'mouse' }))
	})

it('has a star that names the animation and selects the object', () => {
	const { star, canvas, onSelectObject, onToolStart } = setup({ badge: true })
	expect(star()?.querySelector('title')?.textContent).toBe('Change, Fade in')
	press(star()!)
	expect(onToolStart).not.toHaveBeenCalled()
	act(() => {
		star()!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
	})
	expect(onSelectObject).toHaveBeenCalledTimes(1)
	expect(onSelectObject).toHaveBeenCalledWith(expect.anything(), A)
	// The canvas itself does get a press
	press(canvas())
	expect(onToolStart).toHaveBeenCalledTimes(1)
})

it('has no star on a selected object', () => {
	expect(setup({ badge: true, selectedIds: new Set([A]) }).star()).toBeNull()
})

// vim: ts=4
