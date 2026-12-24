/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The pages of a PDF export: real jsPDF, with the drawing (svg2pdf.js) and the font files faked

import type { jsPDF } from 'jspdf'

import type { PdfExportOptions } from '../io/pdf'
import type { IdRange } from '../model/range'
import { openSheet } from './helpers'

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as {
	jest: typeof globalThis.jest & {
		/** Missing from @types/jest */
		unstable_mockModule(name: string, factory: () => unknown): void
	}
}

type Box = { x: number; y: number; width: number; height: number }

/** One per page: its size when drawn, mm, and where the range went */
const drawn: { page: number; size: [number, number]; box: Box }[] = []
jest.unstable_mockModule('svg2pdf.js', () => ({
	svg2pdf: async (_el: Element, pdf: jsPDF, box: Box) => {
		const { pageSize } = pdf.internal
		drawn.push({
			page: pdf.getNumberOfPages(),
			size: [pageSize.getWidth(), pageSize.getHeight()],
			box
		})
	}
}))
const fonts = await import('@cloudillo/fonts')
jest.unstable_mockModule('@cloudillo/fonts', () => ({ ...fonts, registerPdfFonts: async () => {} }))
const { exportRangePdf } = await import('../io/pdf')

let fileName = ''
beforeEach(() => {
	drawn.length = 0
	fileName = ''
	URL.createObjectURL = () => 'blob:test'
	URL.revokeObjectURL = () => {}
	jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
		this: HTMLAnchorElement
	) {
		fileName = this.download
	})
})
afterEach(() => {
	jest.restoreAllMocks()
})

async function run(opts: Partial<PdfExportOptions> = {}, count = 1) {
	const { s, sheet, ids, put } = openSheet()
	put(0, 0, 'a')
	const [a, b] = [ids(0, 0), ids(1, 1)]
	const range: IdRange = { sheet, r0: a.row, c0: a.col, r1: b.row, c1: b.col }
	await exportRangePdf(s, {
		ranges: Array(count).fill(range),
		paper: 'a4',
		orientation: 'portrait',
		fitWidth: true,
		repeatHead: false,
		fileName: 'Costs',
		...opts
	})
}

it.each([
	['a4', 'portrait', 210, 297],
	['a4', 'landscape', 297, 210],
	['letter', 'portrait', 215.9, 279.4],
	['letter', 'landscape', 279.4, 215.9]
] as const)(
	'%s %s: the page size, and the drawing inside 10 mm margins',
	async (paper, orientation, w, h) => {
		await run({ paper, orientation })
		expect(drawn).toHaveLength(1)
		const [{ size, box }] = drawn
		expect(size[0]).toBeCloseTo(w, 1)
		expect(size[1]).toBeCloseTo(h, 1)
		expect([box.x, box.y]).toEqual([10, 10])
		expect(box.width).toBeCloseTo(w - 20)
		expect(box.height).toBeCloseTo(h - 20)
	}
)

it('starts a page of the same size for each range', async () => {
	await run({ orientation: 'landscape' }, 2)
	expect(drawn.map((d) => d.page)).toEqual([1, 2])
	expect(drawn[1]?.size).toEqual(drawn[0]?.size)
})

it('names the file', async () => {
	await run({ fileName: 'Costs' })
	expect(fileName).toMatch(/Costs\.pdf$/)
	await run({ fileName: '' })
	expect(fileName).toBe('spreadsheet.pdf')
})

// vim: ts=4
