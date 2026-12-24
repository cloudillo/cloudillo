// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Finds content that the 0/1 → 2 conversion lost. It reads the old layout by itself and must import
// nothing from `legacy-v1.ts`: sharing code would hide the same bug twice. Styles, number formats
// and literal values are not compared; that would be a second converter.

import * as Y from 'yjs'

import { getSheet, readCell, readNames, readSheetOrder } from '../crdt/doc'
import { formatCellA1 } from '../model/a1'
import type { ColId, NameId, RowId, SheetId } from '../model/ids'

/** The converter gives this once, however many names it drops */
const NAMES_WARNING = 'Some named ranges could not be imported'

/** An old sheet: its axes, and its `rows` map (row id → column id → cell) */
interface OldSheet {
	rows: string[]
	cols: string[]
	cells: unknown
}

type Fields = Record<string, unknown>

const isObject = (v: unknown): v is Fields => typeof v === 'object' && v !== null
const isFilled = (v: unknown) => v !== undefined && v !== null && v !== ''

/** The usable old sheets: listed in `sheetOrder`, with both axes */
function readOldSheets(src: Y.Doc): Map<string, OldSheet> {
	const out = new Map<string, OldSheet>()
	for (const id of src.getArray<string>('sheetOrder').toArray()) {
		const map = src.getMap('sheets').get(id)
		if (!(map instanceof Y.Map)) continue
		const rows = map.get('rowOrder')
		const cols = map.get('colOrder')
		if (!(rows instanceof Y.Array) || !(cols instanceof Y.Array)) continue
		out.set(id, { rows: rows.toArray(), cols: cols.toArray(), cells: map.get('rows') })
	}
	return out
}

const isFormula = (cell: Fields) => typeof cell.f === 'string' && cell.f.trim() !== ''

function hasContent(cell: Fields): boolean {
	if (isFormula(cell) || isFilled(cell.v)) return true
	const ct = cell.ct
	return (
		isObject(ct) &&
		ct.t === 'inlineStr' &&
		Array.isArray(ct.s) &&
		ct.s.some((seg) => isObject(seg) && isFilled(seg.v))
	)
}

/** The converter may append ids to an axis, never move or drop one */
const startsWith = (axis: readonly string[], old: readonly string[]) =>
	old.every((id, i) => axis[i] === id)

const isSoundName = (n: unknown, sheets: ReadonlyMap<string, unknown>) =>
	isObject(n) &&
	[n.sheetId, n.r0, n.c0, n.r1, n.c1, n.name].every((v) => typeof v === 'string') &&
	sheets.has(n.sheetId as string)

/**
 * What `target`, the conversion of the old-layout `src`, lacks: one line per problem and sheet, in
 * English, empty when nothing is missing. `warnings` are the converter's own. Writes to neither.
 */
export function checkConversion(src: Y.Doc, target: Y.Doc, warnings: readonly string[]): string[] {
	const findings: string[] = []
	const oldSheets = readOldSheets(src)
	const newIds = new Set<string>(readSheetOrder(target))

	for (const [id, old] of oldSheets) {
		const sheet = newIds.has(id) ? getSheet(target, id as SheetId) : null
		if (!sheet) {
			findings.push(`Sheet ${id} is missing`)
			continue
		}
		const label = `Sheet "${sheet.name}"`
		if (!startsWith(sheet.rowOrder.toArray(), old.rows)) {
			findings.push(`${label}: the rows differ`)
		}
		if (!startsWith(sheet.colOrder.toArray(), old.cols)) {
			findings.push(`${label}: the columns differ`)
		}

		const rowRank = new Map(old.rows.map((row, i) => [row, i]))
		const colRank = new Map(old.cols.map((col, i) => [col, i]))
		const lost: string[] = []
		const flattened: string[] = []
		for (const [rowId, row] of old.cells instanceof Y.Map ? old.cells.entries() : []) {
			const r = rowRank.get(rowId)
			if (r === undefined || !(row instanceof Y.Map)) continue
			for (const [colId, cell] of row.entries()) {
				const c = colRank.get(colId)
				if (c === undefined || !isObject(cell) || !hasContent(cell)) continue
				const input = readCell(sheet, rowId as RowId, colId as ColId)
				if (!input) lost.push(formatCellA1({ row: r, col: c }))
				else if (isFormula(cell) && !('f' in input)) {
					flattened.push(formatCellA1({ row: r, col: c }))
				}
			}
		}
		if (lost.length) findings.push(`${label}: cells lost: ${lost.length}, e.g. ${lost[0]}`)
		if (flattened.length) {
			findings.push(
				`${label}: formulas turned into values: ${flattened.length}, e.g. ${flattened[0]}`
			)
		}
	}

	// The warning covers only names that cannot be read, so it does not excuse a sound one
	const newNames = readNames(target)
	const warned = warnings.includes(NAMES_WARNING)
	let lostNames = 0
	for (const [id, n] of src.getMap('names').entries()) {
		if (newNames.has(id as NameId)) continue
		if (!warned || isSoundName(n, oldSheets)) lostNames++
	}
	if (lostNames) findings.push(`Named ranges lost: ${lostNames}`)
	return findings
}

// vim: ts=4
