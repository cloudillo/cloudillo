// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** What edits the camera and the movement of a step: the handles on the canvas, buttons and fields */

import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { SvgCanvas } from 'react-svg-canvas'
import * as Y from 'yjs'

import { CameraFrame } from '../components/handles/CameraFrame'
import { MotionPathHandle } from '../components/handles/MotionPathHandle'
import { CameraSection } from '../components/PropertiesPanel/ViewPropertiesPanel'
import { StepBadges } from '../components/StepBadges'
import { CameraMenu, type CameraMenuProps } from '../components/StepStrip'
import {
	cameraKey,
	getOrCreateDocument,
	type PrezilloObject,
	type StoredCamera,
	setCamera,
	toObjectId,
	toViewId,
	type ViewNode
} from '../crdt'
import { EditProvider } from '../hooks/useEdit'
import type { TempObjectState } from '../hooks/useObjectDrag'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

const VIEW: ViewNode = { id: toViewId('V1'), name: 'One', x: 0, y: 0, width: 1000, height: 500 }

let cleanUp = () => {}
beforeEach(() => {
	// jsdom has no pointer capture
	Element.prototype.setPointerCapture ??= () => {}
})
afterEach(() => {
	cleanUp()
	jest.restoreAllMocks()
})

function mount(element: React.ReactNode) {
	const host = document.body.appendChild(document.createElement('div'))
	const root = createRoot(host)
	const render = (next: React.ReactNode) => act(() => root.render(next))
	render(element)
	cleanUp = () => {
		act(() => root.unmount())
		host.remove()
	}
	return { host, render }
}

/** In the fixed layer of a canvas, where one pixel is one canvas unit */
const mountFixed = (element: React.ReactNode) => mount(<SvgCanvas fixed={element} />).host

const pointer = (target: EventTarget, type: string, clientX: number, clientY: number, button = 0) =>
	act(() => {
		const event = new MouseEvent(type, { clientX, clientY, button, bubbles: true })
		target.dispatchEvent(Object.assign(event, { pointerId: 1 }))
	})

interface DragOptions {
	/** The event that ends it */
	end?: string
	button?: number
}

function drag(
	target: Element,
	dx: number,
	dy: number,
	{ end = 'pointerup', button }: DragOptions = {}
) {
	pointer(target, 'pointerdown', 100, 100, button)
	pointer(window, 'pointermove', 100 + dx / 2, 100 + dy / 2)
	pointer(window, 'pointermove', 100 + dx, 100 + dy)
	pointer(window, end, 100 + dx, 100 + dy)
}

/** Whether the key was consumed */
function press(target: Element, key: string, init: KeyboardEventInit = {}) {
	const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
	act(() => {
		target.dispatchEvent(event)
	})
	return event.defaultPrevented
}

describe('MotionPathHandle', () => {
	function setup(bend?: [number, number]) {
		const onDragEnd = jest.fn()
		const onChange = jest.fn()
		const host = mountFixed(
			<MotionPathHandle
				from={[0, 0]}
				to={[200, 0]}
				bend={bend}
				coarsePointer={false}
				onDragEnd={onDragEnd}
				onChange={onChange}
			/>
		)
		return { handle: host.querySelector('.canvas-handle-hit')!, host, onDragEnd, onChange }
	}

	it('shows the bend during the drag, and straight as no bend', () => {
		const { handle, host, onDragEnd } = setup([10, 20])
		pointer(handle, 'pointerdown', 0, 0)
		pointer(window, 'pointermove', 5, 0)
		pointer(window, 'pointermove', -5, -10)
		expect(host.querySelector('.canvas-motion-path')!.getAttribute('d')).toBe(
			'M0 0Q100 0 200 0'
		)
		pointer(window, 'pointerup', -5, -10)
		expect(onDragEnd.mock.calls).toEqual([[{ p: undefined }]])
	})

	it('writes nothing for a cancelled drag, a click or another button', () => {
		const { handle, onDragEnd, onChange } = setup()
		drag(handle, 20, 20, { end: 'pointercancel' })
		expect(onDragEnd.mock.calls).toEqual([[null]])
		drag(handle, 1, 1)
		drag(handle, 20, 20, { button: 2 })
		expect(onDragEnd).toHaveBeenCalledTimes(1)
		expect(onChange).not.toHaveBeenCalled()
	})

	it('bends by arrow keys, faster with Shift', () => {
		const { handle, onChange } = setup([10, 20])
		expect(press(handle, 'ArrowRight')).toBe(true)
		press(handle, 'ArrowUp', { shiftKey: true, repeat: true })
		press(handle, 'ArrowUp', { ctrlKey: true })
		expect(onChange.mock.calls).toEqual([
			[[12, 20], false],
			[[10, 0], true]
		])
	})

	it('straightens by Delete and a double click', () => {
		const { handle, onChange } = setup([10, 20])
		expect(press(handle, 'Delete')).toBe(true)
		act(() => {
			handle.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }))
		})
		expect(onChange.mock.calls).toEqual([
			[undefined, false],
			[undefined, false]
		])
	})

	it('consumes Delete on a straight path, but writes nothing', () => {
		const { handle, onChange } = setup()
		expect(press(handle, 'Delete')).toBe(true)
		expect(press(handle, 'a')).toBe(false)
		expect(onChange).not.toHaveBeenCalled()
	})
})

describe('CameraFrame', () => {
	/** The frame is 500 × 250 around [500, 250] */
	function setup(editable = true) {
		const onDragEnd = jest.fn()
		const onKeyChange = jest.fn()
		const host = mountFixed(
			<CameraFrame
				view={VIEW}
				camera={{ c: [500, 250], z: 2 }}
				previous={undefined}
				editable={editable}
				coarsePointer={false}
				onDragEnd={onDragEnd}
				onKeyChange={onKeyChange}
			/>
		)
		return {
			grip: host.querySelector('.canvas-camera-grip')!,
			corners: host.querySelectorAll('.canvas-handle-hit'),
			onDragEnd,
			onKeyChange
		}
	}

	it('resizes by a corner, the opposite one stays', () => {
		const { corners, onDragEnd } = setup()
		// The third one is at the bottom right
		drag(corners[2], 500, 250)
		const { c, z } = onDragEnd.mock.calls[0][0]
		expect(z).toBeCloseTo(1)
		expect(c[0]).toBeCloseTo(750)
		expect(c[1]).toBeCloseTo(375)
	})

	it('moves by arrow keys and resizes by plus and minus', () => {
		const { grip, onKeyChange } = setup()
		press(grip, 'ArrowLeft')
		press(grip, 'ArrowDown', { shiftKey: true, repeat: true })
		press(grip, '+')
		press(grip, '-')
		expect(onKeyChange.mock.calls).toEqual([
			[{ c: [499, 250], z: 2 }, false],
			[{ c: [500, 260], z: 2 }, true],
			[{ c: [500, 250], z: expect.closeTo(2 / 1.1) }, false],
			[{ c: [500, 250], z: expect.closeTo(2.2) }, false]
		])
	})

	it('consumes Delete, which would delete the selected objects', () => {
		const { grip, onKeyChange } = setup()
		expect(press(grip, 'Delete')).toBe(true)
		expect(press(grip, 'Backspace')).toBe(true)
		expect(onKeyChange).not.toHaveBeenCalled()
	})

	it('has nothing to grab if it is not editable', () => {
		const { grip, corners } = setup(false)
		expect(grip).toBeNull()
		expect(corners).toHaveLength(0)
	})
})

/** Steps s1 and s2 on the slide */
function loadSteps(cameras: Record<string, StoredCamera> = {}) {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, false)
	doc.sp.set('s1', { v: VIEW.id, k: 0 })
	doc.sp.set('s2', { v: VIEW.id, k: 1 })
	for (const [stepId, camera] of Object.entries(cameras)) setCamera(yDoc, doc, stepId, camera)
	const camera = () => doc.se.get(cameraKey('s2')) as StoredCamera | undefined
	return { yDoc, doc, camera }
}

describe('CameraMenu', () => {
	const box = (id: string, x: number, pinned = false) =>
		({
			...{ id, type: 'rect', x, y: 200, width: 100, height: 50 },
			...{ rotation: 0, pivotX: 0.5, pivotY: 0.5, pinned }
		}) as unknown as PrezilloObject

	/** With the menu open */
	async function setup(
		cameras: Record<string, StoredCamera> = {},
		selection: PrezilloObject[] = []
	) {
		const { yDoc, doc, camera } = loadSteps(cameras)
		const prezillo = {
			yDoc,
			baseDoc: doc,
			edit: (fn: () => void) => fn()
		} as unknown as CameraMenuProps['prezillo']
		const onOpenOptions = jest.fn()
		const { host } = mount(
			<CameraMenu
				prezillo={prezillo}
				view={VIEW}
				stepId="s2"
				stepNumber={2}
				camera={camera()}
				selection={selection}
				onOpenOptions={onOpenOptions}
			/>
		)
		/** `Button` runs its handler after a short animation */
		const click = (button: HTMLButtonElement) =>
			act(async () => {
				button.click()
				await new Promise((resolve) => setTimeout(resolve, 300))
			})
		await click(host.querySelector('button')!)
		const items = [...document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
		/** The label is the first text, a description may follow in an element */
		const labels = items.map(
			(el) => el.querySelector('.c-menu-item-label')?.firstChild?.textContent
		)
		const item = (label: string) => items[labels.indexOf(label)]
		return { camera, labels, item, onOpenOptions, pick: (label: string) => click(item(label)) }
	}

	it('offers only what makes sense without a camera', async () => {
		expect((await setup()).labels).toEqual(['Add camera', 'Frame selection'])
	})

	it('offers its options and removal with a camera', async () => {
		const { labels, pick, onOpenOptions } = await setup({ s2: { c: [1, 2], z: 2 } })
		expect(labels).toEqual(['Frame selection', 'Full view', 'Camera options', 'Remove camera'])
		await pick('Camera options')
		expect(onOpenOptions).toHaveBeenCalledTimes(1)
	})

	it('can zoom back out after the camera of an earlier step', async () => {
		const { labels, pick, camera } = await setup({ s1: { c: [1, 2], z: 2 } })
		expect(labels).toEqual(['Add camera', 'Frame selection', 'Full view'])
		await pick('Full view')
		expect(camera()).toEqual({ c: [500, 250], z: 1 })
	})

	it('adds a camera a bit closer than the one before', async () => {
		const { camera, pick } = await setup({ s1: { c: [300, 200], z: 2, r: 5, d: 900 } })
		await pick('Add camera')
		expect(camera()).toEqual({ c: [300, 200], z: 2.5, r: 5 })
	})

	it('frames the selection without pinned objects, upright, and keeps the timing', async () => {
		const selection = [box('A', 100), box('B', 300), box('PIN', 900, true)]
		const { camera, pick } = await setup(
			{ s2: { c: [1, 2], z: 5, r: 30, at: 100, d: 900 } },
			selection
		)
		await pick('Frame selection')
		// 100 to 400, with a margin of 10% on both sides
		expect(camera()).toEqual({
			...{ c: [250, 225], z: expect.closeTo(1000 / 360) },
			...{ at: 100, d: 900 }
		})
	})

	it('has nothing to frame if only pinned objects are selected, and says why', async () => {
		const frame = (await setup({}, [box('PIN', 0, true)])).item('Frame selection')
		expect(frame.disabled).toBe(true)
		expect(frame.textContent).toContain('Select an object that is not pinned')
	})
})

describe('CameraSection', () => {
	function setup(cameras: Record<string, StoredCamera>) {
		const { yDoc, doc, camera } = loadSteps(cameras)
		const onPlayStep = jest.fn()
		const { host } = mount(
			<EditProvider value={(fn) => fn()}>
				<CameraSection doc={doc} yDoc={yDoc} stepId="s2" onPlayStep={onPlayStep} />
			</EditProvider>
		)
		/** Types into a field: zoom, rotation, start, duration */
		const type = (index: number, value: string) => {
			const input = host.querySelectorAll('input')[index]
			act(() => input.focus())
			act(() => {
				const { set } = Object.getOwnPropertyDescriptor(
					HTMLInputElement.prototype,
					'value'
				)!
				set!.call(input, value)
				input.dispatchEvent(new Event('input', { bubbles: true }))
			})
			act(() => input.blur())
		}
		return { camera, type, onPlayStep }
	}

	it('plays the step after a timing change', () => {
		const { camera, type, onPlayStep } = setup({ s2: { c: [1, 2], z: 2 } })
		type(2, '0.5')
		expect(camera()).toEqual({ c: [1, 2], z: 2, at: 500 })
		expect(onPlayStep).toHaveBeenCalledWith('s2')
	})

	it('writes zoom and rotation, without playing', () => {
		const { camera, type, onPlayStep } = setup({ s2: { c: [1, 2], z: 2, d: 900 } })
		type(0, '150')
		expect(camera()).toEqual({ c: [1, 2], z: 1.5, d: 900 })
		type(1, '30')
		expect(camera()).toEqual({ c: [1, 2], z: 1.5, r: 30, d: 900 })
		type(1, '0')
		expect(camera()).toEqual({ c: [1, 2], z: 1.5, d: 900 })
		expect(onPlayStep).not.toHaveBeenCalled()
	})
})

describe('StepBadges', () => {
	const A = toObjectId('A')
	const B = toObjectId('B')
	const object = (id: string, rotation: number) =>
		({
			...{ id, x: 100, y: 100, width: 40, height: 20 },
			...{ rotation, pivotX: 0.5, pivotY: 0.5 }
		}) as unknown as PrezilloObject
	const centres = (temp: TempObjectState | null) =>
		[
			...mountFixed(
				<StepBadges
					objects={[object(A, 0), object(B, 90)]}
					changes={undefined}
					effects={undefined}
					selectedIds={new Set()}
					temp={temp}
					interactive
					coarsePointer={false}
					onSelect={() => {}}
				/>
			).querySelectorAll('.canvas-step-badge > circle:first-of-type')
		].map((circle) => [Number(circle.getAttribute('cx')), Number(circle.getAttribute('cy'))])

	it('has one for each object, at its rotated corner', () => {
		const [a, b, ...others] = centres(null)
		expect(others).toEqual([])
		// 14 px to the right and above the corner
		expect(a).toEqual([154, 86])
		// [140, 100] turned by 90° around [120, 110]
		expect(b[0]).toBeCloseTo(144)
		expect(b[1]).toBeCloseTo(116)
	})

	it('follows a running drag, also of the objects that move along', () => {
		const moved = { x: 200, y: 300, width: 40, height: 20 }
		const temp = { objectId: A, ...moved, stackedObjects: [{ objectId: B, ...moved }] }
		const [a, b] = centres(temp)
		expect(a).toEqual([254, 286])
		expect(b[0]).toBeCloseTo(244)
		expect(b[1]).toBeCloseTo(316)
	})
})

// vim: ts=4
