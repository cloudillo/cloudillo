// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The check of an upgrade: silent on the converter's real output, loud on every kind of loss

import * as Y from 'yjs'

import { getSheet, getWorkbook } from '../crdt/doc'
import { checkConversion } from '../io/legacy-check'
import { convertLegacy } from '../io/legacy-v1'
import {
	type ColId,
	generateNameId,
	generateRowIds,
	type NameId,
	type RowId,
	type SheetId
} from '../model/ids'

// No @types/node in this package
declare const process: {
	cwd(): string
	getBuiltinModule(id: 'node:fs'): { readFileSync(path: string, encoding: 'utf8'): string }
}

interface Expected {
	sheets: {
		id: SheetId
		rowOrder: RowId[]
		colOrder: ColId[]
		cells: { r: number; c: number; f?: string }[]
	}[]
	names: Record<string, unknown>
}

const NAMES_WARNING = 'Some named ranges could not be imported'

function load(name: string) {
	const path = `${process.cwd()}/src/__tests__/fixtures/v1/${name}.json`
	const json = JSON.parse(process.getBuiltinModule('node:fs').readFileSync(path, 'utf8'))
	const src = new Y.Doc()
	Y.applyUpdate(
		src,
		Uint8Array.from(atob(json.update), (ch) => ch.charCodeAt(0))
	)
	const target = new Y.Doc()
	const { warnings } = convertLegacy(src, target, 'en')
	return { src, target, warnings, expected: json.expected as Expected }
}

it.each(['basic', 'structure', 'formulas', 'xlsx', 'unstamped'])(
	'finds nothing in the conversion of %s',
	(name) => {
		const { src, target, warnings } = load(name)
		expect(checkConversion(src, target, warnings)).toEqual([])
	},
	30_000
)

it.each([
	['no segments', []],
	['only unusable segments', [null, 'x']],
	['only empty segments', [{ v: '' }]]
])('keeps the plain value of a rich-text cell with %s', (_name, s) => {
	const { src, expected } = load('formulas')
	const { id, rowOrder, colOrder } = expected.sheets[0]
	const sheet = src.getMap('sheets').get(id) as Y.Map<unknown>
	const row = new Y.Map<unknown>()
	row.set(colOrder[0], { v: 'plain', ct: { t: 'inlineStr', s } })
	row.set(colOrder[1], { ct: { t: 'inlineStr', s } })
	const rows = sheet.get('rows') as Y.Map<unknown>
	rows.set(rowOrder[0], row)

	const target = new Y.Doc()
	const { warnings } = convertLegacy(src, target, 'en')
	const cells = getSheet(target, id)?.cells.get(rowOrder[0])
	expect(cells?.get(colOrder[0])).toEqual({ v: 'plain' })
	expect(cells?.has(colOrder[1])).toBe(false)
	expect(checkConversion(src, target, warnings)).toEqual([])
})

describe('a damaged conversion', () => {
	/** `formulas` converted, with the id of its first formula cell */
	function setup() {
		const loaded = load('formulas')
		const { src, target, warnings, expected } = loaded
		const old = expected.sheets.find((s) => s.cells.some((c) => c.f !== undefined))
		const cell = old?.cells.find((c) => c.f !== undefined)
		const sheet = old && getSheet(target, old.id)
		if (!old || !cell || !sheet) throw new Error('no formula in the fixture')
		return {
			...loaded,
			sheet,
			row: old.rowOrder[cell.r],
			col: old.colOrder[cell.c],
			check: (w = warnings) => checkConversion(src, target, w)
		}
	}

	it('a dropped cell', () => {
		const { sheet, row, col, check } = setup()
		sheet.cells.get(row)?.delete(col)
		expect(check()).toEqual([expect.stringContaining('cells lost: 1,')])
	})

	it('a formula turned into a value', () => {
		const { sheet, row, col, check } = setup()
		sheet.cells.get(row)?.set(col, { v: 1 })
		expect(check()).toEqual([expect.stringContaining('formulas turned into values: 1,')])
	})

	it('a missing sheet', () => {
		const { target, sheet, check } = setup()
		getWorkbook(target).sheets.delete(sheet.id)
		expect(check()).toEqual([`Sheet ${sheet.id} is missing`])
	})

	it('a reordered axis, but not a longer one', () => {
		const { sheet, check } = setup()
		sheet.rowOrder.push(generateRowIds(1))
		expect(check()).toEqual([])
		const [first] = sheet.rowOrder.toArray()
		sheet.rowOrder.delete(0)
		sheet.rowOrder.insert(1, [first])
		expect(check()).toEqual([expect.stringContaining('the rows differ')])
		const [col] = sheet.colOrder.toArray()
		sheet.colOrder.delete(0)
		sheet.colOrder.insert(1, [col])
		expect(check()).toContainEqual(expect.stringContaining('the columns differ'))
	})

	it('a lost name, even beside one that the converter warned about', () => {
		const { src, target, expected, check } = setup()
		src.getMap('names').set(generateNameId(), { name: 'Broken' })
		expect(check([NAMES_WARNING])).toEqual([])
		expect(check([])).toEqual(['Named ranges lost: 1'])
		getWorkbook(target).names.delete(Object.keys(expected.names)[0] as NameId)
		expect(check([NAMES_WARNING])).toEqual(['Named ranges lost: 1'])
	})
})

// vim: ts=4
