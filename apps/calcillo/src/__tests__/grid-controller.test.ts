/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The pointer controller and the commands on a real session, layout and view; canvas and painting
// are stubs. One screen px is one logical px, and the grid sits at the viewport's origin

import * as Y from 'yjs'

import { ensureWorkbook, getSheet, readSheetOrder } from '../crdt/doc'
import { addSheet, deleteRows, insertRows } from '../crdt/mutations'
import { createCommands } from '../grid/commands'
import type { Draw } from '../grid/draw'
import type { GridProps } from '../grid/Grid'
import { createPointer } from '../grid/pointer'
import { currentRange, initialSelection, type Selection } from '../grid/selection'
import type { GridState } from '../grid/state'
import { createView } from '../grid/view'
import { HEADER_H, HEADER_W } from '../grid/viewport'
import { clearClip } from '../io/clipboard'
import type { ColId, RowId, SheetId } from '../model/ids'
import type { RankRange } from '../model/range'
import { createSheetSession } from '../session/session'

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

const cleanup: (() => void)[] = []
afterEach(() => {
	for (const fn of cleanup.splice(0)) fn()
	clearClip()
	document.body.replaceChildren()
})

function setup(over: Partial<GridProps> = {}) {
	const yDoc = new Y.Doc()
	ensureWorkbook(yDoc, 'en')
	const sheetId = readSheetOrder(yDoc)[0] as SheetId
	const session = createSheetSession(yDoc, {
		locale: 'en',
		schedule: (fn) => {
			fn()
			return () => {}
		}
	})
	const host = document.createElement('div')
	host.tabIndex = 0
	Object.defineProperties(host, { clientWidth: { value: 800 }, clientHeight: { value: 600 } })
	Object.assign(host, {
		setPointerCapture: () => {},
		hasPointerCapture: () => false,
		releasePointerCapture: () => {}
	})
	document.body.append(host)
	const selRef = { current: initialSelection(sheetId) }
	const props: GridProps = { session, sheetId, darkMode: false, ...over }
	const st: GridState = {
		host,
		canvas: document.createElement('canvas'),
		spacer: document.createElement('div'),
		slot: document.createElement('div'),
		live: document.createElement('div'),
		ctx: {
			measureText: (s: string) => ({ width: s.length * 7 })
		} as unknown as CanvasRenderingContext2D,
		session,
		sheetId,
		t: ((k: string) => k) as unknown as GridState['t'],
		props: () => props,
		selRef,
		layout: null,
		zoom: 1,
		width: 800,
		height: 600,
		touchMode: false,
		drag: null,
		disposed: false
	}
	const paint: Draw = { schedule() {}, placeSlot() {}, startAnts() {}, stop() {} }
	const view = createView(st, paint.schedule)
	const commands = createCommands(st, view, paint)
	const pointer = createPointer(st, view, paint, commands)
	view.rebuild()
	cleanup.push(() => {
		pointer.stop()
		session.dispose()
	})

	const put = (r: number, c: number, text: string) => session.commitInput(sheetId, r, c, text)
	const show = (r: number, c: number) => {
		const ax = session.axis(sheetId)
		return session.display(sheetId, ax?.rows.idAt(r) as RowId, ax?.cols.idAt(c) as ColId).text
	}
	const geom = () => {
		if (!st.layout) throw new Error('no layout')
		return st.layout.geom
	}
	/** Px of the top-left (0), middle (0.5) or bottom-right (1) of a cell */
	const at = (r: number, c: number, fx = 0.5, fy = fx) => {
		const { rows, cols } = geom()
		return {
			x: HEADER_W + cols.offsetOf(c) + Math.floor(fx * cols.sizeOf(c)),
			y: HEADER_H + rows.offsetOf(r) + Math.floor(fy * rows.sizeOf(r))
		}
	}
	type P = { x: number; y: number }
	/** jsdom has no PointerEvent */
	const ev = (type: string, p: P, init: MouseEventInit = {}, pointerType = 'mouse') =>
		Object.assign(
			new MouseEvent(type, { clientX: p.x, clientY: p.y, cancelable: true, ...init }),
			{ pointerId: 1, isPrimary: true, pointerType }
		) as unknown as PointerEvent
	const drag = (from: P, to: P, end = 'pointerup') => {
		pointer.onDown(ev('pointerdown', from))
		const kind = st.drag?.kind
		pointer.onMove(ev('pointermove', to))
		pointer.onUp(ev(end, to))
		return kind
	}
	const tap = (p: P) => {
		pointer.onDown(ev('pointerdown', p, {}, 'touch'))
		pointer.onUp(ev('pointerup', p, {}, 'touch'))
	}
	const select = (...ranges: RankRange[]) => {
		const g = ranges[ranges.length - 1]
		const pos = { r: g.r0, c: g.c0 }
		selRef.current = { sheet: sheetId, active: pos, anchor: pos, ranges }
	}
	/** Whether `fn` leaves the document as it is */
	const untouched = (fn: () => void) => {
		let n = 0
		const count = () => n++
		yDoc.on('update', count)
		fn()
		yDoc.off('update', count)
		return n === 0
	}
	return {
		...{ st, props, session, sheetId, yDoc, host, selRef, commands, pointer },
		...{ put, show, geom, at, ev, drag, tap, select, untouched }
	}
}

const cell = (r: number, c: number): RankRange => ({ r0: r, c0: c, r1: r, c1: c })

describe('createPointer', () => {
	it('dragging the outline moves the cells', () => {
		const { put, show, at, drag, select, selRef } = setup()
		put(1, 1, 'x')
		select(cell(1, 1))
		expect(drag(at(1, 1, 0.5, 0), at(4, 3))).toBe('move')
		expect([show(1, 1), show(4, 3)]).toEqual(['', 'x'])
		expect(currentRange(selRef.current)).toEqual(cell(4, 3))
	})

	it('a cancelled drag writes nothing', () => {
		const { st, put, at, geom, drag, select, untouched } = setup()
		put(1, 1, '1')
		select(cell(1, 1))
		const kinds: unknown[] = []
		const edge = { ...at(0, 1, 1), y: HEADER_H / 2 }
		const width = geom().cols.sizeOf(1)
		expect(
			untouched(() => {
				kinds.push(drag(at(1, 1, 0.5, 0), at(4, 3), 'pointercancel'))
				kinds.push(drag(at(1, 1, 1), at(4, 1), 'pointercancel'))
				kinds.push(drag(edge, { ...edge, x: edge.x + 40 }, 'pointercancel'))
			})
		).toBe(true)
		expect(kinds).toEqual(['move', 'fill', 'resize'])
		expect(st.drag).toBeNull()
		expect(geom().cols.sizeOf(1)).toBe(width)
	})

	it('the fill handle fills', () => {
		const { put, show, at, drag, select, selRef } = setup()
		put(0, 0, '1')
		put(1, 0, '2')
		const from = { r0: 0, c0: 0, r1: 1, c1: 0 }
		select(from)
		expect(drag(at(1, 0, 1), at(3, 0))).toBe('fill')
		expect([show(2, 0), show(3, 0), show(4, 0)]).toEqual(['3', '4', ''])
		expect(currentRange(selRef.current)).toEqual({ ...from, r1: 3 })
	})

	it('a column edge resizes', () => {
		const { yDoc, sheetId, session, at, geom, drag } = setup()
		const edge = { ...at(0, 1, 1), y: HEADER_H / 2 }
		const width = geom().cols.sizeOf(1)
		expect(drag(edge, { ...edge, x: edge.x + 40 })).toBe('resize')
		const col = session.axis(sheetId)?.cols.idAt(1) as ColId
		expect([...(getSheet(yDoc, sheetId)?.colWidths.entries() ?? [])]).toEqual([
			[col, width + 40]
		])
	})

	it('read-only starts no move, fill or resize', () => {
		const { put, at, drag, select, untouched } = setup({ readOnly: true })
		put(1, 1, '1')
		const edge = { ...at(0, 1, 1), y: HEADER_H / 2 }
		const kinds: unknown[] = []
		expect(
			untouched(() => {
				for (const [from, to] of [
					[at(1, 1, 0.5, 0), at(4, 3)],
					[at(1, 1, 1), at(4, 1)],
					[edge, { ...edge, x: edge.x + 40 }]
				]) {
					select(cell(1, 1))
					kinds.push(drag(from, to))
				}
			})
		).toBe(true)
		for (const kind of kinds) expect(['move', 'fill', 'resize']).not.toContain(kind)
	})

	it('a right-click on the first of two selected rows makes it the current one', () => {
		const onContextMenu = jest.fn()
		const { pointer, ev, at, selRef } = setup({ onContextMenu })
		const header = (r: number) => ({ ...at(r, 0), x: HEADER_W / 2 })
		pointer.onDown(ev('pointerdown', header(2)))
		pointer.onUp(ev('pointerup', header(2)))
		pointer.onDown(ev('pointerdown', header(6), { ctrlKey: true }))
		pointer.onUp(ev('pointerup', header(6), { ctrlKey: true }))
		expect(selRef.current.ranges.map((g) => g.r0)).toEqual([2, 6])

		pointer.onCtx(ev('contextmenu', header(2), { button: 2 }))
		expect(selRef.current.ranges.map((g) => g.r0)).toEqual([6, 2])
		expect(selRef.current.active).toEqual({ r: 2, c: 0 })
		const p = header(2)
		expect(onContextMenu.mock.calls).toEqual([['row', p, selRef.current]])

		// outside both: the selection goes there
		pointer.onCtx(ev('contextmenu', header(4), { button: 2 }))
		expect(selRef.current.ranges.map((g) => g.r0)).toEqual([4])
	})

	it('a tap selects, a double tap edits', () => {
		const onEdit = jest.fn()
		const { at, tap, selRef } = setup({ onEdit })
		tap(at(3, 2))
		expect(selRef.current.ranges).toEqual([cell(3, 2)])
		expect(onEdit).not.toHaveBeenCalled()
		tap(at(3, 2))
		expect(onEdit.mock.calls).toEqual([[{ r: 3, c: 2 }]])
	})
})

describe('createCommands', () => {
	const press = (g: ReturnType<typeof setup>, key: string) => {
		g.host.addEventListener('keydown', g.commands.onKey, { once: true })
		g.host.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }))
	}
	/** jsdom has no ClipboardEvent */
	const clipboardEvent = (type: string, text = '') => {
		const setData = jest.fn()
		const clipboardData = {
			getData: (mime: string) => (mime === 'text/plain' ? text : ''),
			setData
		}
		const e = Object.assign(new Event(type), { clipboardData }) as unknown as ClipboardEvent
		return { e, setData }
	}

	it('Delete clears every range, in one undo step', () => {
		const g = setup()
		for (const r of [0, 2, 4]) g.put(r, 0, `v${r}`)
		g.select(cell(0, 0), cell(4, 0))
		press(g, 'Delete')
		expect([0, 2, 4].map((r) => g.show(r, 0))).toEqual(['', 'v2', ''])
		g.commands.handle.undo()
		expect([0, 2, 4].map((r) => g.show(r, 0))).toEqual(['v0', 'v2', 'v4'])
	})

	it('undo and redo select the cells a peer has moved meanwhile', () => {
		const g = setup()
		g.put(5, 0, 'x')
		g.select(cell(5, 0))
		press(g, 'Delete')
		g.yDoc.transact(() => insertRows(g.yDoc, g.sheetId, 0, 2), 'peer')
		g.commands.handle.undo()
		expect(g.show(7, 0)).toBe('x')
		expect(g.selRef.current).toMatchObject({ active: { r: 7, c: 0 }, ranges: [cell(7, 0)] })
		g.yDoc.transact(() => insertRows(g.yDoc, g.sheetId, 0, 1), 'peer')
		g.commands.handle.redo()
		expect(g.show(8, 0)).toBe('')
		expect(g.selRef.current).toMatchObject({ active: { r: 8, c: 0 }, ranges: [cell(8, 0)] })
	})

	it('undo after a peer deleted a selected row stays at the other one', () => {
		const g = setup()
		g.put(5, 0, 'x')
		g.put(6, 0, 'y')
		g.select({ ...cell(5, 0), r1: 6 })
		press(g, 'Delete')
		g.yDoc.transact(() => deleteRows(g.yDoc, g.sheetId, 5, 1), 'peer')
		g.commands.handle.undo()
		expect(g.show(5, 0)).toBe('y')
		expect(currentRange(g.selRef.current)).toEqual(cell(5, 0))
	})

	it('keeps the selection when the owner refuses to switch the sheet', () => {
		const g = setup({ onSheetChange: () => false })
		const other = addSheet(g.yDoc, 'Two')
		g.put(0, 0, 'a')
		g.put(1, 1, 'b')
		g.select(cell(0, 0))
		const before = g.selRef.current
		g.commands.handle.select(other, cell(1, 1))
		expect(g.selRef.current).toBe(before)
		press(g, 'Delete')
		expect([g.show(0, 0), g.show(1, 1)]).toEqual(['', 'b'])
	})

	it('cut and paste move a cell; read-only they and Delete do nothing', () => {
		for (const readOnly of [false, true]) {
			const g = setup({ readOnly })
			g.put(0, 0, 'x')
			g.host.focus()
			g.select(cell(0, 0))
			const cut = clipboardEvent('cut')
			const same = g.untouched(() => {
				g.commands.onCut(cut.e)
				g.select(cell(2, 2))
				g.commands.onPaste(clipboardEvent('paste', 'x').e)
				g.select(cell(2, 2))
				if (readOnly) press(g, 'Delete')
			})
			expect(cut.setData).toHaveBeenCalledTimes(readOnly ? 0 : 2)
			expect(same).toBe(readOnly)
			expect([g.show(0, 0), g.show(2, 2)]).toEqual(readOnly ? ['x', ''] : ['', 'x'])
			g.host.remove()
		}
	})

	describe('the async paste', () => {
		/** Starts a paste, runs `meanwhile`, then lets the clipboard answer */
		async function paste(meanwhile: (g: ReturnType<typeof setup>) => void) {
			const g = setup()
			let answer = (_items: unknown[]) => {}
			const read = () =>
				new Promise<unknown[]>((resolve) => {
					answer = resolve
				})
			Object.defineProperty(navigator, 'clipboard', { value: { read }, configurable: true })
			cleanup.push(() => {
				Reflect.deleteProperty(navigator, 'clipboard')
			})
			g.commands.handle.paste()
			meanwhile(g)
			answer([
				{ types: ['text/plain'], getType: async () => ({ text: async () => 'pasted' }) }
			])
			await new Promise((resolve) => setTimeout(resolve))
			return g.show(0, 0)
		}

		it('writes at the selection', async () => {
			expect(await paste(() => {})).toBe('pasted')
		})

		it('is dropped when the sheet changed or editing started meanwhile', async () => {
			const other: Selection = initialSelection('other' as SheetId)
			expect(
				await paste((g) => {
					g.selRef.current = other
				})
			).toBe('')
			expect(
				await paste((g) => {
					g.props.editing = true
				})
			).toBe('')
			expect(
				await paste((g) => {
					g.props.readOnly = true
				})
			).toBe('')
		})
	})
})

// vim: ts=4
