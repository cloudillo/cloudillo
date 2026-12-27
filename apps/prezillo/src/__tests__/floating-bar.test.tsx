// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Keyboard use of `FloatingPropertyBar`: one Tab stop, which F6 looks for, and the arrow keys.
 * Here and not in canvas-tools, which has no react-dom.
 */

import { FloatingPropertyBar } from '@cloudillo/canvas-tools'
import * as React from 'react'
import { act } from 'react'
import { createPortal } from 'react-dom'
import { createRoot, type Root } from 'react-dom/client'

const globals = globalThis as unknown as Record<string, unknown>
globals.IS_REACT_ACT_ENVIRONMENT = true

const realResizeObserver = globals.ResizeObserver
const BOUNDS = { x: 100, y: 100, width: 50, height: 50 }
let root: Root
let host: HTMLElement
let bubbled: string[]

beforeEach(() => {
	globals.ResizeObserver = class {
		observe() {}
		disconnect() {}
	}
	bubbled = []
	host = document.body.appendChild(document.createElement('div'))
	root = createRoot(host)
})

afterEach(() => {
	act(() => root.unmount())
	host.remove()
	globals.ResizeObserver = realResizeObserver
})

function render(names: string[], disabled?: string) {
	act(() =>
		root.render(
			<div onKeyDown={(evt) => bubbled.push(evt.key)}>
				<FloatingPropertyBar screenBounds={BOUNDS} aria-label="Bar">
					{names.map((name) => (
						<button key={name} id={name} type="button" disabled={name === disabled} />
					))}
					{createPortal(<button id="popover" type="button" />, document.body)}
				</FloatingPropertyBar>
			</div>
		)
	)
}

const button = (id: string) => document.getElementById(id) as HTMLButtonElement
const focus = (id: string) => act(() => button(id).focus())
const tabStops = () =>
	[...host.querySelectorAll('.c-floating-bar > button[tabindex="0"]')].map(({ id }) => id)

/** Presses a key on the focused button and returns the id of the one focused then */
function press(key: string, init: KeyboardEventInit = {}) {
	const evt = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })
	act(() => {
		document.activeElement?.dispatchEvent(evt)
	})
	return document.activeElement?.id
}

it('moves with the arrow keys, Home and End, past disabled buttons', () => {
	render(['a', 'b', 'c', 'd'], 'b')
	expect(tabStops()).toEqual(['a'])
	focus('a')
	expect(press('ArrowRight')).toBe('c')
	expect(tabStops()).toEqual(['c'])
	expect(press('End')).toBe('d')
	expect(press('ArrowRight')).toBe('a')
	expect(press('ArrowLeft')).toBe('d')
	expect(press('Home')).toBe('a')
	// The canvas would nudge the selection
	expect(bubbled).toEqual([])
})

it('leaves other keys and modified ones alone', () => {
	render(['a', 'b'])
	focus('a')
	expect(press('ArrowRight', { ctrlKey: true })).toBe('a')
	expect(press('Enter')).toBe('a')
	expect(bubbled).toEqual(['ArrowRight', 'Enter'])
})

it('keeps one Tab stop when its button goes away', () => {
	render(['a', 'b'])
	focus('b')
	render(['a', 'b', 'c'])
	expect(tabStops()).toEqual(['b'])
	render(['a', 'c'])
	expect(tabStops()).toEqual(['a'])
})

it('ignores a popover portaled out of it', () => {
	render(['a', 'b'])
	focus('b')
	focus('popover')
	expect(press('ArrowRight')).toBe('popover')
	expect(bubbled).toEqual(['ArrowRight'])
	expect(tabStops()).toEqual(['b'])
})

// vim: ts=4
