/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Editing in the `view` embed: the real `EmbedApp` on a real session. The fields of the bus that it
// reads are fakes, and jsdom has no canvas, so nothing is painted

import '../i18n'

import { type EmbedViewLayoutPayload, getAppBus } from '@cloudillo/core'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'
import * as Y from 'yjs'

import { deleteRows } from '../crdt/mutations'
import { EmbedApp } from '../embed/EmbedApp'
import { formatNav } from '../embed/nav'
import { sheetGeometry } from '../layout/sheet-geometry'
import { openSheet } from './helpers'

// what jsdom lacks
Element.prototype.scrollIntoView ??= () => {}
Element.prototype.scrollTo ??= () => {}
globalThis.CSS ??= { escape: (s: string) => s } as unknown as typeof CSS
HTMLCanvasElement.prototype.getContext = () => null

afterEach(cleanup)

type Opened = ReturnType<typeof openSheet>

/** The embed on A1:B3 (`a1` … `b3`) of a sheet with more around it */
function open({ editable = true, interactive = true } = {}) {
	const t = openSheet()
	for (let r = 0; r < 5; r++) {
		for (let c = 0; c < 3; c++) t.put(r, c, `${'abc'[c]}${r + 1}`)
	}
	const nav = (r0: number, c0: number, r1: number, c1: number) => {
		const [a, b] = [t.ids(r0, c0), t.ids(r1, c1)]
		const range = { sheet: t.sheet, r0: a.row, c0: a.col, r1: b.row, c1: b.col }
		return formatNav({ sheetId: t.sheet, range })
	}
	const layout = (on: boolean) => ({ scale: 1, interactive: on }) as EmbedViewLayoutPayload
	let setLayout: (l: EmbedViewLayoutPayload) => void = () => {}
	let setNav: (nav: string | undefined) => void = () => {}
	const values = {
		getState: () => ({ navState: nav(0, 0, 2, 1) }),
		viewLayout: layout(interactive),
		onViewLayout: (cb: typeof setLayout) => {
			setLayout = cb
			return () => {}
		},
		onViewSet: (cb: typeof setNav) => {
			setNav = cb
			return () => {}
		},
		reportView: () => {}
	}
	for (const [key, value] of Object.entries(values)) {
		Object.defineProperty(getAppBus(), key, { value, configurable: true })
	}
	const { container } = render(<EmbedApp session={t.s} darkMode={false} editable={editable} />)
	const before = Y.encodeStateAsUpdate(t.yDoc)
	return {
		...t,
		grid: () => screen.getByRole('application'),
		canvas: container.querySelector('canvas') as HTMLCanvasElement,
		untouched: () => Buffer.compare(before, Y.encodeStateAsUpdate(t.yDoc)) === 0,
		hostInteractive: (on: boolean) => act(() => setLayout(layout(on))),
		hostNav: (...r: Parameters<typeof nav>) => act(() => setNav(nav(...r)))
	}
}

const editor = () => screen.queryByLabelText<HTMLTextAreaElement>('Cell editor')
const type = (text: string) =>
	fireEvent.change(editor() as HTMLElement, { target: { value: text } })
const key = (el: HTMLElement | null, k: string, init = {}) =>
	fireEvent.keyDown(el as HTMLElement, { key: k, ...init })
/** What the screen reader hears: the selected cell and its text */
const spoken = () => document.querySelector('[aria-live="polite"]')?.textContent

/** `fn` runs on another replica, and its changes arrive */
function peer({ yDoc }: Opened, fn: (doc: Y.Doc) => void) {
	const doc = new Y.Doc()
	Y.applyUpdate(doc, Y.encodeStateAsUpdate(yDoc))
	fn(doc)
	act(() => Y.applyUpdate(yDoc, Y.encodeStateAsUpdate(doc, Y.encodeStateVector(yDoc)), 'peer'))
}

describe('keys', () => {
	it('a character opens the editor with it; Enter commits and moves down', () => {
		const t = open()
		act(() => t.grid().focus())
		expect(spoken()).toBe('A1, a1')
		key(t.grid(), 'x')
		expect(editor()?.value).toBe('x')
		type('xy')
		expect(t.untouched()).toBe(true)
		key(editor(), 'Enter')
		expect(editor()).toBeNull()
		expect([t.show(0, 0), t.show(1, 0)]).toEqual(['xy', 'a2'])
		expect(document.activeElement).toBe(t.grid())
		expect(spoken()).toBe('A2, a2')
	})

	it('F2 opens with the current text; Escape writes nothing', () => {
		const t = open()
		key(t.grid(), 'F2')
		expect(editor()?.value).toBe('a1')
		type('other')
		key(editor(), 'Escape')
		expect(editor()).toBeNull()
		expect(t.untouched()).toBe(true)
	})

	it('Delete clears the cell; Ctrl+Z restores it', () => {
		const t = open()
		key(t.grid(), 'Delete')
		expect(t.show(0, 0)).toBe('')
		key(t.grid(), 'z', { ctrlKey: true })
		expect(t.show(0, 0)).toBe('a1')
	})
})

it('two clicks on a cell open the editor', () => {
	const t = open()
	const geom = sheetGeometry(t.s, t.sheet)
	if (!geom) throw new Error('no geometry')
	const at = { clientX: geom.cols.offsetOf(1) + 5, clientY: geom.rows.offsetOf(2) + 5 }
	fireEvent.click(t.canvas, at)
	expect(editor()).toBeNull()
	fireEvent.click(t.canvas, at)
	expect(editor()?.value).toBe('b3')
})

describe('an open edit', () => {
	const edit = () => {
		const t = open()
		key(t.grid(), 'x')
		return t
	}

	it('is committed when the host turns `interactive` off', () => {
		const t = edit()
		t.hostInteractive(false)
		expect(editor()).toBeNull()
		expect(t.show(0, 0)).toBe('x')
	})

	it('is committed when the host sends a new nav, also one without the cell', () => {
		const t = edit()
		t.hostNav(3, 1, 4, 2)
		expect(editor()).toBeNull()
		expect([t.show(0, 0), t.show(3, 1)]).toEqual(['x', 'b4'])
		act(() => t.grid().focus())
		expect(spoken()).toBe('B4, b4')
	})

	it('closes and writes nothing when a peer deletes the row', () => {
		const t = edit()
		peer(t, (doc) => deleteRows(doc, t.sheet, 0, 1))
		expect(editor()).toBeNull()
		expect([t.show(0, 0), t.show(1, 0)]).toEqual(['a2', 'a3'])
		// not just hidden: the next key starts a new one
		key(t.grid(), 'y')
		expect(editor()?.value).toBe('y')
	})
})

it('never edits or writes unless editable', () => {
	const t = open({ editable: false })
	expect(screen.queryByRole('application')).toBeNull()
	const wrap = t.canvas.parentElement as HTMLElement
	for (const k of ['x', 'F2', 'Enter', 'Delete']) key(wrap, k)
	key(wrap, 'z', { ctrlKey: true })
	for (let i = 0; i < 2; i++) fireEvent.click(t.canvas, { clientX: 5, clientY: 5 })
	expect(editor()).toBeNull()
	expect(t.untouched()).toBe(true)
})

// vim: ts=4
