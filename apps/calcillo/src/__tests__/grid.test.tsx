/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The real `Grid` on a real session: a peer's row edits must move the selection with its data at
// once, before the batched session notification. Only the canvas is faked

import '../i18n'

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'
import * as Y from 'yjs'

import { insertRows } from '../crdt/mutations'
import { Grid, type GridHandle } from '../grid/Grid'
import { currentRange, type Selection } from '../grid/selection'
import { openSheet } from './helpers'

// what jsdom lacks
globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
}
window.matchMedia ??= () =>
	({
		matches: false,
		addEventListener() {},
		removeEventListener() {}
	}) as unknown as MediaQueryList
const context = new Proxy({} as Record<string | symbol, unknown>, {
	get: (o, k) => (k in o ? o[k] : k === 'measureText' ? () => ({ width: 10 }) : () => {})
})
HTMLCanvasElement.prototype.getContext = (() => context) as never

afterEach(cleanup)

/** A mounted grid with one letter per row in column A, A3 selected */
function open() {
	const pending: (() => void)[] = []
	const t = openSheet({
		schedule: (fn) => {
			pending.push(fn)
			return () => {}
		}
	})
	for (const [r, v] of ['a', 'b', 'c', 'd', 'e'].entries()) t.put(r, 0, v)
	for (const fn of pending.splice(0)) fn()

	const onSelect: Selection[] = []
	const ref = React.createRef<GridHandle>()
	const grid = (themeKey: string) => (
		<Grid
			ref={ref}
			session={t.s}
			sheetId={t.sheet}
			themeKey={themeKey}
			onSelect={(sel) => onSelect.push(sel)}
		/>
	)
	const { rerender } = render(grid(''))
	act(() => ref.current?.select(t.sheet, { r0: 2, c0: 0, r1: 2, c1: 0 }))
	onSelect.length = 0

	const other = new Y.Doc()
	Y.applyUpdate(other, Y.encodeStateAsUpdate(t.yDoc))
	return {
		...t,
		pending,
		setTheme: (themeKey: string) => rerender(grid(themeKey)),
		/** The rows of the selections reported since the start */
		rows: () => onSelect.map((sel) => currentRange(sel).r0),
		/** An edit made in another client's document arrives */
		peer: (edit: (doc: Y.Doc) => void) => {
			edit(other)
			act(() => Y.applyUpdate(t.yDoc, Y.encodeStateAsUpdate(other), 'peer'))
		},
		press: (key: string) =>
			fireEvent.keyDown(screen.getByRole('application', { name: 'Spreadsheet' }), { key }),
		column: (n: number) =>
			Array.from({ length: n }, (_, r) => {
				const { row, col } = t.ids(r, 0)
				const input = t.s.input(t.sheet, row, col)
				return input && 'v' in input ? input.v : null
			})
	}
}

it("a peer's row insert moves the selection at once, and Delete clears the same data", () => {
	const t = open()
	t.peer((doc) => insertRows(doc, t.sheet, 1, 1))
	expect(t.pending).not.toHaveLength(0) // the session has not told anybody yet
	expect(t.rows()).toEqual([3])
	t.press('Delete')
	expect(t.column(6)).toEqual(['a', null, 'b', null, 'd', 'e'])
})

it('a local insert keeps the ranks', () => {
	const t = open()
	act(() => {
		insertRows(t.yDoc, t.sheet, 1, 1)
	})
	expect(t.rows()).toEqual([])
	t.press('Delete') // what is now on the third row
	expect(t.column(6)).toEqual(['a', null, null, 'c', 'd', 'e'])
})

it('reads the theme again only when the theme key changes', () => {
	const t = open()
	// Hand-rolled: the `jest` global is not injected in ESM mode
	const real = window.getComputedStyle
	let reads = 0
	window.getComputedStyle = (...args) => {
		reads++
		return real.apply(window, args)
	}
	try {
		t.setTheme('')
		expect(reads).toBe(0)
		t.setTheme('glass:true')
		expect(reads).toBeGreaterThan(0)
	} finally {
		window.getComputedStyle = real
	}
})

// vim: ts=4
