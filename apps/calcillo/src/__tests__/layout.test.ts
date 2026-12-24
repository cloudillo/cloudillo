// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as Y from 'yjs'

import { ensureWorkbook, readSheetOrder } from '../crdt/doc'
import { applyStyle, setCells } from '../crdt/mutations'
import {
	type CellBox,
	estimateWidth,
	fontPx,
	type HAlign,
	layoutCell,
	layoutViewport,
	linkTip,
	rotatedBlock,
	rotationOf,
	type SheetGeometry
} from '../layout/cells'
import { AxisLayout, DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT } from '../layout/geometry'
import { MergeIndex } from '../layout/merges'
import { layoutLines, type TextRun } from '../layout/runs'
import { RankMap } from '../model/axis'
import type { DeltaOp } from '../model/cell'
import type { ColId, RowId, SheetId } from '../model/ids'
import type { Hyperlink, MergeInfo } from '../model/records'
import { createSheetSession, type SheetSession } from '../session/session'
import { sync } from './helpers'

describe('AxisLayout', () => {
	// sizes 20, 30, hidden, 20; tail 20 each
	const ax = new AxisLayout(
		new RankMap(['a', 'b', 'c', 'd']),
		new Map([['b', 30]]),
		new Set(['c']),
		20
	)

	it('offsets and sizes with custom and hidden ranks', () => {
		expect([0, 1, 2, 3, 4, 6].map((r) => ax.offsetOf(r))).toEqual([0, 20, 50, 50, 70, 110])
		expect([0, 1, 2, 3, 4].map((r) => ax.sizeOf(r))).toEqual([20, 30, 0, 20, 20])
	})

	it('rankAt skips hidden ranks and extends into the tail', () => {
		expect([0, 19, 20, 49, 50, 69, 70, 95].map((px) => ax.rankAt(px))).toEqual([
			0, 0, 1, 1, 3, 3, 4, 5
		])
	})

	it('total with and without tail', () => {
		expect(ax.total()).toBe(70)
		expect(ax.total(2)).toBe(110)
		expect(new AxisLayout(new RankMap([]), new Map(), new Set(), 21).total(3)).toBe(63)
	})

	it('ignores impossible sizes and caps huge ones', () => {
		const sizes = [-1e300, Number.NaN, Number.POSITIVE_INFINITY, 'x', 1e300, 0]
		const ids = sizes.map(String)
		const stored = new Map(sizes.map((v, i) => [ids[i], v as number]))
		const bad = new AxisLayout(new RankMap(ids), stored, new Set(), 20)
		expect(ids.map((_, i) => bad.sizeOf(i))).toEqual([20, 20, 20, 20, 10_000, 0])
	})
})

describe('rotated text', () => {
	const box = (align: HAlign, vAlign?: 'top' | 'middle' | 'bottom') =>
		({ x: 100, y: 200, w: 80, h: 60, align, style: { vAlign } }) as CellBox
	const at = (b: CellBox, deg: number) => {
		const { cx, cy } = rotatedBlock(b, 40, 10, deg)
		return [cx, cy].map((v) => Math.round(v * 100) / 100)
	}

	it('aligns what the turned block covers', () => {
		// 40 × 10 unturned, 10 × 40 upright, 35.36 × 35.36 at 45°
		expect(at(box('left'), 0)).toEqual([123, 252])
		expect(at(box('left', 'top'), 90)).toEqual([108, 222])
		expect(at(box('left', 'top'), -90)).toEqual([108, 222])
		expect(at(box('left'), 90)).toEqual([108, 237])
		expect(at(box('center', 'middle'), 45)).toEqual([140, 230])
		expect(at(box('right'), 90)).toEqual([171, 237])
		expect(at(box('right'), 45)).toEqual([158.32, 239.32])
		expect(at(box('right'), 0)).toEqual([156, 252])
	})

	it('reads a malformed rotation as none, and clamps the rest', () => {
		const of = (rotation: unknown) => rotationOf({ rotation } as never)
		expect([undefined, 'x', Number.NaN, Number.POSITIVE_INFINITY, null].map(of)).toEqual([
			0, 0, 0, 0, 0
		])
		expect([45, -90, 200, -91].map(of)).toEqual([45, -90, 90, -90])
	})
})

test('fontPx keeps peer-supplied sizes in range', () => {
	expect(fontPx({ fontSize: 1e-9 })).toBe(fontPx({ fontSize: 1 }))
	expect(fontPx({ fontSize: 1e9 })).toBe(fontPx({ fontSize: 409 }))
	expect(fontPx({ fontSize: -1 })).toBe(fontPx({}))
})

describe('linkTip', () => {
	const rows = new RankMap(['r0', 'r1', 'r2'] as RowId[])
	const cols = new RankMap(['c0', 'c1'] as ColId[])
	const merges = [{ startRow: 'r1', endRow: 'r2', startCol: 'c0', endCol: 'c1' }] as MergeInfo[]
	const url = 'https://example.com'
	const links: Record<string, unknown> = {
		r0c0: { url },
		r0c1: { url: 'javascript:alert(1)', tooltip: 'no' },
		r1c0: { url, tooltip: 'go' }
	}
	const geom: SheetGeometry = {
		rows: new AxisLayout(rows, new Map(), new Set(), 20),
		cols: new AxisLayout(cols, new Map(), new Set(), 20),
		merges: new MergeIndex(merges, rows, cols),
		link: (r, c) => links[r + c] as Hyperlink | undefined
	}

	it('is the tooltip of a safe link, over its whole merge', () => {
		expect([linkTip(geom, 1, 0), linkTip(geom, 2, 1)]).toEqual(['go', 'go'])
		expect([linkTip(geom, 0, 0), linkTip(geom, 0, 1), linkTip(geom, 9, 9)]).toEqual([
			'',
			'',
			''
		])
		links.r1c0 = { url, tooltip: { toString: 1 } }
		expect(linkTip(geom, 1, 0)).toBe('')
	})
})

describe('layoutLines', () => {
	// bold is twice as wide
	const measure = (text: string, style: { bold?: boolean }) =>
		text.length * (style.bold ? 20 : 10)
	const texts = (runs: TextRun[], width: number, wrap?: boolean) =>
		layoutLines(runs, width, wrap, measure).map((l) => l.runs.map((r) => r.text))

	it('breaks at newlines inside runs and keeps empty lines', () => {
		const runs = [
			{ text: 'a\n\nb', style: {} },
			{ text: 'c', style: { bold: true } }
		]
		expect(texts(runs, 1000)).toEqual([['a'], [], ['b', 'c']])
		expect(layoutLines(runs, 1000, false, measure)[2]).toEqual({
			w: 30,
			runs: [
				{ text: 'b', style: {}, w: 10 },
				{ text: 'c', style: { bold: true }, w: 20 }
			]
		})
	})

	it('wraps greedily; a word may span runs', () => {
		const plain = [{ text: 'aaa bbb ccc', style: {} }]
		expect(texts(plain, 70, true)).toEqual([['aaa bbb'], ['ccc']])
		expect(texts(plain, 70)).toEqual([['aaa bbb ccc']])
		expect(texts(plain, 5, true)).toEqual([['aaa'], ['bbb'], ['ccc']])
		const mixed = [
			{ text: 'aa b', style: {} },
			{ text: 'b cc', style: { bold: true } }
		]
		// "aa bb" is 4 × 10 + 20 = 60
		expect(texts(mixed, 60, true)).toEqual([['aa b', 'b'], ['cc']])
		expect(texts(mixed, 59, true)).toEqual([['aa'], ['b', 'b'], ['cc']])
		const empty = { text: '', style: {} }
		expect(texts([empty, ...mixed, empty], 59, true)).toEqual([['aa'], ['b', 'b'], ['cc']])
		expect(texts([empty], 59, true)).toEqual([[]])
	})

	it.each([25, 1e9])('visits many short runs about once each (width %d)', (width) => {
		const n = 20_000
		const runs = Array.from({ length: n }, (_, i) => ({ text: i % 3 ? 'a' : ' ', style: {} }))
		let calls = 0
		const count = (text: string) => {
			calls++
			return text.length * 10
		}
		// a run is cut each time it is visited
		const { slice } = String.prototype
		let visits = 0
		String.prototype.slice = function (...args) {
			visits++
			return slice.apply(this, args)
		}
		let lines: ReturnType<typeof layoutLines>
		try {
			lines = layoutLines(runs, width, true, count)
		} finally {
			String.prototype.slice = slice
		}
		expect(lines.length > 1).toBe(width === 25)
		expect(calls).toBeLessThan(5 * n)
		expect(visits).toBeGreaterThanOrEqual(n)
		expect(visits).toBeLessThan(5 * n)
	})
})

describe('cell layout', () => {
	let session: SheetSession | undefined
	afterEach(() => {
		session?.dispose()
		session = undefined
	})

	type MergesOf = (rows: RankMap<RowId>, cols: RankMap<ColId>) => MergeInfo[]
	function setup(mergesOf: MergesOf = () => [], hiddenCols: number[] = []) {
		const yDoc = new Y.Doc()
		ensureWorkbook(yDoc, 'en')
		const sheet = readSheetOrder(yDoc)[0] as SheetId
		const s = createSheetSession(yDoc, { locale: 'en', schedule: sync })
		session = s
		const axes = s.axis(sheet)
		if (!axes) throw new Error('no axis')
		const hidden = new Set(hiddenCols.map((c) => axes.cols.idAt(c) as ColId))
		const geom: SheetGeometry = {
			rows: new AxisLayout(axes.rows, new Map(), new Set(), DEFAULT_ROW_HEIGHT),
			cols: new AxisLayout(axes.cols, new Map(), hidden, DEFAULT_COL_WIDTH),
			merges: new MergeIndex(mergesOf(axes.rows, axes.cols), axes.rows, axes.cols),
			measure: (text) => text.length * 10
		}
		const put = (r: number, c: number, text: string) => s.commitInput(sheet, r, c, text)
		return { s, sheet, axes, geom, put }
	}

	it('overflows text into empty neighbours and stops at a non-empty one', () => {
		const { s, sheet, geom, put } = setup()
		put(0, 0, 'x'.repeat(40)) // 400px + padding in a 100px cell
		put(0, 2, 'stop')
		const box = layoutCell(s, sheet, 0, 0, geom)
		expect(box?.overflowRight).toBe(100)
		expect(box?.clip).toEqual({ x: 0, y: 0, w: 200, h: DEFAULT_ROW_HEIGHT })
		expect(box?.align).toBe('left')
	})

	it('keeps rotated text in its own cell', () => {
		const { s, sheet, geom, put } = setup()
		put(0, 0, 'x'.repeat(40))
		applyStyle(s.yDoc, sheet, { r0: 0, c0: 0, r1: 0, c1: 0 }, { rotation: 45 })
		expect(layoutCell(s, sheet, 0, 0, geom)).toMatchObject({
			overflowRight: 0,
			clip: { x: 0, y: 0, w: 100, h: DEFAULT_ROW_HEIGHT }
		})
	})

	it('finishes whatever size a peer stored', () => {
		const { s, sheet, axes, geom, put } = setup()
		geom.measure = undefined
		const width = new Map([[axes.cols.idAt(1) as ColId, -1e300]])
		geom.cols = new AxisLayout(axes.cols, width, new Set(), DEFAULT_COL_WIDTH)
		put(0, 0, 'long text '.repeat(20))
		expect(layoutCell(s, sheet, 0, 0, geom)?.overflowRight).toBeGreaterThan(0)
		applyStyle(s.yDoc, sheet, { r0: 0, c0: 0, r1: 0, c1: 0 }, { fontSize: 1e300 })
		expect(layoutCell(s, sheet, 0, 0, geom)?.overflowRight).toBeLessThan(1e6)
	})

	it('overflows only as far as needed; numbers right-align and never overflow', () => {
		const { s, sheet, geom, put } = setup()
		put(1, 0, 'x'.repeat(12)) // 120 + 6 - 100 = 26
		put(2, 1, '123456789012345')
		expect(layoutCell(s, sheet, 1, 0, geom)?.overflowRight).toBe(26)
		const num = layoutCell(s, sheet, 2, 1, geom)
		expect(num?.align).toBe('right')
		expect(num?.overflowLeft).toBe(0)
	})

	it('shows ### for a number that does not fit', () => {
		const { s, sheet, axes, geom, put } = setup()
		const text = (r: number) => layoutCell(s, sheet, r, 0, geom)?.text
		put(0, 0, '12345678901') // 110px, room for 94
		put(1, 0, '123456789') // 90px
		put(2, 0, '2024-01-15')
		put(3, 0, 'x'.repeat(12))
		expect([0, 1, 3].map(text)).toEqual(['#########', '123456789', 'x'.repeat(12)])
		expect(text(2)).toBe('1/15/2024')
		const [row, col] = [axes.rows.idAt(0) as RowId, axes.cols.idAt(0) as ColId]
		expect(s.display(sheet, row, col).text).toBe('12345678901')

		const at = { r0: 0, c0: 0, r1: 0, c1: 0 }
		applyStyle(s.yDoc, sheet, at, { wrap: true })
		expect(text(0)).toBe('#########')
		applyStyle(s.yDoc, sheet, at, { rotation: 45 })
		expect(text(0)).toBe('12345678901')

		const narrow = (w: number) => {
			geom.cols = new AxisLayout(axes.cols, new Map([[col, w]]), new Set(), DEFAULT_COL_WIDTH)
		}
		narrow(50)
		expect(text(2)).toBe('####')
		narrow(8)
		expect(text(1)).toBe('#')
	})

	it('estimates digits narrower than letters', () => {
		const { s, sheet, geom, put } = setup()
		put(0, 0, '12345678901') // 11 × 14.67px: 96.8 at 0.6em, 88.7 at 0.55em, room for 94
		for (const measure of [undefined, estimateWidth]) {
			geom.measure = measure
			expect(layoutCell(s, sheet, 0, 0, geom)?.text).toBe('12345678901')
		}
	})

	it('resolves rich-text runs: cell style, run attributes, conditional format', () => {
		const { s, sheet, axes, geom, put } = setup()
		const row = axes.rows.idAt(0) as RowId
		const col = axes.cols.idAt(0) as ColId
		const rt = [
			{ insert: 'plain ' },
			{ insert: 'own', attributes: { bold: true, italic: false, color: '#00ff00' } },
			{ insert: 'bad', attributes: { bold: 'yes', color: 5, fontSize: 99 } }
		] as DeltaOp[]
		setCells(s.yDoc, sheet, [{ row, col, input: { rt } }])
		const at = { r0: 0, c0: 0, r1: 0, c1: 0 }
		applyStyle(s.yDoc, sheet, at, { italic: true, color: '#ff0000' })
		const styles = (session: SheetSession) =>
			layoutCell(session, sheet, 0, 0, geom)?.runs?.map((r) => r.style)

		const base = { italic: true, color: '#ff0000' }
		expect(styles(s)).toEqual([base, { bold: true, italic: false, color: '#00ff00' }, base])

		const cf = { patch: { color: '#0000ff' } }
		const withCf = { ...s, condFormat: () => cf } as SheetSession
		expect(styles(withCf)?.map((st) => st.color)).toEqual(['#0000ff', '#0000ff', '#0000ff'])
		expect(styles(withCf)?.[1].bold).toBe(true)

		put(1, 0, 'plain')
		expect(layoutCell(s, sheet, 1, 0, geom)?.runs).toBeUndefined()
	})

	it('overflows by the summed run widths', () => {
		const { s, sheet, axes, geom } = setup()
		geom.measure = (text, style) => text.length * (style.bold ? 20 : 10)
		const row = axes.rows.idAt(0) as RowId
		const col = axes.cols.idAt(0) as ColId
		const rt = [{ insert: 'xxxx' }, { insert: 'xxxx', attributes: { bold: true } }]
		setCells(s.yDoc, sheet, [{ row, col, input: { rt } }])
		expect(layoutCell(s, sheet, 0, 0, geom)?.overflowRight).toBe(40 + 80 + 6 - 100)
	})

	it('spans merges, skips covered and hidden cells', () => {
		const merge: MergesOf = (rows, cols) => [
			{
				startRow: rows.idAt(0),
				endRow: rows.idAt(1),
				startCol: cols.idAt(0),
				endCol: cols.idAt(1)
			} as MergeInfo
		]
		const { s, sheet, geom } = setup(merge, [3])
		const top = layoutCell(s, sheet, 0, 0, geom)
		expect(top && [top.w, top.h]).toEqual([2 * DEFAULT_COL_WIDTH, 2 * DEFAULT_ROW_HEIGHT])
		expect(layoutCell(s, sheet, 1, 1, geom)).toBeNull()
		expect(layoutCell(s, sheet, 0, 3, geom)).toBeNull()

		// merge laid out once from its first visible cell, even with the top-left scrolled out
		const boxes = layoutViewport(s, sheet, { range: { r0: 1, c0: 1, r1: 2, c1: 4 }, geom })
		expect(boxes.filter((b) => b.r === 0 && b.c === 0)).toHaveLength(1)
		expect(boxes.some((b) => b.c === 3)).toBe(false)
		expect(boxes).toHaveLength(1 + 1 + 2 + 2) // merge, (2,1), (r1..2, c2) and (r1..2, c4)
	})
})

// vim: ts=4
