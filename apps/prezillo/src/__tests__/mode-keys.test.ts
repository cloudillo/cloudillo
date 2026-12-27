// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Keys in a canvas mode, and the threshold that tells a drag from a click. */

import type * as React from 'react'
import { act, createElement as h } from 'react'
import { createRoot, type Root } from 'react-dom/client'

import { toObjectId } from '../crdt'
import {
	type UseCanvasEventHandlersOptions,
	useCanvasEventHandlers
} from '../hooks/useCanvasEventHandlers'
import { onceDragged } from '../hooks/useObjectDrag'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

const ID = toObjectId('R1')

describe('keys in a canvas mode', () => {
	const mode = { kind: 'pivot' as const, id: ID, onDone: jest.fn(), onCancel: jest.fn() }
	const handleDuplicate = jest.fn()
	const toggleTextFormat = jest.fn()
	const edit = jest.fn()
	const clearSelection = jest.fn()
	let root: Root
	let host: HTMLElement

	function Harness() {
		const prezillo = { selectedIds: new Set([ID]), edit, clearSelection }
		const { handleKeyDown } = useCanvasEventHandlers({
			prezillo,
			mode,
			handleDuplicate,
			toggleTextFormat,
			canvasObjects: [],
			viewObjects: [],
			isReadOnly: false,
			justFinishedInteractionRef: { current: false },
			objectMenuRef: { current: null }
		} as unknown as UseCanvasEventHandlersOptions)
		// Stands in for the window listener
		return h(
			'div',
			{ onKeyDown: (evt: React.KeyboardEvent) => handleKeyDown(evt.nativeEvent) },
			h('svg'),
			h('button', { className: 'outside' }),
			h('div', { 'data-property-bar': '' }, h('button'))
		)
	}

	beforeEach(() => {
		jest.clearAllMocks()
		host = document.body.appendChild(document.createElement('div'))
		root = createRoot(host)
		act(() => root.render(h(Harness)))
	})
	afterEach(() => {
		act(() => root.unmount())
		host.remove()
	})

	/** Returns whether the key was handled, i.e. its default prevented */
	function press(key: string, init: KeyboardEventInit = {}, target = 'svg') {
		const evt = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
		act(() => {
			host.querySelector(target)?.dispatchEvent(evt)
		})
		return evt.defaultPrevented
	}

	it('cancels with Escape and keeps the selection', () => {
		expect(press('Escape')).toBe(true)
		expect(mode.onCancel).toHaveBeenCalledTimes(1)
		expect(mode.onDone).not.toHaveBeenCalled()
		expect(clearSelection).not.toHaveBeenCalled()
	})

	it('finishes with Enter, also from a button outside the bar', () => {
		press('Enter')
		press('Enter', {}, 'button.outside')
		expect(mode.onDone).toHaveBeenCalledTimes(2)
	})

	it('ignores the repeats of a held Enter', () => {
		expect(press('Enter', { repeat: true })).toBe(true)
		expect(mode.onDone).not.toHaveBeenCalled()
	})

	it('leaves Enter to the buttons of the bar', () => {
		expect(press('Enter', {}, '[data-property-bar] button')).toBe(false)
		expect(mode.onDone).not.toHaveBeenCalled()
	})

	it.each([
		['ArrowLeft', {}],
		['ArrowUp', { shiftKey: true }],
		['Delete', {}],
		['Backspace', {}],
		['d', { ctrlKey: true }],
		['b', { ctrlKey: true }]
	])('swallows %s %j', (key, init) => {
		expect(press(key, init)).toBe(true)
		expect(edit).not.toHaveBeenCalled()
		expect(handleDuplicate).not.toHaveBeenCalled()
		expect(toggleTextFormat).not.toHaveBeenCalled()
	})
})

describe('onceDragged', () => {
	// jsdom's PointerEvent may be missing; the listener only reads these fields
	function fire(type: string, clientX: number, pointerId = 1) {
		window.dispatchEvent(Object.assign(new MouseEvent(type, { clientX }), { pointerId }))
	}
	const start = { clientX: 0, clientY: 0, pointerId: 1 }

	it('does nothing for a click', () => {
		const onDrag = jest.fn()
		onceDragged(start, onDrag)
		fire('pointermove', 3)
		fire('pointermove', 50, 2)
		fire('pointerup', 3)
		fire('pointermove', 50)
		expect(onDrag).not.toHaveBeenCalled()
	})

	it('runs once for a drag', () => {
		const onDrag = jest.fn()
		onceDragged(start, onDrag)
		fire('pointermove', 4)
		fire('pointermove', 50)
		expect(onDrag).toHaveBeenCalledTimes(1)
	})
})

// vim: ts=4
