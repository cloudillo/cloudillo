// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Test setup the suites share

import * as Y from 'yjs'

import {
	eachCell,
	ensureWorkbook,
	getSheet,
	readLink,
	readSheetAxis,
	readSheetOrder
} from '../crdt/doc'
import { cutSelection } from '../io/clipboard'
import { sheetMerges } from '../layout/sheet-geometry'
import {
	type CellKey,
	type ColId,
	cellKey,
	type RowId,
	type SheetId,
	splitCellKey
} from '../model/ids'
import type { RankRange } from '../model/range'
import { createSheetSession, type Scheduler, type SheetSession } from '../session/session'
import type { GridMenuCtx } from '../ui/menus'

/** Seeded random numbers in [0, 1), so a fuzz run can be repeated */
export function mulberry32(seed: number): () => number {
	let a = seed >>> 0
	return () => {
		a = (a + 0x6d2b79f5) >>> 0
		let t = a
		t = Math.imul(t ^ (t >>> 15), t | 1)
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296
	}
}

/** Runs at once, instead of on the next frame */
export const sync: Scheduler = (fn) => {
	fn()
	return () => {}
}

const sessions: SheetSession[] = []
afterEach(() => {
	for (const s of sessions.splice(0)) s.dispose()
})

/** A session on the first sheet of `yDoc` (default: a new document), disposed after the test */
export function openSheet({
	schedule = sync,
	locale = 'en',
	yDoc = new Y.Doc()
}: {
	schedule?: Scheduler
	locale?: string
	yDoc?: Y.Doc
} = {}) {
	ensureWorkbook(yDoc, locale)
	const sheet = readSheetOrder(yDoc)[0] as SheetId
	const s = createSheetSession(yDoc, { locale, schedule })
	sessions.push(s)
	const ids = (r: number, c: number) => {
		const sh = getSheet(yDoc, sheet)
		if (!sh) throw new Error('no sheet')
		const ax = readSheetAxis(sh)
		return { row: ax.rows.idAt(r) as RowId, col: ax.cols.idAt(c) as ColId }
	}
	const put = (r: number, c: number, text: string) => s.commitInput(sheet, r, c, text)
	const show = (r: number, c: number) => {
		const { row, col } = ids(r, c)
		return s.display(sheet, row, col).text
	}
	const formula = (r: number, c: number) => {
		const { row, col } = ids(r, c)
		return s.formulaText(sheet, row, col)
	}
	return { yDoc, s, sheet, ids, put, show, formula }
}

/** `cutSelection` in the node env: just enough DOM for the clipboard HTML */
export function cut(s: SheetSession, sheet: SheetId, range: RankRange) {
	const el = () => ({ dataset: {}, style: {}, appendChild() {}, outerHTML: '' })
	const g = globalThis as { document?: unknown }
	g.document = { createElement: el }
	try {
		return cutSelection(s, sheet, range)
	} finally {
		g.document = undefined
	}
}

/** The `GridMenuCtx` callbacks that only open or copy something */
export const menuStubs = {
	clipboard: { cut() {}, copy() {}, paste() {} },
	openCondFormat() {},
	openValidation() {},
	openFind() {},
	exportPdf() {}
} satisfies Partial<GridMenuCtx>

/** Every cell with an input or a hyperlink; `covered`: hidden under a merge */
export function cellContents(s: SheetSession, sheetId: SheetId) {
	const sh = getSheet(s.yDoc, sheetId)
	const merges = sheetMerges(s, sheetId)
	if (!sh || !merges) throw new Error('no sheet')
	const { rows, cols } = readSheetAxis(sh)
	const keys = new Set<CellKey>(Array.from(eachCell(sh), ([row, col]) => cellKey(row, col)))
	for (const key of sh.hyperlinks.keys()) keys.add(key as CellKey)
	return Array.from(keys, (key) => {
		const { row, col } = splitCellKey(key)
		return {
			key,
			content: JSON.stringify([s.input(sheetId, row, col), readLink(sh, key)]),
			covered: merges.isCovered(rows.rankOf(row), cols.rankOf(col))
		}
	})
}
