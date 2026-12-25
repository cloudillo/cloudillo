// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Every editing operation on every kind of selection. A new operation gets a row in `OPS`, a new
// kind of selection an entry in `SELS`; a pair that writes nothing has to say why.

import { eachCell, getSheet } from '../crdt/doc'
import {
	applyStyle,
	clearStyle,
	deleteRows,
	merge,
	SPARE_MIN,
	SPARE_ROWS,
	setHyperlink,
	tailIds
} from '../crdt/mutations'
import { editRanges } from '../grid/edit-ranges'
import { applyFill, fillTarget } from '../grid/fill'
import type { Selection } from '../grid/selection'
import { rangeSel } from '../grid/sheet-layout'
import { COL_TAIL, ROW_TAIL } from '../grid/viewport'
import { clearClip, moveCells, pasteData, type Written } from '../io/clipboard'
import { sheetMerges } from '../layout/sheet-geometry'
import type { SheetId } from '../model/ids'
import type { RankRange } from '../model/range'
import type { SheetSession } from '../session/session'
import { userStep } from '../session/user-step'
import { replaceInCell } from '../ui/FindReplace'
import { activeCell, GRID_MENUS, type GridMenuZone, visibleItems } from '../ui/menus'
import { toggleFormat } from '../ui/Toolbar'
import { cellContents, cut, menuStubs, openSheet } from './helpers'

/** Size of a new sheet, and the last line that a header selection reaches */
const [ROWS, COLS] = [100, 26]
const [LAST_ROW, LAST_COL] = [ROWS + ROW_TAIL - 1, COLS + COL_TAIL - 1]

/** What `setup` merges: C5 has text under the first one */
const MERGE: RankRange = { r0: 3, c0: 1, r1: 4, c1: 2 } // B4:C5
const MERGE_2: RankRange = { r0: 0, c0: 3, r1: 1, c1: 4 } // D1:E2

const SELS = {
	'plain block': { r0: 0, c0: 0, r1: 1, c1: 1 },
	// its active cell is C5, under the merge: a peer or an undo can merge cells below a selection
	'block through a merge': { r0: 4, c0: 2, r1: 5, c1: 3 },
	'exactly a merge': MERGE,
	'cell past the last row': { r0: 104, c0: 0, r1: 104, c1: 0 },
	'block across the last row': { r0: 98, c0: 0, r1: 101, c1: 1 },
	'whole column': { r0: 0, c0: 1, r1: LAST_ROW, c1: 1 },
	'whole sheet': { r0: 0, c0: 0, r1: LAST_ROW, c1: LAST_COL }
} satisfies Record<string, RankRange>
type SelName = keyof typeof SELS

/** A block elsewhere to move onto the selection */
const OTHER: RankRange = { r0: 0, c0: 8, r1: 1, c1: 9 } // I1:J2

function setup() {
	clearClip()
	const t = openSheet()
	const { yDoc, sheet, put } = t
	const texts: [r: number, c: number, text: string][] = [
		[0, 0, 'v3'],
		[0, 1, 'vb1'],
		[1, 0, 'v1'],
		[1, 1, 'vb2'],
		[0, 3, 'vn'],
		[3, 1, 'vm'],
		[4, 2, 'vhidden'],
		[5, 2, 'vc'],
		[5, 3, 'vd'],
		[9, 6, 'vz'],
		[0, 8, 'vi'],
		[1, 9, 'vj'],
		[98, 0, 'v7'],
		[98, 1, 'vb99'],
		[99, 0, 'v5']
	]
	for (const [r, c, text] of texts) put(r, c, text)
	// one styled cell in every selection that has real cells
	for (const [r, c] of [
		[0, 0],
		[3, 1],
		[5, 3],
		[98, 0]
	]) {
		applyStyle(yDoc, sheet, { r0: r, c0: c, r1: r, c1: c }, { italic: true })
	}
	merge(yDoc, sheet, MERGE)
	merge(yDoc, sheet, MERGE_2)

	const live = () => {
		const sh = getSheet(yDoc, sheet)
		if (!sh) throw new Error('no sheet')
		return sh
	}
	// without the spare rows that the texts at the end added
	deleteRows(yDoc, sheet, ROWS, live().rowOrder.length - ROWS)
	/** The sheet without the lines appended at its end, which an undo keeps (`crdt/undo`) */
	const snapshot = () => {
		const json = live().map.toJSON()
		const tail = tailIds(yDoc)
		const own = (ids: string[]) => ids.filter((id) => !tail.has(id))
		const rows = Object.entries(json.cells as Record<string, object>)
		return {
			...json,
			rowOrder: own(json.rowOrder),
			colOrder: own(json.colOrder),
			cells: Object.fromEntries(rows.filter(([, cells]) => Object.keys(cells).length))
		}
	}
	const lengths = (): [number, number] => [live().rowOrder.length, live().colOrder.length]
	return { ...t, live, snapshot, lengths }
}

interface Target {
	s: SheetSession
	sheet: SheetId
	sel: Selection
	g: RankRange
}

interface Outcome {
	/** What the user gets to see instead of a change */
	notice?: unknown
	/** Where it wrote, when that is not the selection */
	to?: RankRange
}

interface Op {
	run(t: Target): Outcome | Promise<Outcome>
	/** Pairs that cannot be made in the UI, with the reason */
	skip?: Partial<Record<SelName, string>>
	/** Pairs that change nothing, silently, with the reason */
	nothing?: Partial<Record<SelName, string>>
	/** Pairs that change nothing and say so */
	refuses?: SelName[]
	/** Hides content under a merge on purpose */
	hides?: boolean
	/** Content gets new ids: what was under a merge may be under one elsewhere */
	moves?: boolean
	/** Most rows and columns afterwards; default: enough for the selection and `to` */
	max?(g: RankRange): [rows: number, cols: number]
}

/** A menu item as a click runs it: a disabled one does nothing */
const menu =
	(zone: GridMenuZone, id: string): Op['run'] =>
	async ({ s, sheet, sel }) => {
		const item = GRID_MENUS[zone].find((i) => i.id === id)
		if (!item) throw new Error(`no menu item ${id}`)
		let notice: unknown
		const ctx = {
			...menuStubs,
			session: s,
			sheetId: sheet,
			sel,
			askNumber: async () => 77,
			showNotice: (n: unknown) => {
				notice = n
			}
		}
		if (!item.disabled?.(ctx)) await item.run(ctx)
		return { notice }
	}

const written = (w: Written): Outcome => (w === 'past-end' ? { notice: w } : { to: w ?? undefined })

/** Where a selection moves: onto G10, or as far as whole lines can go */
function dest(g: RankRange) {
	if (g.r1 < LAST_ROW) return { r: 9, c: 6 }
	return g.c1 < LAST_COL ? { r: 0, c: 6 } : { r: 1, c: 0 }
}
/** `g` at its `dest`: only its real cells need room there */
function moved(g: RankRange, w: Written): Outcome {
	if (w === 'past-end') return { notice: w }
	const { r, c } = dest(g)
	const r1 = Math.min(g.r1, ROWS - 1) + r - g.r0
	const c1 = Math.min(g.c1, COLS - 1) + c - g.c0
	return { to: { r0: r, c0: c, r1, c1 } }
}
const corner = (g: RankRange) => ({ r: g.r0, c: g.c0 })

const fill = ({ s, sheet, sel, g }: Target, r: number, c: number): Outcome => {
	const to = fillTarget(g, r, c)
	applyFill(s, sheet, sel, g, to)
	return { to }
}

const height = (g: RankRange) => Math.min(g.r1 - g.r0 + 1, ROWS)
const width = (g: RankRange) => Math.min(g.c1 - g.c0 + 1, COLS)

const OPS: Record<string, Op> = {
	type: {
		// `start` and `write` of `useCellEdit`: under a merge, the cell that shows is edited
		run: ({ s, sheet, sel }) => {
			const { r, c } = sel.active
			const m = sheetMerges(s, sheet)?.mergeAt(r, c)
			const at = m ? corner(m) : { r, c }
			const res = userStep(s, sheet, sel, () =>
				s.commitInput(sheet, at.r, at.c, 'new', { validate: true })
			)
			return { notice: res?.error ?? res?.notice }
		}
	},
	clear: {
		run: menu('cell', 'clear'),
		nothing: { 'cell past the last row': 'blank' }
	},
	'paste a text': {
		run: ({ s, sheet, sel }) => written(pasteData(s, sheet, sel, { text: 'new' }))
	},
	'paste a block': {
		run: ({ s, sheet, sel }) => written(pasteData(s, sheet, sel, { text: 'p\tq\nr\ts' }))
	},
	'cut and paste': {
		run: ({ s, sheet, g }) => {
			// blank cells have no text: the paste knows them by this mark
			const data = { ...cut(s, sheet, g), html: 'data-calcillo' }
			const { r, c } = dest(g)
			const at = rangeSel(sheet, { r0: r, c0: c, r1: r, c1: c })
			return moved(g, pasteData(s, sheet, at, data))
		},
		moves: true
	},
	'cut and paste onto it': {
		run: ({ s, sheet, sel }) => {
			const data = { ...cut(s, sheet, OTHER), html: 'data-calcillo' }
			return written(pasteData(s, sheet, sel, data))
		},
		moves: true
	},
	'drag-move': {
		run: ({ s, sheet, sel, g }) => moved(g, moveCells(s, sheet, sel, g, dest(g))),
		moves: true
	},
	'drag-move onto it': {
		run: ({ s, sheet, g }) =>
			written(moveCells(s, sheet, rangeSel(sheet, OTHER), OTHER, corner(g))),
		moves: true
	},
	'fill down': {
		// from the plain block it ends in the middle of B4:C5
		run: (t) => fill(t, t.g.r1 + 3, t.g.c1),
		skip: {
			'whole column': 'there is nothing below it',
			'whole sheet': 'there is nothing below it'
		},
		nothing: { 'cell past the last row': 'the source is blank, and so is the target' }
	},
	'fill right': {
		// from the plain block it covers D1:E2, from the column B4:C5 in part
		run: (t) => fill(t, t.g.r1, t.g.c1 + 3),
		skip: { 'whole sheet': 'there is nothing to the right of it' },
		nothing: { 'cell past the last row': 'the source is blank, and so is the target' }
	},
	sort: {
		run: menu('cell', 'sort-asc'),
		nothing: { 'cell past the last row': 'one row: the item is disabled' },
		refuses: ['block through a merge', 'exactly a merge', 'whole column', 'whole sheet']
	},
	bold: {
		run: ({ s, sheet, sel }) => {
			toggleFormat(s, sheet, sel, 'bold')
			return {}
		}
	},
	'clear formatting': {
		// inline in the toolbar
		run: ({ s, sheet, sel }) => {
			editRanges(s, sheet, sel, (g) => clearStyle(s.yDoc, sheet, g))
			return {}
		},
		nothing: { 'cell past the last row': 'it has no style' }
	},
	merge: {
		run: menu('cell', 'merge'),
		nothing: {
			'exactly a merge': 'it is merged already',
			'cell past the last row': 'one cell is no merge'
		},
		hides: true
	},
	unmerge: {
		run: menu('cell', 'unmerge'),
		nothing: {
			'plain block': 'no merge in it',
			'cell past the last row': 'no merge in it',
			'block across the last row': 'no merge in it'
		}
	},
	// past the end the new row goes after the last real one, not to the selected place: all of
	// the rows there are blank, so this looks the same
	'insert row': {
		run: menu('cell', 'insert-row'),
		max: (g) => [ROWS + height(g), COLS]
	},
	'insert column': {
		run: menu('cell', 'insert-col'),
		max: (g) => [ROWS, COLS + width(g)]
	},
	'delete row': {
		run: menu('cell', 'delete-row'),
		nothing: { 'cell past the last row': 'there is no such row yet' },
		max: () => [ROWS, COLS]
	},
	'delete column': {
		run: menu('cell', 'delete-col'),
		max: () => [ROWS, COLS]
	},
	'resize row': { run: menu('row', 'resize') },
	'resize column': { run: menu('col', 'resize') },
	'hide row': { run: menu('row', 'hide') },
	'hide column': { run: menu('col', 'hide') },
	'freeze rows': { run: menu('row', 'freeze') },
	'freeze columns': { run: menu('col', 'freeze') },
	hyperlink: {
		// `linkOpener` and `saveLink` of `useSheetDialogs`
		run: ({ s, sheet, sel }) => {
			const cell = activeCell(s, sheet, sel)
			if (cell) {
				userStep(s, sheet, sel, () =>
					setHyperlink(s.yDoc, sheet, cell.row, cell.col, { url: 'https://example.com' })
				)
			}
			return {}
		},
		nothing: { 'cell past the last row': 'the menu item is disabled there' }
	}
	// "replace all" does not look at the selection: it has a test of its own below
}

/** Text written into the last existing rows adds spare rows below it */
const atEnd = (g: RankRange) => g.r0 >= ROWS - SPARE_MIN && g.r0 < ROWS

/** Rows and columns that writing `ranges` needs; whole lines mean the real ones */
const needs = (ranges: RankRange[]): [number, number] => [
	Math.max(
		ROWS,
		...ranges.map((g) => (g.r1 >= LAST_ROW ? 0 : atEnd(g) ? ROWS + SPARE_ROWS : g.r1 + 1))
	),
	Math.max(COLS, ...ranges.map((g) => (g.c1 >= LAST_COL ? 0 : g.c1 + 1)))
]

for (const [opName, op] of Object.entries(OPS)) {
	describe(opName, () => {
		const names = (Object.keys(SELS) as SelName[]).filter((name) => !op.skip?.[name])

		test.each(names)('%s', async (name) => {
			const { s, sheet, snapshot, lengths } = setup()
			const g: RankRange = SELS[name]
			const before = snapshot()
			const contents = cellContents(s, sheet)
			expect(lengths()).toEqual([ROWS, COLS])

			const { notice, to } = await op.run({ s, sheet, sel: rangeSel(sheet, g), g })

			// 1. no new content under a merge
			const same = (x: (typeof contents)[number]) =>
				op.moves ? x.content : `${x.key} ${x.content}`
			const known = new Set(contents.filter((x) => op.hides || x.covered).map(same))
			const hidden = cellContents(s, sheet).filter((x) => x.covered)
			expect(hidden.filter((x) => !known.has(same(x)))).toEqual([])

			// 2. a change, or a notice, or a reason in the table
			if (op.nothing?.[name] || op.refuses?.includes(name)) {
				expect(snapshot()).toEqual(before)
				expect(!!notice).toBe(!op.nothing?.[name])
				expect(lengths()).toEqual([ROWS, COLS])
				return
			}
			expect(notice).toBeUndefined()
			expect(snapshot()).not.toEqual(before)

			// 3. no more new lines than needed
			const [rows, cols] = lengths()
			const [maxRows, maxCols] = op.max?.(g) ?? needs(to ? [g, to] : [g])
			expect(rows).toBeLessThanOrEqual(maxRows)
			expect(cols).toBeLessThanOrEqual(maxCols)

			// 4. one undo takes it all back
			s.undo.undo()
			expect(snapshot()).toEqual(before)
		})
	})
}

test('replace all: also the text under a merge, and nothing else gets there', () => {
	const { s, sheet, live, snapshot, lengths, show } = setup()
	const before = snapshot()
	const covered = () => cellContents(s, sheet).filter((x) => x.covered)
	const keys = covered().map((x) => x.key)
	// `commit` in `FindReplace`, on every stored cell as `findAll` gives them
	const opts = {
		query: 'v',
		workbook: false,
		formulas: true,
		matchCase: false,
		wholeCell: false
	}
	userStep(s, sheet, null, () => {
		for (const [row, col] of Array.from(eachCell(live()))) {
			replaceInCell(s, { sheetId: sheet, row, col }, opts, 'w')
		}
	})
	expect([show(0, 0), show(3, 1), show(4, 2), show(99, 0)]).toEqual(['w3', 'wm', 'whidden', 'w5'])
	expect(covered().map((x) => x.key)).toEqual(keys)
	// row 98, the first of the last rows it writes, gets the spare rows
	expect(lengths()).toEqual([98 + 1 + SPARE_ROWS, COLS])
	s.undo.undo()
	expect(snapshot()).toEqual(before)
})

test('deleting the first row of a merge deletes its text, and the merge stays', () => {
	const { s, yDoc, sheet, show } = setup()
	deleteRows(yDoc, sheet, MERGE.r0, 1)
	expect(sheetMerges(s, sheet)?.ranges).toContainEqual({ ...MERGE, r1: MERGE.r0 })
	expect(show(MERGE.r0, MERGE.c0)).toBe('')
	// what was hidden stays hidden
	expect(
		cellContents(s, sheet)
			.filter((x) => x.covered)
			.map((x) => x.content)
	).toEqual([expect.stringContaining('vhidden')])
})

test('a viewer gets no menu item that writes', () => {
	const ids = (zone: GridMenuZone) => visibleItems(GRID_MENUS[zone], true).map((i) => i.id)
	expect(ids('row')).toEqual(['copy'])
	expect(ids('col')).toEqual(['copy'])
	expect(ids('cell')).toEqual([
		'copy',
		'cond-format',
		'validation',
		'open-link',
		'find',
		'copy-embed-link',
		'export-pdf'
	])
})

// vim: ts=4
