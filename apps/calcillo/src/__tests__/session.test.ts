// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as Y from 'yjs'

import {
	eachCell,
	ensureWorkbook,
	getSheet,
	getWorkbook,
	readCodecCtx,
	readSheetAxis
} from '../crdt/doc'
import {
	addCFRule,
	addSheet,
	applyStyle,
	deleteRows,
	insertRows,
	setCells,
	setHidden
} from '../crdt/mutations'
import { USER_ORIGIN } from '../crdt/origins'
import { engineKey } from '../engine/deps'
import { patchSelection, wholeLines } from '../grid/edit-ranges'
import { syncEdit } from '../grid/ref-pointing'
import { initialSelection } from '../grid/selection'
import { DEFAULT_ROWS } from '../model/axis'
import type { CellInput, DeltaOp } from '../model/cell'
import { type ColId, cellKey, type RowId } from '../model/ids'
import type { RankRange } from '../model/range'
import { createSheetSession, type SessionDirty, type SheetSession } from '../session/session'
import { userStep } from '../session/user-step'
import { replaceInCell } from '../ui/FindReplace'
import { GRID_MENUS, type GridMenuCtx, TAB_MENU, type TabMenuCtx } from '../ui/menus'
import { menuStubs, mulberry32, openSheet, sync } from './helpers'

/** `locale` is the document's: the session is always 'en' */
function setup(schedule = sync, locale = 'en') {
	const yDoc = new Y.Doc()
	ensureWorkbook(yDoc, locale)
	const { s: session, ...rest } = openSheet({ yDoc, schedule })
	return { session, ...rest }
}

/** A scheduler that runs nothing by itself: the test takes the callbacks from `queue` */
function manual() {
	const queue: (() => void)[] = []
	const schedule = (fn: () => void) => {
		queue.push(fn)
		return () => {}
	}
	return { queue, schedule }
}

let s: SheetSession | undefined
afterEach(() => {
	s?.dispose()
	s = undefined
})

describe('SheetSession', () => {
	test('literals, formulas and recalc', () => {
		const t = setup()
		s = t.session
		t.put(0, 0, '2')
		t.put(1, 0, '3')
		expect(t.put(2, 0, '=SUM(A1:A2)')).toEqual({})
		expect(t.show(2, 0)).toBe('5')
		t.put(0, 0, '10')
		expect(t.show(2, 0)).toBe('13')
		const { row, col } = t.ids(2, 0)
		expect(t.session.formulaText(t.sheet, row, col)).toBe('=SUM(A1:A2)')
		expect(t.session.input(t.sheet, row, col)).toHaveProperty('f')
	})

	test('an edit left open while a peer inserts a row stores what it showed', () => {
		const t = setup()
		s = t.session
		t.put(9, 1, '=SUM(A1:A5)')
		const ctx = readCodecCtx(t.yDoc, t.sheet)
		const { row, col } = t.ids(9, 1)
		const orig = t.session.formulaText(t.sheet, row, col)
		const edit = { text: `${orig}+A1`, orig, caret: 0, ctx }
		t.yDoc.transact(() => insertRows(t.yDoc, t.sheet, 0, 1), 'peer')
		const { text } = syncEdit(edit, readCodecCtx(t.yDoc, t.sheet))
		expect(t.session.commitInput(t.sheet, row, col, text)).toEqual({})
		expect(t.session.formulaText(t.sheet, row, col)).toBe('=SUM(A2:A6)+A2')
	})

	test('looking for the implied format of nested long sums stops early', () => {
		const t = setup()
		s = t.session
		t.put(0, 0, '1')
		for (let r = 1; r < 6; r++) t.put(r, 0, `=${Array(40).fill(`A${r}`).join('+')}`)
		const t0 = performance.now()
		expect(t.show(5, 0)).toBe(String(40 ** 5))
		expect(performance.now() - t0).toBeLessThan(1000)
	})

	test('a formula with a date result shows as a date, unless its cell sets a format', () => {
		const t = setup()
		s = t.session
		t.put(0, 0, '1/31/2026')
		t.put(1, 0, '1/1/2026')
		// typed dates store a format of their own; these two are dates by type only
		for (const r of [0, 1]) {
			const { row, col } = t.ids(r, 0)
			getSheet(t.yDoc, t.sheet)?.styles.delete(cellKey(row, col))
		}
		const show = (text: string) => {
			t.put(5, 5, text)
			return t.show(5, 5)
		}
		expect(show('=TODAY()')).toMatch(/^\d+\/\d+\/\d{4}$/)
		expect(show('=NOW()')).toMatch(/^\d+\/\d+\/\d{4} \d+:\d\d$/)
		expect(show('=DATE(2026,1,1)')).toBe('1/1/2026')
		expect(show('=TIME(9,30,0)')).toBe('9:30')
		expect(show('=A1+30')).toBe('3/2/2026')
		expect(show('=+A1')).toBe('1/31/2026')
		expect(show('=A1-A2')).toBe('30')
		expect(show('=YEAR(A1)')).toBe('2026')
		// nothing is stored, and an explicit format wins
		const { row, col } = t.ids(5, 5)
		expect(getSheet(t.yDoc, t.sheet)?.styles.has(cellKey(row, col))).toBe(false)
		applyStyle(t.yDoc, t.sheet, { r0: 5, c0: 5, r1: 5, c1: 5 }, { numFmt: '0' })
		expect(show('=DATE(2026,1,1)')).toBe('46023')
		// a reference takes the format of its target, through a few formulas
		applyStyle(t.yDoc, t.sheet, { r0: 0, c0: 0, r1: 0, c1: 0 }, { numFmt: 'yyyy-mm-dd' })
		t.put(2, 3, '=A1')
		for (let r = 3; r < 9; r++) t.put(r, 3, `=D${r}`)
		expect(t.show(2, 3)).toBe('2026-01-31')
		expect(t.show(6, 3)).toBe('2026-01-31')
		expect(t.show(8, 3)).toBe('46053')
	})

	test('a malformed document locale falls back to the own one', () => {
		for (const bad of ['constructor', 'toString', 'en_US', 'en-a', 5]) {
			const t = setup()
			t.put(0, 0, 'text')
			t.put(1, 0, '1.5')
			getWorkbook(t.yDoc).meta.set('locale', bad)
			const { row, col } = t.ids(0, 0)
			expect(t.session.locale()).toBe('en')
			expect(t.session.formulaText(t.sheet, row, col)).toBe('text')
			expect(t.show(0, 0)).toBe('text')
			expect(t.show(1, 0)).toBe('1.5')
			getWorkbook(t.yDoc).meta.set('locale', 'hu')
			expect(t.show(1, 0)).toBe('1,5')
			t.session.dispose()
		}
	})

	test('SUBTOTAL skips nested subtotals and, from 101 on, hidden rows', () => {
		const t = setup()
		s = t.session
		t.put(0, 0, '1')
		t.put(1, 0, '2')
		t.put(2, 0, '=SUBTOTAL(9,A1:A2)')
		t.put(3, 0, '4')
		t.put(4, 0, '=SUBTOTAL(9,A1:A4)')
		t.put(5, 0, '=SUBTOTAL(109,A1:A4)')
		t.put(6, 0, '=A6*10')
		t.put(7, 0, '=SUM(A1:A4)')
		const shown = () => [2, 4, 5, 6, 7].map((r) => t.show(r, 0))
		expect(shown()).toEqual(['3', '7', '7', '70', '10'])
		const hide = (hidden: boolean) =>
			setHidden(t.yDoc, t.sheet, 'row', [t.ids(1, 0).row], hidden)
		hide(true)
		expect(shown()).toEqual(['3', '7', '5', '50', '10'])
		hide(false)
		expect(shown()).toEqual(['3', '7', '7', '70', '10'])
	})

	test('a row comes and goes with its formulas', () => {
		const t = setup()
		s = t.session
		t.put(0, 0, '2')
		t.put(1, 0, '=A1*10')
		t.put(4, 0, '=SUM(A1:A2)')
		const from = t.ids(1, 0)
		const input = t.session.input(t.sheet, from.row, from.col) as CellInput

		// a peer's row arrives together with its cells
		const peer = new Y.Doc()
		Y.applyUpdate(peer, Y.encodeStateAsUpdate(t.yDoc))
		const [row] = insertRows(peer, t.sheet, 1, 1)
		setCells(peer, t.sheet, [{ row, col: from.col, input }])
		Y.applyUpdate(t.yDoc, Y.encodeStateAsUpdate(peer, Y.encodeStateVector(t.yDoc)), 'peer')
		expect([t.show(1, 0), t.show(5, 0)]).toEqual(['20', '42'])

		userStep(t.session, t.sheet, null, () => deleteRows(t.yDoc, t.sheet, 1, 1))
		expect(t.show(4, 0)).toBe('22')
		expect(t.session.value(t.sheet, row, from.col)).toBeNull()
		t.session.undo.undo()
		expect([t.show(1, 0), t.show(5, 0)]).toEqual(['20', '42'])
	})

	test('after random row changes every value is that of a new session', () => {
		// each column reads only the ones before it: no cycles
		const texts = [
			['1', '2', '30'],
			['=SUM(A1:A8)', '=SUBTOTAL(109,A2:A9)', '=A3*2'],
			['=SUM(A1:B9)', '=SUBTOTAL(109,B1:B6)', '=B4+1']
		]
		for (const seed of [1, 2, 3, 5, 8, 13]) {
			const rnd = mulberry32(seed)
			const int = (n: number) => Math.floor(rnd() * n)
			const t = openSheet()
			const peer = new Y.Doc()
			const exchange = () => {
				const missing = Y.encodeStateAsUpdate(t.yDoc, Y.encodeStateVector(peer))
				Y.applyUpdate(peer, missing, 'peer')
				Y.applyUpdate(
					t.yDoc,
					Y.encodeStateAsUpdate(peer, Y.encodeStateVector(t.yDoc)),
					'peer'
				)
			}
			for (let r = 0; r < 10; r++) {
				for (let c = 0; c < 3; c++) t.put(r, c, texts[c][int(3)])
			}
			exchange()
			// also cells that are gone by now: the engine must not keep a value for them
			const seen = new Map<string, { row: RowId; col: ColId }>()
			const values = (x: SheetSession) =>
				Array.from(seen, ([key, { row, col }]) => [key, x.value(t.sheet, row, col)])

			for (let i = 0; i < 60; i++) {
				const doc = int(3) === 0 ? peer : t.yDoc
				const sheet = getSheet(doc, t.sheet)
				if (!sheet) throw new Error('no sheet')
				const r = int(12)
				const c = int(3)
				const step = (fn: () => void) => userStep(t.s, t.sheet, null, fn)
				const op = int(8)
				if (op === 0) {
					// the new row gets a cell in the same transaction
					step(() =>
						doc.transact(() => {
							const col = sheet.colOrder.get(c)
							const input = sheet.cells.get(sheet.rowOrder.get(r))?.get(col) ?? null
							const [row] = insertRows(doc, t.sheet, int(12), 1 + int(3))
							setCells(doc, t.sheet, [{ row, col, input }])
						}, USER_ORIGIN)
					)
				} else if (op === 1) step(() => deleteRows(doc, t.sheet, r, 1 + int(3)))
				else if (op === 2) {
					step(() =>
						setHidden(doc, t.sheet, 'row', [sheet.rowOrder.get(r)], int(2) === 0)
					)
				} else if (op === 3) t.s.undo.undo()
				else if (op === 4) t.s.undo.redo()
				else if (op === 5) exchange()
				else step(() => t.put(r, c, texts[c][int(3)]))

				const now = getSheet(t.yDoc, t.sheet)
				if (!now) throw new Error('no sheet')
				for (const [row, col] of eachCell(now)) seen.set(cellKey(row, col), { row, col })
				const fresh = createSheetSession(t.yDoc, { locale: 'en', schedule: sync })
				expect([seed, i, op, values(t.s)]).toEqual([seed, i, op, values(fresh)])
				fresh.dispose()
			}
		}
	})

	test('a formula stored without its = is edited with one', () => {
		const t = setup()
		s = t.session
		const { row, col } = t.ids(0, 0)
		setCells(t.yDoc, t.sheet, [{ row, col, input: { f: '1+2' } }])
		expect(t.show(0, 0)).toBe('3')
		expect(t.session.formulaText(t.sheet, row, col)).toBe('=1+2')
	})

	test('parse errors store nothing', () => {
		const t = setup()
		s = t.session
		expect(t.put(0, 0, '=SUM(').error).toBeTruthy()
		const { row, col } = t.ids(0, 0)
		expect(t.session.input(t.sheet, row, col)).toBeUndefined()
	})

	test('typed number format goes to the style', () => {
		const t = setup()
		s = t.session
		t.put(0, 0, '12%')
		const { row, col } = t.ids(0, 0)
		expect(t.session.display(t.sheet, row, col).style.numFmt).toBe('0%')
		expect(t.show(0, 0)).toBe('12%')
	})

	test('a tail cell and the tail refs of its formula share one extend', () => {
		const t = setup()
		s = t.session
		const before = readSheetAxis(
			getSheet(t.yDoc, t.sheet) as NonNullable<ReturnType<typeof getSheet>>
		)
		expect(before.rows.length).toBe(DEFAULT_ROWS)
		t.put(0, 0, '7')
		expect(t.put(120, 0, '=A1+A111')).toEqual({})
		const ax = t.session.axis(t.sheet)
		expect(ax?.rows.length).toBe(121)
		expect(t.show(120, 0)).toBe('7')
		expect(t.session.formulaText(t.sheet, t.ids(120, 0).row, t.ids(120, 0).col)).toBe(
			'=A1+A111'
		)
	})

	test('clearing a tail cell writes nothing', () => {
		const t = setup()
		s = t.session
		let updates = 0
		t.yDoc.on('update', () => {
			updates++
		})
		t.put(500, 0, '')
		expect(updates).toBe(0)
	})

	test('no write-back: only edited inputs reach the document', () => {
		const t = setup()
		s = t.session
		const base = Y.encodeStateAsUpdate(t.yDoc)
		const updates: Uint8Array[] = []
		t.yDoc.on('update', (u: Uint8Array) => {
			updates.push(u)
		})
		const script: [number, number, string][] = [
			[0, 0, '1'],
			[1, 0, '=A1*2'],
			[2, 0, '=A2+A1'],
			[0, 0, '5'],
			[3, 0, '=NOW()']
		]
		for (const [r, c, text] of script) t.put(r, c, text)
		t.session.engine.recalc() // extra passes, volatile included
		t.session.engine.recalc()
		expect(t.show(2, 0)).toBe('15')
		// one update per commit; recalcs emitted none
		expect(updates.length).toBe(script.length)
		// the stored cells are exactly the inputs, no computed value anywhere
		const cells = (getSheet(t.yDoc, t.sheet)?.cells.toJSON() ?? {}) as Record<
			string,
			Record<string, unknown>
		>
		const inputs = (json: Record<string, Record<string, unknown>>) =>
			Object.values(json)
				.flatMap((row) => Object.values(row))
				.map((inp) => JSON.stringify(inp))
				.sort()
		const stored = Object.values(cells).flatMap((row) => Object.values(row))
		expect(stored.filter((i) => typeof i === 'object' && i && 'v' in i)).toEqual([{ v: 5 }])
		const formulas = stored.filter((i) => typeof i === 'object' && i && 'f' in i)
		expect(formulas.map((i) => Object.keys(i as object))).toEqual([['f'], ['f'], ['f']])
		expect(stored).toHaveLength(4)
		const expected = inputs(cells)
		// a replica built from the recorded updates holds the same inputs
		const replica = new Y.Doc()
		Y.applyUpdate(replica, base)
		for (const u of updates) Y.applyUpdate(replica, u)
		const replicaSheet = replica.getMap('sheetData').get(t.sheet) as Y.Map<unknown>
		const replicaCells = (replicaSheet.get('cells') as Y.Map<unknown>).toJSON() as Record<
			string,
			Record<string, unknown>
		>
		expect(inputs(replicaCells)).toEqual(expected)
	})

	test('subscribers get dirty dependents once per tick', () => {
		let queued: (() => void) | null = null
		const t = setup((fn) => {
			queued = fn
			return () => {
				queued = null
			}
		})
		s = t.session
		t.put(0, 0, '1')
		t.put(1, 0, '=A1+1')
		;(queued as (() => void) | null)?.()
		const seen: SessionDirty[] = []
		t.session.subscribe((d) => {
			seen.push(d)
		})
		t.put(0, 0, '2')
		expect(seen).toHaveLength(0)
		;(queued as (() => void) | null)?.()
		expect(seen).toHaveLength(1)
		const a1 = t.ids(0, 0)
		const a2 = t.ids(1, 0)
		expect(seen[0].cells.has(engineKey(t.sheet, cellKey(a1.row, a1.col)))).toBe(true)
		expect(seen[0].cells.has(engineKey(t.sheet, cellKey(a2.row, a2.col)))).toBe(true)
		expect(seen[0].sheets.has(t.sheet)).toBe(true)
		expect(t.show(1, 0)).toBe('3')
	})

	test('remote edits recalc', () => {
		const t = setup()
		s = t.session
		t.put(1, 0, '=A1*3')
		const { row, col } = t.ids(0, 0)
		t.yDoc.transact(() => setCells(t.yDoc, t.sheet, [{ row, col, input: { v: 4 } }]), 'remote')
		expect(t.show(1, 0)).toBe('12')
	})

	test('dispose stops notifications', () => {
		const t = setup()
		let calls = 0
		t.session.subscribe(() => {
			calls++
		})
		t.session.dispose()
		t.put(0, 0, '1')
		expect(calls).toBe(0)
	})

	test('an initial recalc that runs out of time resumes without an edit', () => {
		const t = setup()
		t.put(0, 0, '1')
		for (let r = 1; r < 10; r++) t.put(r, 0, `=A${r}+1`)
		t.session.dispose()
		const { queue, schedule } = manual()
		s = createSheetSession(t.yDoc, { locale: 'en', schedule, engine: { sliceMs: 0 } })
		expect(queue.length).toBe(1)
		for (let n = 0; n < 50 && queue.length; n++) queue.shift()?.()
		expect(s.engine.hasPending()).toBe(false)
		const { row, col } = t.ids(9, 0)
		expect(s.display(t.sheet, row, col).text).toBe('10')
	})
})

describe('settled', () => {
	/** A session stopped after the first of nine formulas */
	const open = () => {
		const t = setup()
		t.put(0, 0, '1')
		for (let r = 1; r < 10; r++) t.put(r, 0, `=A${r}+1`)
		t.session.dispose()
		const { queue, schedule } = manual()
		const session = createSheetSession(t.yDoc, {
			locale: 'en',
			schedule,
			engine: { sliceMs: 0 }
		})
		expect(session.calculating()).toBe(true)
		return { t, queue, session }
	}

	test('resolves after the last slice, not before', async () => {
		const { t, queue, session } = open()
		s = session
		let done = false
		const settled = session.settled().then(() => {
			done = true
		})
		let slices = 0
		for (; slices < 50 && queue.length; slices++) {
			queue.shift()?.()
			await new Promise((resolve) => setTimeout(resolve))
			expect(done).toBe(!session.calculating())
		}
		expect(slices).toBeGreaterThan(3)
		expect(done).toBe(true)
		await settled
		const { row, col } = t.ids(9, 0)
		expect(session.value(t.sheet, row, col)).toBe(10)
		await session.settled() // at once: nothing is pending
	})

	test('resolves on dispose in the middle of a run', async () => {
		const { session } = open()
		const settled = session.settled()
		session.dispose()
		await settled
		// how a reader knows that the values are not final
		expect(session.calculating()).toBe(true)
	})
})

describe('edit text of a number', () => {
	const roundTrip = (locale: string, typed: string) => {
		const t = setup(sync, locale)
		s = t.session
		t.put(0, 0, typed)
		const { row, col } = t.ids(0, 0)
		const text = () => t.session.formulaText(t.sheet, row, col)
		const input = () => t.session.input(t.sheet, row, col)
		return { t, text, input }
	}

	test.each([
		['hu', '1,5', 1.5],
		['hu', '1,6', 1.6],
		['hu', '1234,57', 1234.57],
		['hu', '-0,25', -0.25],
		['en', '1.5', 1.5],
		['en', '1234.57', 1234.57]
	])('%s: %s survives an edit', (locale, typed, v) => {
		const { t, text, input } = roundTrip(locale, typed)
		expect(input()).toEqual({ v })
		expect(text()).toBe(typed)
		t.put(0, 0, text())
		expect(input()).toEqual({ v })
	})

	test('an exponent keeps its value', () => {
		const { t, text, input } = roundTrip('hu', '1')
		const { row, col } = t.ids(0, 0)
		setCells(t.yDoc, t.sheet, [{ row, col, input: { v: 1.5e-7 } }])
		expect(text()).toBe('1,5e-7')
		t.put(0, 0, text())
		expect(input()).toMatchObject({ v: 1.5e-7 })
	})
})

describe('edit text keeps the value', () => {
	const at = (t: ReturnType<typeof setup>) => {
		s = t.session
		const { row, col } = t.ids(0, 0)
		const cell = { sheetId: t.sheet, row, col }
		const o = { workbook: false, formulas: true, matchCase: false, wholeCell: false }
		return {
			text: () => t.session.formulaText(t.sheet, row, col),
			input: () => t.session.input(t.sheet, row, col),
			replace: (query: string, by: string) =>
				replaceInCell(t.session, cell, { ...o, query }, by)
		}
	}

	test.each(["'0012", "'=A1", "''x", "'12%", 'plain'])('%s stays text', (typed) => {
		const t = setup()
		const { text, input } = at(t)
		t.put(0, 0, typed)
		const stored = input()
		expect(stored).toEqual({ v: typed.replace(/^'/, '') })
		expect(text()).toBe(typed)
		t.put(0, 0, text())
		expect(input()).toEqual(stored)
	})

	test('replacing in text never sees the quote', () => {
		const t = setup()
		const { input, replace } = at(t)
		t.put(0, 0, "'0012")
		expect(replace("'", '')).toBeNull()
		expect(replace('12', '123')).toEqual({})
		expect(input()).toEqual({ v: '00123' })
		t.put(0, 0, 'abc')
		replace('abc', '5')
		expect(input()).toEqual({ v: 5 })
	})

	describe('replacing in rich text', () => {
		const rich = (rt: DeltaOp[]) => {
			const t = setup()
			const { input } = at(t)
			const { row, col } = t.ids(0, 0)
			setCells(t.yDoc, t.sheet, [{ row, col, input: { rt } }])
			const run = (query: string, by: string, wholeCell = false) => {
				const o = { workbook: false, formulas: true, matchCase: false, wholeCell, query }
				return replaceInCell(t.session, { sheetId: t.sheet, row, col }, o, by)
			}
			return { input, run }
		}
		const bold = { bold: true }
		const italic = { italic: true }

		test('keeps the formatting, and gives a replacement that of its first character', () => {
			const { input, run } = rich([
				{ insert: 'one two', attributes: bold },
				{ insert: ' three ONE', attributes: italic },
				{ insert: ' end' }
			])
			expect(run('zero', 'x')).toBeNull()
			expect(run('one', '1')).toEqual({})
			expect(input()).toEqual({
				rt: [
					{ insert: '1 two', attributes: bold },
					{ insert: ' three 1', attributes: italic },
					{ insert: ' end' }
				]
			})
			run('two three 1 e', '-') // spans three ops, one of them whole
			expect(input()).toEqual({ rt: [{ insert: '1 -', attributes: bold }, { insert: 'nd' }] })
		})

		test('keeps an embed, and drops ops without text', () => {
			const image = { insert: { image: 'x' } }
			const { input, run } = rich([
				{ insert: 'ab', attributes: bold },
				image,
				{ insert: 'c' }
			])
			run('ab', '')
			expect(input()).toEqual({ rt: [image, { insert: 'c' }] })
		})

		test.each(['=x', '123'])('%s stays rich text', (by) => {
			const { input, run } = rich([
				{ insert: 'a', attributes: bold },
				{ insert: 'b', attributes: italic }
			])
			expect(run('a', '', true)).toBeNull()
			expect(run('AB', by, true)).toEqual({})
			expect(input()).toEqual({ rt: [{ insert: by, attributes: bold }] })
		})

		test('an empty result clears the cell', () => {
			const { input, run } = rich([{ insert: 'a', attributes: bold }, { insert: 'a' }])
			expect(run('a', '')).toEqual({})
			expect(input()).toBeUndefined()
		})
	})

	test('a plain number in a percent cell is a percentage', () => {
		const t = setup()
		const { text, input, replace } = at(t)
		applyStyle(t.yDoc, t.sheet, { r0: 0, c0: 0, r1: 0, c1: 0 }, { numFmt: '0%' })
		t.put(0, 0, '15')
		expect([input(), text(), t.show(0, 0)]).toEqual([{ v: 0.15 }, '15%', '15%'])
		t.put(0, 0, text())
		expect(input()).toEqual({ v: 0.15 })
		replace('5', '6')
		expect(input()).toEqual({ v: 0.16 })
		for (const v of [0.07, 0.005, -1.234, 1e-9, 12]) {
			const { row, col } = t.ids(0, 0)
			setCells(t.yDoc, t.sheet, [{ row, col, input: { v } }])
			t.put(0, 0, text())
			expect(input()).toEqual({ v })
		}
	})
})

describe('Text-formatted cells', () => {
	const inputAt = (t: ReturnType<typeof setup>, r: number, c: number) => {
		const { row, col } = t.ids(r, c)
		return t.session.input(t.sheet, row, col)
	}

	test.each(['00123', '1/2', '=A1', "'x", '12%'])('%s stays text', (text) => {
		const t = setup()
		s = t.session
		applyStyle(t.yDoc, t.sheet, { r0: 0, c0: 1, r1: 0, c1: 1 }, { numFmt: '@' })
		expect(t.put(0, 1, text)).toEqual({})
		expect(inputAt(t, 0, 1)).toEqual({ v: text })
		const { row, col } = t.ids(0, 1)
		expect(t.session.display(t.sheet, row, col)).toMatchObject({ text, style: { numFmt: '@' } })
	})

	test('a Text column applies in the virtual tail too', () => {
		const t = setup()
		s = t.session
		const r1 = Number.POSITIVE_INFINITY
		applyStyle(t.yDoc, t.sheet, { r0: 0, c0: 1, r1, c1: 1 }, { numFmt: '@' })
		t.put(DEFAULT_ROWS + 5, 1, '00123')
		expect(inputAt(t, DEFAULT_ROWS + 5, 1)).toEqual({ v: '00123' })
		t.put(DEFAULT_ROWS + 6, 2, '00123')
		expect(inputAt(t, DEFAULT_ROWS + 6, 2)).toEqual({ v: 123 })
	})
})

test('formulas committed in one transaction share the rows they append', () => {
	const t = setup()
	s = t.session
	t.yDoc.transact(() => {
		t.put(0, 0, '=A500')
		t.put(1, 1, '=A500')
	})
	const text = (r: number, c: number) => {
		const { row, col } = t.ids(r, c)
		return t.session.formulaText(t.sheet, row, col)
	}
	expect([text(0, 0), text(1, 1)]).toEqual(['=A500', '=A500'])
	expect(getSheet(t.yDoc, t.sheet)?.rowOrder.length).toBe(500)
})

test('deep ranges do not grow the sheet again and again', () => {
	const t = setup()
	s = t.session
	const length = () => getSheet(t.yDoc, t.sheet)?.rowOrder.length
	const before = length()
	t.put(0, 1, '=SUM(A1:A1048576)')
	expect(length()).toBe(before)
	t.put(1, 1, '=SUM(A1:A50000)')
	const once = length()
	expect(once).toBe(10_000)
	t.put(2, 1, '=SUM(A1:A50000)')
	expect(length()).toBe(once)
})

test('an edit made while a long recalc is spread over slices still refreshes volatile cells', () => {
	const t = setup()
	t.put(0, 2, '5')
	for (let r = 0; r < 30; r++) t.put(r, 0, '=INDIRECT("C1")+1+1+1')
	t.session.dispose()
	const { queue, schedule } = manual()
	s = createSheetSession(t.yDoc, { locale: 'en', schedule, engine: { sliceMs: 0 } })
	expect(queue.length).toBe(1)
	queue.shift()?.()
	s.commitInput(t.sheet, 0, 2, '7')
	let n = 0
	for (; n < 40 && queue.length; n++) queue.shift()?.()
	expect(queue.length).toBe(0)
	for (const r of [0, 15, 29]) {
		const { row, col } = t.ids(r, 0)
		expect(s.value(t.sheet, row, col)).toBe(10)
	}
})

describe('deleting the edge of a range', () => {
	const text = (t: ReturnType<typeof setup>, r: number, c: number) => {
		const { row, col } = t.ids(r, c)
		return t.session.formulaText(t.sheet, row, col)
	}

	test('a $ and a formula on another sheet follow; undo restores the text', () => {
		const t = setup()
		const session = t.session
		s = session
		for (let r = 0; r < 5; r++) t.put(r, 0, String(r + 1))
		const other = addSheet(t.yDoc, 'Other')
		t.put(0, 2, '=SUM($A1:A$5)')
		session.commitInput(other, 0, 0, '=SUM(Sheet1!A1:A5)')
		const ax = session.axis(other)
		const texts = () => [
			text(t, 0, 2),
			session.formulaText(other, ax?.rows.idAt(0) as RowId, ax?.cols.idAt(0) as ColId)
		]
		userStep(session, t.sheet, null, () => deleteRows(t.yDoc, t.sheet, 4, 1))
		expect(texts()).toEqual(['=SUM($A1:A$4)', '=SUM(Sheet1!A1:A4)'])
		session.undo.undo()
		expect(texts()).toEqual(['=SUM($A1:A$5)', '=SUM(Sheet1!A1:A5)'])
	})

	/** A rule on A`from`:A10 whose expression is taken from a formula typed in A`from` */
	function withRule(from: number, expr: string) {
		const t = setup()
		s = t.session
		const a = t.ids(from - 1, 0)
		const b = t.ids(9, 0)
		t.put(from - 1, 0, `=${expr}`)
		const input = t.session.input(t.sheet, a.row, a.col)
		if (!input || !('f' in input)) throw new Error('no formula')
		t.put(from - 1, 0, '')
		addCFRule(t.yDoc, t.sheet, {
			kind: 'formula',
			f: input.f.slice(1),
			patch: { bold: true },
			ranges: [{ sheet: t.sheet, r0: a.row, c0: a.col, r1: b.row, c1: b.col }]
		})
		/** 1-based rows the rule matches */
		const hits = () =>
			Array.from({ length: 12 }, (_, r) => r).flatMap((r) => {
				const { row, col } = t.ids(r, 0)
				return t.session.condFormat(t.sheet, row, col) ? [r + 1] : []
			})
		return { ...t, hits }
	}

	test('a formatting rule survives, and still compares the same row', () => {
		const t = withRule(1, 'B1>5')
		for (const r of [1, 2, 6, 9]) t.put(r, 1, '9')
		expect(t.hits()).toEqual([2, 3, 7, 10])
		deleteRows(t.yDoc, t.sheet, 9, 1)
		expect(t.hits()).toEqual([2, 3, 7])
		deleteRows(t.yDoc, t.sheet, 0, 1)
		expect(t.hits()).toEqual([1, 2, 6])
		deleteRows(t.yDoc, t.sheet, 0, 2)
		expect(t.hits()).toEqual([4])
	})

	test('a rule that looks at the row above keeps its distance', () => {
		const t = withRule(2, 'B2<>B1')
		;['x', 'x', 'x', 'y', 'y', 'z', 'z', 'z', 'z', 'z'].forEach((v, r) => {
			t.put(r, 1, v)
		})
		expect(t.hits()).toEqual([4, 6])
		deleteRows(t.yDoc, t.sheet, 1, 1) // the rule's first row
		expect(t.hits()).toEqual([3, 5])
	})
})

describe('malformed records', () => {
	const bad = [5, null, { f: 5 }, { rt: [null] }]
	const spoil = (t: ReturnType<typeof setup>) => {
		t.yDoc.transact(() => {
			const sh = getSheet(t.yDoc, t.sheet)
			const cells = sh?.cells.get(t.ids(0, 0).row) as unknown as Y.Map<unknown>
			bad.forEach((v, c) => {
				cells.set(t.ids(0, c).col, v)
			})
			const names = getWorkbook(t.yDoc).names as unknown as Y.Map<unknown>
			names.set('n1', null)
			names.set('n2', {})
		}, 'remote')
	}
	const check = (t: ReturnType<typeof setup>, session: SheetSession) => {
		for (let c = 0; c < bad.length; c++) {
			const { row, col } = t.ids(0, c)
			expect(session.input(t.sheet, row, col)).toBeUndefined()
			expect(session.display(t.sheet, row, col).text).toBe('')
			expect(session.formulaText(t.sheet, row, col)).toBe('')
		}
		expect(t.show(1, 0)).toBe('1')
	}

	test('are skipped on load and when they arrive later', () => {
		const t = setup()
		s = t.session
		t.put(1, 0, '=1')
		spoil(t)
		check(t, t.session)
		expect(t.put(2, 0, '=Nope')).toEqual({})
		const again = createSheetSession(t.yDoc, { locale: 'en', schedule: sync })
		check(t, again)
		again.dispose()
		deleteRows(t.yDoc, t.sheet, 5, 1) // scans every formula
		check(t, t.session)
	})
})

test('an unreadable formatting rule is skipped, the one beside it applies', () => {
	const t = setup()
	s = t.session
	t.put(0, 0, '5')
	const { row, col } = t.ids(0, 0)
	const ranges = [{ sheet: t.sheet, r0: row, c0: col, r1: row, c1: col }]
	const rules = getSheet(t.yDoc, t.sheet)?.condFormats as unknown as Y.Array<unknown>
	rules.push([{ id: 'bad', ranges, kind: 'formula', f: 'TRUE' }])
	// an optional key may be present without a value
	const patch = { bold: true, fill: undefined }
	rules.push([{ id: 'ok', ranges, kind: 'value', op: 'gt', a: '1', b: undefined, patch }])
	expect(s.condFormat(t.sheet, row, col)).toEqual({ patch: { bold: true } })
	expect(rules.length).toBe(2)
})

describe('number formats while typing', () => {
	const styled = (numFmt: string, text: string) => {
		const t = setup()
		s = t.session
		applyStyle(t.yDoc, t.sheet, { r0: 0, c0: 0, r1: 0, c1: 0 }, { numFmt })
		t.put(0, 0, text)
		const { row, col } = t.ids(0, 0)
		return { t, row, col, fmt: () => t.session.display(t.sheet, row, col).style.numFmt }
	}

	test.each([
		['0.00%', '12%', '0.00%'],
		['yyyy-mm-dd', '3/15/2024', 'yyyy-mm-dd'],
		['0.00', '3/15/2024', 'm/d/yyyy'],
		['yyyy-mm-dd', '12%', '0%'],
		['General', '12%', '0%']
	])('%s, typed %s → %s', (before, text, after) => {
		expect(styled(before, text).fmt()).toBe(after)
	})

	test('editing a time shown without its date keeps the date', () => {
		const { t, row, col, fmt } = styled('h:mm', '3/15/2024 14:30')
		expect(t.show(0, 0)).toBe('14:30')
		expect(t.session.formulaText(t.sheet, row, col)).toBe('3/15/2024 14:30')
		t.put(0, 0, '3/15/2024 14:31')
		expect(t.show(0, 0)).toBe('14:31')
		expect(fmt()).toBe('h:mm')
		expect(t.session.formulaText(t.sheet, row, col)).toBe('3/15/2024 14:31')
	})
})

test('a column header selection styles the column, so later rows follow', () => {
	const t = setup()
	s = t.session
	const ranges = [{ r0: 0, c0: 1, r1: DEFAULT_ROWS + 999, c1: 1 }]
	patchSelection(s, t.sheet, { ...initialSelection(t.sheet), ranges }, { bold: true })
	const sh = getSheet(t.yDoc, t.sheet)
	expect([sh?.colStyles.size, sh?.styles.size]).toEqual([1, 0])
	insertRows(t.yDoc, t.sheet, 50, 1)
	const { row, col } = t.ids(50, 1)
	expect(s.display(t.sheet, row, col).style).toEqual({ bold: true })
})

describe('formatting in the virtual tail', () => {
	const start = () => {
		const t = setup()
		s = t.session
		const size = () => {
			const ax = t.session.axis(t.sheet)
			return [ax?.rows.length, ax?.cols.length]
		}
		const select = (...ranges: RankRange[]) => ({ ...initialSelection(t.sheet), ranges })
		const bold = (...ranges: RankRange[]) =>
			patchSelection(t.session, t.sheet, select(...ranges), { bold: true })
		const isBold = (r: number, c: number) => {
			const { row, col } = t.ids(r, c)
			return !!t.session.display(t.sheet, row, col).style.bold
		}
		return { ...t, size, select, bold, isBold, before: size() }
	}

	test('adds the lines; one undo removes the style, and keeps them as after typing', () => {
		const t = start()
		t.bold({ r0: 119, c0: 2, r1: 119, c1: 2 })
		expect(t.size()).toEqual([120, t.before[1]])
		expect(t.isBold(119, 2)).toBe(true)
		t.session.undo.undo()
		// `createUndo` keeps lines added at the end: a peer may have content there
		expect(t.size()).toEqual([120, t.before[1]])
		expect(t.isBold(119, 2)).toBe(false)
		expect(t.session.undo.canUndo()).toBe(false)
	})

	test('a range across the end of the axis is styled whole', () => {
		const t = start()
		t.bold({ r0: 89, c0: 0, r1: 109, c1: 0 })
		expect([89, 99, 100, 109].map((r) => t.isBold(r, 0))).toEqual([true, true, true, true])
		expect(t.size()).toEqual([110, t.before[1]])
	})

	test('several ranges extend each axis once, to the furthest', () => {
		const t = start()
		t.bold({ r0: 119, c0: 0, r1: 119, c1: 0 }, { r0: 104, c0: 29, r1: 104, c1: 29 })
		expect(t.size()).toEqual([120, 30])
		expect([t.isBold(119, 0), t.isBold(104, 29)]).toEqual([true, true])
	})

	test('whole lines add none', () => {
		const t = start()
		t.bold({ r0: 0, c0: 1, r1: DEFAULT_ROWS + 999, c1: 1 })
		// to the end, but not from the first row
		t.bold({ r0: 5, c0: 1, r1: DEFAULT_ROWS + 999, c1: 1 })
		expect(t.size()).toEqual(t.before)
	})
})

test.each(['row', 'col'] as const)('size 0 hides a %s, and unhide brings it back', async (axis) => {
	const t = setup()
	s = t.session
	const row = axis === 'row'
	const line = row ? { r0: 2, c0: 0, r1: 2, c1: 25 } : { r0: 0, c0: 2, r1: 99, c1: 2 }
	const ctx: GridMenuCtx = {
		...menuStubs,
		session: s,
		sheetId: t.sheet,
		sel: { ...initialSelection(t.sheet), ranges: [line] },
		askNumber: async () => 0,
		showNotice() {}
	}
	const item = (id: string) => {
		const found = GRID_MENUS[axis].find((i) => i.id === id)
		if (!found) throw new Error(`no menu item ${id}`)
		return found
	}
	const state = () => {
		const sh = getSheet(t.yDoc, t.sheet)
		if (!sh) throw new Error('no sheet')
		const [hidden, sizes] = row ? [sh.hiddenRows, sh.rowHeights] : [sh.hiddenCols, sh.colWidths]
		return { hidden: [...hidden.keys()], sizes: sizes.size }
	}
	const { row: rowId, col: colId } = t.ids(2, 2)
	const shown = { hidden: [], sizes: 0 }
	const hidden = { hidden: [row ? rowId : colId], sizes: 0 }

	await item('resize').run(ctx)
	expect(state()).toEqual(hidden)
	expect(item('unhide').disabled?.(ctx)).toBe(false)
	await item('unhide').run(ctx)
	expect(state()).toEqual(shown)
	s.undo.undo()
	expect(state()).toEqual(hidden)
	s.undo.undo()
	expect(state()).toEqual(shown)
})

test('only a range reaching the end of the virtual tail counts as whole lines', () => {
	const inf = Number.POSITIVE_INFINITY
	expect(wholeLines({ r0: 0, c0: 1, r1: 1099, c1: 1 }, 1100, 46)).toEqual({
		r0: 0,
		c0: 1,
		r1: inf,
		c1: 1
	})
	const drag = { r0: 0, c0: 0, r1: 149, c1: 1 }
	expect(wholeLines(drag, 1100, 46)).toBe(drag)
})

test('without write access nothing is written', () => {
	const yDoc = new Y.Doc()
	ensureWorkbook(yDoc, 'en')
	let allowed = true
	const session = createSheetSession(yDoc, {
		locale: 'en',
		schedule: sync,
		canWrite: () => allowed
	})
	s = session
	const sheet = session.sheetIds()[0]
	const put = (text: string) =>
		userStep(session, sheet, null, () => session.commitInput(sheet, 0, 0, text))
	expect(put('1')).toEqual({})
	put('2')
	// one step on either stack
	expect(session.undo.undo()).not.toBeNull()

	allowed = false
	const vector = Y.encodeStateVector(yDoc)
	// the vector alone misses deletions
	const state = Y.encodeStateAsUpdate(yDoc)
	let ran = false
	const step = userStep(session, sheet, initialSelection(sheet), () => {
		ran = true
	})
	expect([step, ran]).toEqual([undefined, false])
	expect(session.commitInput(sheet, 0, 0, '3')).toEqual({})
	expect(session.undo.undo()).toBeNull()
	expect(session.undo.redo()).toBeNull()
	expect(Y.encodeStateVector(yDoc)).toEqual(vector)
	expect(Y.encodeStateAsUpdate(yDoc)).toEqual(state)

	allowed = true
	expect(session.undo.redo()).not.toBeNull()
})

test('a tab colour is its own undo step and goes back to its sheet', () => {
	const t = setup()
	s = t.session
	const other = addSheet(t.yDoc, 'Other')
	t.put(0, 0, 'x')
	const color = TAB_MENU.find((i) => i.id === 'color')?.children?.[0]
	void color?.run({ session: s, sheetId: other } as TabMenuCtx)
	const colorOf = () => getSheet(t.yDoc, other)?.map.get('color')
	expect(colorOf()).toBeTruthy()
	expect(s.undo.undo()).toEqual({ sheetId: other, selection: null })
	expect(colorOf()).toBeUndefined()
	expect(t.show(0, 0)).toBe('x')
})

// vim: ts=4
