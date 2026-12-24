// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { MAX_RENDER_SVG_ELEMENTS, MAX_RENDER_SVG_SIZE } from '@cloudillo/core'

import {
	applyStyle,
	insertCols,
	insertRows,
	merge,
	setCells,
	setColWidth,
	setHidden,
	setRowHeight
} from '../crdt/mutations'
import { formatNav } from '../embed/nav'
import { renderEmbed, renderSettled } from '../embed/render'
import { renderRangeSvg } from '../embed/svg'
import { DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT } from '../layout/geometry'
import type { IdRange } from '../model/range'
import { createSheetSession, type Scheduler } from '../session/session'
import { openSheet } from './helpers'

function setup() {
	const { yDoc, sheet, s, ids } = openSheet()
	const range = (r0: number, c0: number, r1: number, c1: number): IdRange => ({
		sheet,
		r0: ids(r0, c0).row,
		c0: ids(r0, c0).col,
		r1: ids(r1, c1).row,
		c1: ids(r1, c1).col
	})
	return { yDoc, sheet, s, ids, range }
}

describe('renderRangeSvg', () => {
	it('refuses a range over the cell cap', () => {
		const { yDoc, sheet, s, range } = setup()
		insertRows(yDoc, sheet, 0, 9900) // 10000 × 26 cells
		expect(() => renderRangeSvg(s, range(0, 0, 9999, 25))).toThrow('Range too large')
	})

	it('draws text escaped, fills and one natural-size page', () => {
		const { yDoc, sheet, s, ids, range } = setup()
		setCells(yDoc, sheet, [
			{ ...ids(0, 0), input: { v: '<b>&"x"' } },
			{ ...ids(1, 1), input: { v: 42 } }
		])
		applyStyle(yDoc, sheet, { r0: 1, c0: 1, r1: 1, c1: 1 }, { fill: '#ff0000' })
		const [svg, ...rest] = renderRangeSvg(s, range(0, 0, 2, 2))
		expect(rest).toHaveLength(0)
		expect(svg).toContain(`width="${3 * DEFAULT_COL_WIDTH}" height="${3 * DEFAULT_ROW_HEIGHT}"`)
		expect(svg).toContain('&lt;b&gt;&amp;&quot;x&quot;')
		expect(svg).not.toContain('<b>')
		expect(svg).toContain('>42</text>')
		expect(svg).toContain('text-anchor="end"')
		expect(svg).toContain('fill="#ff0000"')
	})

	it('draws rich text as one anchored line of styled tspans', () => {
		const { yDoc, sheet, s, ids, range } = setup()
		const rt = [
			{ insert: 'a<b ' },
			{ insert: 'red', attributes: { bold: true, strike: true, color: '#ff0000' } },
			{ insert: ' x', attributes: { color: 'red"/><script' } }
		]
		setCells(yDoc, sheet, [{ ...ids(0, 0), input: { rt } }])
		applyStyle(yDoc, sheet, { r0: 0, c0: 0, r1: 0, c1: 0 }, { hAlign: 'right' })
		const [svg] = renderRangeSvg(s, range(0, 0, 0, 0))
		expect(svg.match(/<text /g)).toHaveLength(1)
		expect(svg).toContain('text-anchor="end"')
		const spans = [...svg.matchAll(/<tspan([^>]*)>([^<]*)<\/tspan>/g)]
		expect(spans.map((m) => m[2])).toEqual(['a&lt;b ', 'red', ' x'])
		expect(spans[0][1]).not.toContain('font-weight')
		expect(spans[1][1]).toContain('fill="#ff0000"')
		expect(spans[1][1]).toContain('font-weight="bold"')
		expect(spans[1][1]).toContain('text-decoration="line-through"')
		expect(svg).not.toContain('script')
	})

	it('turns rotated text inside an unturned clip', () => {
		const { yDoc, sheet, s, ids, range } = setup()
		const cell = { r0: 0, c0: 0, r1: 0, c1: 0 }
		setCells(yDoc, sheet, [{ ...ids(0, 0), input: { v: 'turned' } }])
		const plain = renderRangeSvg(s, range(0, 0, 0, 0))[0]
		expect(plain).not.toContain('rotate(')
		expect(plain.match(/<clipPath/g)).toHaveLength(1) // the page's
		applyStyle(yDoc, sheet, cell, { rotation: 45, wrap: true })
		const [svg] = renderRangeSvg(s, range(0, 0, 0, 0))
		const num = '-?[\\d.]+'
		expect(svg).toMatch(
			new RegExp(
				`<g clip-path="url\\(#\\w+\\)"><g transform="rotate\\(-45 ${num} ${num}\\)"><text x=[^>]*>turned</text></g></g>`
			)
		)
		applyStyle(yDoc, sheet, cell, { rotation: -90 })
		expect(renderRangeSvg(s, range(0, 0, 0, 0))[0]).toContain('rotate(90 ')
	})

	it('rejects unsafe colours', () => {
		const { yDoc, sheet, s, range } = setup()
		applyStyle(yDoc, sheet, { r0: 0, c0: 0, r1: 0, c1: 0 }, { fill: 'red"/><script' })
		const [svg] = renderRangeSvg(s, range(0, 0, 0, 0))
		expect(svg).not.toContain('script')
	})

	it('falls back to a thin border for a prototype-key border style', () => {
		const { yDoc, sheet, s, range } = setup()
		applyStyle(
			yDoc,
			sheet,
			{ r0: 0, c0: 0, r1: 0, c1: 0 },
			{ borders: { t: { style: 'toString' as 'thin' } } }
		)
		expect(() => renderRangeSvg(s, range(0, 0, 0, 0))).not.toThrow()
	})

	it('draws a merge once, with its text', () => {
		const { yDoc, sheet, s, ids, range } = setup()
		setCells(yDoc, sheet, [{ ...ids(0, 0), input: { v: 'merged' } }])
		merge(yDoc, sheet, { r0: 0, c0: 0, r1: 1, c1: 1 })
		const [svg] = renderRangeSvg(s, range(0, 0, 3, 3))
		expect(svg.match(/>merged</g)).toHaveLength(1)
	})

	it('paginates down then across, repeating the head row', () => {
		const { yDoc, sheet, s, ids, range } = setup()
		setCells(yDoc, sheet, [{ ...ids(0, 0), input: { v: 'HEAD' } }])
		const page = { w: 2 * DEFAULT_COL_WIDTH, h: 4 * DEFAULT_ROW_HEIGHT, repeatHead: true }
		// 10 rows: 4 on the first page, then 3 + head (4+3+3) → 3 row runs; 4 cols → 2 col runs
		const pages = renderRangeSvg(s, range(0, 0, 9, 3), page)
		expect(pages).toHaveLength(6)
		// the head repeats on every row run of the first column run
		expect(pages.slice(0, 3).every((p) => p.includes('>HEAD<'))).toBe(true)
		expect(pages.every((p) => p.includes(`width="${page.w}" height="${page.h}"`))).toBe(true)
	})

	it('fitWidth keeps a single column run', () => {
		const { s, range } = setup()
		const page = { w: DEFAULT_COL_WIDTH, h: 1000, fitWidth: true }
		expect(renderRangeSvg(s, range(0, 0, 3, 5), page)).toHaveLength(1)
	})

	it('paginates between rows and columns with a tall and a hidden row, never through one', () => {
		const { yDoc, sheet, s, ids, range } = setup()
		const [W, H] = [DEFAULT_COL_WIDTH, DEFAULT_ROW_HEIGHT]
		setRowHeight(yDoc, sheet, [ids(1, 0).row], H + 10)
		setHidden(yDoc, sheet, 'row', [ids(2, 0).row], true)
		const put = (r: number, c: number, v: string) => ({ ...ids(r, c), input: { v } })
		setCells(yDoc, sheet, [
			put(0, 0, 'R0C0'),
			put(1, 0, 'R1C0'),
			put(0, 1, 'R0C1'),
			put(2, 0, 'Hidden'),
			put(3, 0, 'Visible')
		])
		const [whole] = renderRangeSvg(s, range(0, 0, 3, 1))
		const [w, h] = [2 * W, 3 * H + 10]
		expect(whole).toContain(`width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"`)
		expect(whole).toContain('>Visible<')
		expect(whole).not.toContain('Hidden')
		// rows 0 and 1 fit a page, row 3 does not; the second column does not fit beside the first
		const page = { w: W + 10, h: 2 * H + 15 }
		const pages = renderRangeSvg(s, range(0, 0, 3, 1), page)
		expect(pages).toHaveLength(4)
		const on = (label: string) => pages.flatMap((p, i) => (p.includes(`>${label}<`) ? [i] : []))
		expect(on('R0C0')).toEqual([0])
		expect(on('R1C0')).toEqual([0])
		expect(on('Visible')).toEqual([1])
		expect(on('R0C1')).toEqual([2])
	})

	it('clamps a merge split by a page break to each page', () => {
		const { yDoc, sheet, s, range } = setup()
		merge(yDoc, sheet, { r0: 0, c0: 0, r1: 3, c1: 0 })
		applyStyle(yDoc, sheet, { r0: 0, c0: 0, r1: 0, c1: 0 }, { fill: '#ff0000' })
		const page = { w: 2 * DEFAULT_COL_WIDTH, h: 2 * DEFAULT_ROW_HEIGHT + 5 }
		const pages = renderRangeSvg(s, range(0, 0, 3, 0), page)
		expect(pages).toHaveLength(2)
		// the page's clip holds two rows, not the height of the whole merge
		const h = 2 * DEFAULT_ROW_HEIGHT
		for (const [i, p] of pages.entries()) {
			expect(p).toMatch(
				new RegExp(`<clipPath id="[^"]+"><rect x="0" y="0" [^>]*height="${h}"`)
			)
			expect(p).toContain(`translate(0 ${-i * h})`)
			expect(p).toContain('fill="#ff0000"')
		}
	})

	it('scales an oversized column down instead of cutting it', () => {
		const { yDoc, sheet, s, ids, range } = setup()
		setColWidth(yDoc, sheet, [ids(0, 0).col], 500)
		const pages = renderRangeSvg(s, range(0, 0, 0, 1), { w: 100, h: 1000 })
		expect(pages).toHaveLength(2)
		expect(pages[0]).toContain('scale(0.2)')
		expect(pages[1]).toContain('scale(1)')
	})

	it('stays within the host element budget for a large range of short values', () => {
		const { yDoc, sheet, s, ids, range } = setup()
		insertRows(yDoc, sheet, 0, 50)
		insertCols(yDoc, sheet, 0, 124)
		const cells = Array.from({ length: 150 * 150 }, (_, i) => {
			const [r, c] = [Math.floor(i / 150), i % 150]
			return { ...ids(r, c), input: { v: String(r + c) } }
		})
		setCells(yDoc, sheet, cells)
		const [svg] = renderRangeSvg(s, range(0, 0, 149, 149))
		expect(svg.length).toBeLessThanOrEqual(MAX_RENDER_SVG_SIZE)
		// opening tags = elements
		expect(svg.match(/<[^/]/g)?.length).toBeLessThanOrEqual(MAX_RENDER_SVG_ELEMENTS)
	})

	it('replaces a control character, which would make the SVG unparseable', () => {
		const { yDoc, sheet, s, ids, range } = setup()
		setCells(yDoc, sheet, [{ ...ids(0, 0), input: { v: 'a\u0001b' } }])
		const [svg] = renderRangeSvg(s, range(0, 0, 0, 0))
		expect(svg).not.toContain('\u0001')
		expect(svg).toContain('>a b</text>')
	})

	it('keeps the leading grid line and top/left borders inside the clip', () => {
		const { yDoc, sheet, s, range } = setup()
		const red = { style: 'thin' as const, color: '#ff0000' }
		const a1 = { r0: 0, c0: 0, r1: 0, c1: 0 }
		applyStyle(yDoc, sheet, a1, { borders: { t: red, l: red } })
		const [svg] = renderRangeSvg(s, range(0, 0, 1, 1))
		expect(svg).toContain(`d="M0.5 0V${2 * DEFAULT_ROW_HEIGHT}M0 0.5H${2 * DEFAULT_COL_WIDTH}`)
		const lines = [...svg.matchAll(/<line x1="([^"]+)" y1="([^"]+)"[^>]*stroke="#ff0000"/g)]
		expect(lines.map((m) => [m[1], m[2]])).toEqual([
			['0.5', '0.5'],
			['0.5', '0.5']
		])
		expect(svg).not.toMatch(/="-0\.5"/)
	})

	it('uses unique clip ids per render', () => {
		const { s, range } = setup()
		const id = (svg: string) => svg.match(/clipPath id="([^"]+)"/)?.[1]
		const a = renderRangeSvg(s, range(0, 0, 1, 1))[0]
		const b = renderRangeSvg(s, range(0, 0, 1, 1))[0]
		expect(id(a)).toBeTruthy()
		expect(id(a)).not.toBe(id(b))
	})
})

describe('renderEmbed', () => {
	it('answers a range nav with pages and natural size', () => {
		const { s, sheet, range } = setup()
		const r = range(0, 0, 1, 2)
		const res = renderEmbed(s, { nav: formatNav({ sheetId: sheet, range: r }) })
		expect(res.pages).toHaveLength(1)
		expect(res.natural).toEqual({ w: 3 * DEFAULT_COL_WIDTH, h: 2 * DEFAULT_ROW_HEIGHT })
	})

	it('throws on an unresolvable nav', () => {
		const { s } = setup()
		expect(() => renderEmbed(s, { nav: 'name:missing' })).toThrow('View not found')
	})
})

describe('renderSettled', () => {
	/** A second session on nine chained formulas, stopped after the first slice */
	function slow(schedule: Scheduler) {
		const t = openSheet()
		t.put(0, 0, '1')
		for (let r = 1; r < 10; r++) t.put(r, 0, `=A${r}+1`)
		const s = createSheetSession(t.yDoc, { locale: 'en', schedule, engine: { sliceMs: 0 } })
		expect(s.calculating()).toBe(true)
		return s
	}

	it('waits for a calculation of several slices', async () => {
		const s = slow((fn) => {
			const h = setTimeout(fn, 0)
			return () => clearTimeout(h)
		})
		const { pages } = await renderSettled(s, { deadline: Date.now() + 25_000 })
		expect(pages.join('')).toContain('>10</text>')
		s.dispose()
	})

	it('fails when the calculation goes on for too long, or stops halfway', async () => {
		const s = slow(() => () => {}) // never gets to the next slice
		const late = renderSettled(s, { deadline: Date.now() + 1050 })
		await expect(late).rejects.toThrow('Calculation took too long')
		const closed = renderSettled(s, { deadline: Date.now() + 25_000 })
		s.dispose()
		await expect(closed).rejects.toThrow('Closed before the calculation finished')
	})
})

// vim: ts=4
