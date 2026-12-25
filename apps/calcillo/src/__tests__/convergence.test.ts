// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Two replicas, seeded random edits, updates delivered in random order, then healOnLoad on
// both: the documents must converge to the same, repaired state.

import * as Y from 'yjs'

import { ensureWorkbook, getSheet, getWorkbook, readSheetOrder, type Sheet } from '../crdt/doc'
import {
	addCFRule,
	addSheet,
	applyStyle,
	type CellEntry,
	deleteCols,
	deleteRows,
	deleteSheet,
	insertCols,
	insertRows,
	merge,
	moveRange,
	moveSheet,
	pasteBlock,
	setCells,
	updateCFRule
} from '../crdt/mutations'
import { healOnLoad, mergeRankRange } from '../crdt/repair'
import { createUndo } from '../crdt/undo'
import { RankMap } from '../model/axis'
import type { CellInput } from '../model/cell'
import {
	type CellKey,
	type ColId,
	generateRowIds,
	type RowId,
	type SheetId,
	splitCellKey
} from '../model/ids'
import { intersectRanges, type RankRange } from '../model/range'
import { formatRefToken } from '../model/token'
import { mulberry32 } from './helpers'

const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233]
const STEPS = 80
const REMOTE = 'test:remote'

interface Replica {
	doc: Y.Doc
	/** Updates from the peer, not yet applied */
	inbox: Uint8Array[]
}

/** Two synced replicas; every local update is queued in the peer's inbox */
function pair(): [Replica, Replica] {
	const a: Replica = { doc: new Y.Doc(), inbox: [] }
	const b: Replica = { doc: new Y.Doc(), inbox: [] }
	ensureWorkbook(a.doc, 'en')
	Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc), REMOTE)
	for (const [from, to] of [
		[a, b],
		[b, a]
	]) {
		from.doc.on('update', (u: Uint8Array, origin: unknown) => {
			if (origin !== REMOTE) to.inbox.push(u)
		})
	}
	return [a, b]
}

/** Apply `n` random inbox updates in random order */
function deliver(r: Replica, rnd: () => number, n = r.inbox.length): void {
	for (let i = 0; i < n && r.inbox.length; i++) {
		const [u] = r.inbox.splice(Math.floor(rnd() * r.inbox.length), 1)
		Y.applyUpdate(r.doc, u, REMOTE)
	}
}

function syncAll(a: Replica, b: Replica, rnd: () => number): void {
	while (a.inbox.length || b.inbox.length) {
		deliver(a, rnd)
		deliver(b, rnd)
	}
}

const pick = <T>(rnd: () => number, xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]
const int = (rnd: () => number, n: number) => Math.floor(rnd() * n)

function randomRange(rnd: () => number, s: Sheet, maxSpan: number): RankRange {
	const r0 = int(rnd, s.rowOrder.length)
	const c0 = int(rnd, s.colOrder.length)
	return {
		r0,
		c0,
		r1: Math.min(s.rowOrder.length - 1, r0 + int(rnd, maxSpan)),
		c1: Math.min(s.colOrder.length - 1, c0 + int(rnd, maxSpan))
	}
}

/** Blank, a number, or a sum of a range on any sheet */
function randomInput(doc: Y.Doc, rnd: () => number): CellInput | null {
	const x = rnd()
	if (x < 0.2) return null
	if (x < 0.6) return { v: int(rnd, 100) }
	const sheet = pick(rnd, readSheetOrder(doc))
	const s = getSheet(doc, sheet)
	if (!s) return null
	const r = randomRange(rnd, s, 5)
	const end = (row: number, col: number, on?: SheetId) =>
		formatRefToken({
			kind: 'cell',
			sheet: on,
			row: s.rowOrder.get(row),
			col: s.colOrder.get(col),
			absRow: false,
			absCol: false
		})
	return { f: `=SUM(${end(r.r0, r.c0, sheet)}:${end(r.r1, r.c1)})` }
}

function randomOp(doc: Y.Doc, rnd: () => number): void {
	const order = readSheetOrder(doc)
	const op = int(rnd, 10)
	if (op === 0 || order.length === 0) {
		const id = addSheet(doc, `S${int(rnd, 1000)}`)
		moveSheet(doc, id, int(rnd, order.length + 1))
		return
	}
	const sid = pick(rnd, order)
	const s = getSheet(doc, sid)
	if (!s) return
	switch (op) {
		case 1:
			moveSheet(doc, sid, int(rnd, order.length))
			return
		case 2:
			if (rnd() < 0.5) deleteSheet(doc, sid)
			return
		case 3: {
			const r = randomRange(rnd, s, 3)
			const entries: CellEntry[] = []
			for (let row = r.r0; row <= r.r1; row++) {
				for (let col = r.c0; col <= r.c1; col++) {
					entries.push({
						row: s.rowOrder.get(row),
						col: s.colOrder.get(col),
						input: randomInput(doc, rnd)
					})
				}
			}
			setCells(doc, sid, entries)
			return
		}
		case 4:
			applyStyle(
				doc,
				sid,
				randomRange(rnd, s, 3),
				rnd() < 0.5 ? { bold: true } : { fill: '#0f0' }
			)
			return
		case 5:
			if (rnd() < 0.5) insertRows(doc, sid, int(rnd, s.rowOrder.length + 1), 1 + int(rnd, 2))
			else insertCols(doc, sid, int(rnd, s.colOrder.length + 1), 1 + int(rnd, 2))
			return
		case 6:
			if (s.rowOrder.length > 10)
				deleteRows(doc, sid, int(rnd, s.rowOrder.length), 1 + int(rnd, 3))
			return
		case 7:
			if (s.colOrder.length > 5)
				deleteCols(doc, sid, int(rnd, s.colOrder.length), 1 + int(rnd, 2))
			return
		default:
			merge(doc, sid, randomRange(rnd, s, 3))
	}
}

/** The healed-state invariants: unique live sheetOrder, no dangling entries, no bad merges */
function expectHealed(doc: Y.Doc): void {
	const { sheetOrder, sheets } = getWorkbook(doc)
	const order = sheetOrder.toArray()
	expect(new Set(order).size).toBe(order.length)
	for (const id of order) expect(sheets.has(id)).toBe(true)
	for (const id of sheets.keys()) {
		const s = getSheet(doc, id as SheetId)
		if (!s) continue
		const rows = new RankMap<string>(s.rowOrder.toArray())
		const cols = new RankMap<string>(s.colOrder.toArray())
		for (const [row, rowMap] of s.cells.entries()) {
			expect(rows.rankOf(row)).toBeGreaterThanOrEqual(0)
			for (const col of rowMap.keys()) expect(cols.rankOf(col)).toBeGreaterThanOrEqual(0)
		}
		for (const key of s.styles.keys()) {
			const { row, col } = splitCellKey(key as CellKey)
			expect(rows.rankOf(row) >= 0 && cols.rankOf(col) >= 0).toBe(true)
		}
		const kept: RankRange[] = []
		for (const m of s.merges.values()) {
			const r = mergeRankRange(m, rows, cols)
			expect(r).not.toBeNull()
			if (!r) continue
			expect(r.r0 <= r.r1 && r.c0 <= r.c1).toBe(true)
			expect(kept.some((k) => intersectRanges(k, r))).toBe(false)
			kept.push(r)
		}
	}
}

/** Sync, heal both replicas concurrently, sync again; assert convergence and health */
function healAndCheck(a: Replica, b: Replica, rnd: () => number): void {
	syncAll(a, b, rnd)
	healOnLoad(a.doc)
	healOnLoad(b.doc)
	syncAll(a, b, rnd)
	expect(a.doc.toJSON()).toEqual(b.doc.toJSON())
	expectHealed(a.doc)
	// healing a converged, healed document changes nothing
	healOnLoad(a.doc)
	expect(a.inbox.length + b.inbox.length).toBe(0)
}

describe('convergence fuzz', () => {
	it.each(SEEDS)('seed %i converges after healOnLoad', (seed) => {
		const rnd = mulberry32(seed)
		const [a, b] = pair()
		for (let i = 0; i < STEPS; i++) {
			randomOp(rnd() < 0.5 ? a.doc : b.doc, rnd)
			if (rnd() < 0.3) deliver(rnd() < 0.5 ? a : b, rnd, 1 + int(rnd, 3))
		}
		healAndCheck(a, b, rnd)
	})
})

describe('spare rows', () => {
	const rnd = mulberry32(7)

	function open() {
		const [a, b] = pair()
		const sid = readSheetOrder(a.doc)[0]
		const sheet = (r: Replica) => getSheet(r.doc, sid) as Sheet
		const write = (r: Replica, row: number, input: CellInput | null) => {
			const s = sheet(r)
			setCells(r.doc, sid, [{ row: s.rowOrder.get(row), col: s.colOrder.get(0), input }])
		}
		const read = (r: Replica, row: number) => {
			const s = sheet(r)
			return s.cells.get(s.rowOrder.get(row))?.get(s.colOrder.get(0))
		}
		const rows = (r: Replica) => sheet(r).rowOrder.length
		return { a, b, sid, sheet, write, read, rows }
	}

	it('two clients that write into them at once keep their rows', () => {
		const { a, b, write, read, rows } = open()
		write(a, 99, { v: 'last' })
		expect(rows(a)).toBe(150)
		syncAll(a, b, rnd)
		write(a, 100, { v: 'A' })
		write(b, 101, { v: 'B' })
		healAndCheck(a, b, rnd)
		for (const r of [a, b]) {
			expect([99, 100, 101].map((row) => read(r, row))).toEqual([
				{ v: 'last' },
				{ v: 'A' },
				{ v: 'B' }
			])
			expect(rows(r)).toBe(150)
		}
	})

	it('come only when fewer than 20 rows follow the content', () => {
		const { a, write, rows } = open()
		write(a, 79, { v: 1 })
		expect(rows(a)).toBe(100)
		write(a, 99, null)
		expect(rows(a)).toBe(100)
		write(a, 80, { v: 1 })
		expect(rows(a)).toBe(131)
	})

	it('a write past the end adds only the rows it needs', () => {
		const { a, sid, sheet, rows } = open()
		const ids = generateRowIds(3)
		const entry = { row: ids[2], col: sheet(a).colOrder.get(0), input: { v: 1 } }
		setCells(a.doc, sid, [entry], { extend: { rows: ids } })
		expect(rows(a)).toBe(103)
	})

	it('a paste and a move add them too, unless told not to', () => {
		for (const noSpares of [false, true]) {
			const { a, sid, write, read, rows } = open()
			const size = noSpares ? 100 : 150
			pasteBlock(a.doc, sid, { r: 99, c: 1 }, [[{ input: { v: 1 } }]], { noSpares })
			expect(rows(a)).toBe(size)
			deleteRows(a.doc, sid, 100, size - 100)
			write(a, 0, { v: 2 })
			const from = { r0: 0, c0: 0, r1: 0, c1: 0 }
			moveRange(a.doc, sid, from, { r: 99, c: 0 }, (f) => f, { noSpares })
			expect(read(a, 99)).toEqual({ v: 2 })
			expect(rows(a)).toBe(size)
		}
	})

	it('stay when the edit that added them is undone', () => {
		const { a, write, read, rows } = open()
		const undo = createUndo(a.doc)
		write(a, 99, { v: 1 })
		undo.undo()
		expect(read(a, 99)).toBeUndefined()
		expect(rows(a)).toBe(150)
		undo.destroy()
	})
})

describe('concurrent structural edits', () => {
	const rnd = mulberry32(42)

	it('deleteRows vs setCells in the deleted row', () => {
		const [a, b] = pair()
		const sid = readSheetOrder(a.doc)[0]
		const sb = getSheet(b.doc, sid) as Sheet
		deleteRows(a.doc, sid, 5, 1)
		setCells(b.doc, sid, [
			{ row: sb.rowOrder.get(5), col: sb.colOrder.get(0), input: { v: 1 } }
		])
		healAndCheck(a, b, rnd)
		const sa = getSheet(a.doc, sid) as Sheet
		expect(sa.rowOrder.length).toBe(99)
	})

	it('two deletes that both shrink one rule leave one copy of it', () => {
		const [a, b] = pair()
		const sid = readSheetOrder(a.doc)[0]
		const s = getSheet(a.doc, sid) as Sheet
		const [c0, c1] = [s.colOrder.get(0), s.colOrder.get(0)]
		const ranges = [{ sheet: sid, r0: s.rowOrder.get(2), c0, r1: s.rowOrder.get(9), c1 }]
		addCFRule(a.doc, sid, { kind: 'formula', f: 'TRUE', patch: {}, ranges })
		syncAll(a, b, rnd)
		deleteRows(a.doc, sid, 2, 1)
		deleteRows(b.doc, sid, 2, 2)
		healAndCheck(a, b, rnd)
		expect(s.condFormats.length).toBe(1)
	})

	/** A rule on C3:F10 (`f`: its formula, given C3's row and column ids), then both edits at once */
	function deleteBoth(
		f: (row: string, col: string) => string,
		onA: (doc: Y.Doc, sid: SheetId) => void,
		onB: (doc: Y.Doc, sid: SheetId) => void
	) {
		const [a, b] = pair()
		const sid = readSheetOrder(a.doc)[0]
		const s = getSheet(a.doc, sid) as Sheet
		const [rows, cols] = [s.rowOrder.toArray(), s.colOrder.toArray()]
		const ranges = [{ sheet: sid, r0: rows[2], c0: cols[2], r1: rows[9], c1: cols[5] }]
		addCFRule(a.doc, sid, { kind: 'formula', f: f(rows[2], cols[2]), patch: {}, ranges })
		addCFRule(a.doc, sid, {
			kind: 'formula',
			f: 'TRUE',
			patch: {},
			ranges: [{ sheet: sid, r0: rows[20], c0: cols[0], r1: rows[21], c1: cols[0] }]
		})
		syncAll(a, b, rnd)
		onA(a.doc, sid)
		onB(b.doc, sid)
		// both repair at once and insert the joined rule; the next repair keeps the first copy
		for (let i = 0; i < 2; i++) {
			syncAll(a, b, rnd)
			healOnLoad(a.doc)
			healOnLoad(b.doc)
		}
		healAndCheck(a, b, rnd)
		const rules = s.condFormats.toArray()
		expect(rules.at(-1)).toMatchObject({ f: 'TRUE' })
		return { rules: rules.slice(0, -1), rows, cols }
	}
	const token = (row: string, col: string) =>
		formatRefToken({
			kind: 'cell',
			row: row as RowId,
			col: col as ColId,
			absRow: false,
			absCol: false
		})

	it('deletes of the first and the last row of a rule keep the rows between', () => {
		// C3 looks at itself: so must C4, the new first cell
		const { rules, rows, cols } = deleteBoth(
			(row, col) => `${token(row, col)}>0`,
			(doc, sid) => deleteRows(doc, sid, 2, 1),
			(doc, sid) => deleteRows(doc, sid, 9, 1)
		)
		expect(rules).toHaveLength(1)
		expect(rules[0]).toMatchObject({
			f: `${token(rows[3], cols[2])}>0`,
			ranges: [{ r0: rows[3], c0: cols[2], r1: rows[8], c1: cols[5] }]
		})
	})

	it('deletes of the first and the last column of a rule keep the columns between', () => {
		const { rules, rows, cols } = deleteBoth(
			(row, col) => `${token(row, col)}>0`,
			(doc, sid) => deleteCols(doc, sid, 5, 1),
			(doc, sid) => deleteCols(doc, sid, 2, 1)
		)
		expect(rules).toHaveLength(1)
		expect(rules[0]).toMatchObject({
			f: `${token(rows[2], cols[3])}>0`,
			ranges: [{ r0: rows[2], c0: cols[3], r1: rows[9], c1: cols[4] }]
		})
	})

	it('deletes of the first row and the first column of a rule converge', () => {
		// no copy has a live first cell, which the formula counts from
		const { rules } = deleteBoth(
			() => 'TRUE',
			(doc, sid) => deleteRows(doc, sid, 2, 1),
			(doc, sid) => deleteCols(doc, sid, 2, 1)
		)
		expect(rules).toEqual([])
	})

	it('deletes that together cover a rule drop it', () => {
		const { rules } = deleteBoth(
			() => 'TRUE',
			(doc, sid) => deleteRows(doc, sid, 2, 5),
			(doc, sid) => deleteRows(doc, sid, 5, 5)
		)
		expect(rules).toEqual([])
	})

	it('moveRange vs an edit of the rule that it splits', () => {
		const [a, b] = pair()
		const sid = readSheetOrder(a.doc)[0]
		const s = getSheet(a.doc, sid) as Sheet
		const [c0, c1] = [s.colOrder.get(0), s.colOrder.get(0)]
		const ranges = [{ sheet: sid, r0: s.rowOrder.get(0), c0, r1: s.rowOrder.get(9), c1 }]
		const id = addCFRule(a.doc, sid, { kind: 'formula', f: 'TRUE', patch: {}, ranges })
		syncAll(a, b, rnd)
		moveRange(a.doc, sid, { r0: 0, c0: 0, r1: 1, c1: 0 }, { r: 0, c: 3 }, (f) => f)
		updateCFRule(b.doc, sid, id, { kind: 'formula', f: 'FALSE', patch: {}, ranges })
		healAndCheck(a, b, rnd)
		const ids = s.condFormats.map((r) => r.id)
		expect(new Set(ids).size).toBe(ids.length)
		expect(ids).toContain(id)
	})

	it('deleteRows vs merge starting in the deleted row', () => {
		const [a, b] = pair()
		const sid = readSheetOrder(a.doc)[0]
		deleteRows(a.doc, sid, 2, 1)
		merge(b.doc, sid, { r0: 2, c0: 0, r1: 3, c1: 1 })
		applyStyle(b.doc, sid, { r0: 2, c0: 0, r1: 2, c1: 0 }, { bold: true })
		healAndCheck(a, b, rnd)
		const sa = getSheet(a.doc, sid) as Sheet
		expect(sa.merges.size).toBe(0)
		expect(sa.styles.size).toBe(0)
	})

	it('deleteRows vs merge ending in the deleted row', () => {
		const [a, b] = pair()
		const sid = readSheetOrder(a.doc)[0]
		deleteRows(a.doc, sid, 4, 1)
		merge(b.doc, sid, { r0: 2, c0: 0, r1: 4, c1: 1 })
		healAndCheck(a, b, rnd)
		// delete-only heal: a merge with a dangling end is dropped, not shrunk
		expect((getSheet(a.doc, sid) as Sheet).merges.size).toBe(0)
	})

	it('concurrent moveSheet and deleteSheet leave a duplicate-free order', () => {
		const [a, b] = pair()
		const s1 = readSheetOrder(a.doc)[0]
		const s2 = addSheet(a.doc, 'Two')
		const s3 = addSheet(a.doc, 'Three')
		syncAll(a, b, rnd)
		moveSheet(a.doc, s3, 0)
		moveSheet(b.doc, s3, 1)
		deleteSheet(b.doc, s2)
		healAndCheck(a, b, rnd)
		expect(readSheetOrder(a.doc).sort()).toEqual([s1, s3].sort())
	})
})

// vim: ts=4
