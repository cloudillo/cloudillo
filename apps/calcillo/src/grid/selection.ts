// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Selection state and its pure transitions. No DOM, no session: the caller
// supplies a `Nav` describing the sheet's bounds, hidden ranks, merges and empty cells.

import { movedRank, type RankMap } from '../model/axis'
import type { ColId, RowId, SheetId } from '../model/ids'
import { normalizeRange, type RankRange } from '../model/range'

export interface CellPos {
	r: number
	c: number
}

/** A cell by ids, so a peer's insert or delete can't move it */
export interface CellRef {
	sheet: SheetId
	row: RowId
	col: ColId
}

/** `ranges` are normalized; the last one is current (extended by shift, holds `anchor`) */
export interface Selection {
	sheet: SheetId
	active: CellPos
	ranges: RankRange[]
	/** Fixed corner of the current range; shift-extension moves the opposite one */
	anchor: CellPos
}

export interface Nav {
	/** Rank counts including the virtual tail */
	rows: number
	cols: number
	rowHidden(r: number): boolean
	colHidden(c: number): boolean
	mergeAt(r: number, c: number): RankRange | null
	/** Blank value, or a virtual-tail cell */
	isEmpty(r: number, c: number): boolean
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

/** Grow `range` until it contains every merge it touches */
function expandMerges(nav: Nav, range: RankRange): RankRange {
	let r = normalizeRange(range)
	let grown = true
	while (grown) {
		grown = false
		// scans the range's edge cells per pass; fine for screen-sized ranges, iterate
		// MergeIndex.ranges instead if whole-column selections get slow
		const edge = (row: number, col: number) => {
			const m = nav.mergeAt(row, col)
			if (!m || (m.r0 >= r.r0 && m.c0 >= r.c0 && m.r1 <= r.r1 && m.c1 <= r.c1)) return
			r = {
				r0: Math.min(r.r0, m.r0),
				c0: Math.min(r.c0, m.c0),
				r1: Math.max(r.r1, m.r1),
				c1: Math.max(r.c1, m.c1)
			}
			grown = true
		}
		if (r.r1 - r.r0 > 2000 || r.c1 - r.c0 > 2000) return r
		for (let c = r.c0; c <= r.c1; c++) {
			edge(r.r0, c)
			edge(r.r1, c)
		}
		for (let row = r.r0; row <= r.r1; row++) {
			edge(row, r.c0)
			edge(row, r.c1)
		}
	}
	return r
}

/** Top-left of the merge covering (r, c), else the cell itself */
function origin(nav: Nav, r: number, c: number): CellPos {
	const m = nav.mergeAt(r, c)
	return m ? { r: m.r0, c: m.c0 } : { r, c }
}

function single(sheet: SheetId, nav: Nav, pos: CellPos): Selection {
	const p = origin(nav, pos.r, pos.c)
	return {
		sheet,
		active: p,
		anchor: p,
		ranges: [expandMerges(nav, { r0: p.r, c0: p.c, r1: p.r, c1: p.c })]
	}
}

export function initialSelection(sheet: SheetId): Selection {
	return {
		sheet,
		active: { r: 0, c: 0 },
		anchor: { r: 0, c: 0 },
		ranges: [{ r0: 0, c0: 0, r1: 0, c1: 0 }]
	}
}

export function currentRange(sel: Selection): RankRange {
	return sel.ranges[sel.ranges.length - 1]
}

/** Make the range at `index` the current one, active at its top-left */
export function makeCurrent(sel: Selection, index: number): Selection {
	const g = sel.ranges[index]
	if (!g || index === sel.ranges.length - 1) return sel
	const at = { r: g.r0, c: g.c0 }
	return {
		...sel,
		active: at,
		anchor: at,
		ranges: [...sel.ranges.filter((_, i) => i !== index), g]
	}
}

export interface SelectionAxes {
	rows: RankMap<string>
	cols: RankMap<string>
}

type TailLengths = { rows: number; cols: number }

/** New rank of the line that was at `rank`, -1 when it is gone */
type Now = (rank: number) => number

/** A span of old ranks: where its lines are now, and whether it covers the whole axis with its tail */
interface SpanMove {
	now: Now
	full: boolean
}

/** The span [lo, hi] shrunk to its surviving lines; `end` is the last rank of the axis now */
function moveSpan(lo: number, hi: number, { now, full }: SpanMove, end: number): [number, number] {
	if (full) return [0, end]
	let a = lo
	while (a <= hi && now(a) < 0) a++
	if (a > hi) {
		// every line is gone: one rank, so that a delete right after hits one line at most
		const at = clamp(lo, 0, end)
		return [at, at]
	}
	let b = hi
	while (now(b) < 0) b--
	const ends = [now(a), now(b)]
	return [Math.min(...ends), Math.max(...ends)]
}

/** One coordinate of a cell; `was` and `is`: the current range before and after */
function movePoint(
	at: number,
	was: [number, number],
	is: [number, number],
	now: Now,
	end: number
): number {
	const to = now(at)
	// shift-extension can leave the active cell outside the range
	if (at < was[0] || at > was[1]) return clamp(to >= 0 ? to : at, 0, end)
	// a corner whose line is gone stays the same corner
	return clamp(to >= 0 ? to : at === was[1] ? is[1] : is[0], is[0], is[1])
}

/** `sel` moved with its lines; `spans` as `sel.ranges`, `end` the last cell of the axes now */
function moveSelection(
	sel: Selection,
	end: CellPos,
	spans: { rows: SpanMove; cols: SpanMove }[],
	active: { rows: Now; cols: Now },
	anchor: { rows: Now; cols: Now }
): Selection {
	const ranges = sel.ranges.map((g, i): RankRange => {
		const [r0, r1] = moveSpan(g.r0, g.r1, spans[i].rows, end.r)
		const [c0, c1] = moveSpan(g.c0, g.c1, spans[i].cols, end.c)
		return { r0, c0, r1, c1 }
	})
	const was = currentRange(sel)
	const is = ranges[ranges.length - 1]
	const pos = (p: CellPos, now: { rows: Now; cols: Now }): CellPos => ({
		r: movePoint(p.r, [was.r0, was.r1], [is.r0, is.r1], now.rows, end.r),
		c: movePoint(p.c, [was.c0, was.c1], [is.c0, is.c1], now.cols, end.c)
	})
	return { ...sel, active: pos(sel.active, active), anchor: pos(sel.anchor, anchor), ranges }
}

const lastCell = ({ rows, cols }: SelectionAxes, tail: TailLengths): CellPos => ({
	r: rows.length + tail.rows - 1,
	c: cols.length + tail.cols - 1
})

/**
 * The selection on the same rows and columns after a peer inserted or deleted some: `before` and
 * `after` are the sheet's axes, `tail` its virtual-tail lengths.
 */
export function reanchor(
	sel: Selection,
	before: SelectionAxes,
	after: SelectionAxes,
	tail: TailLengths
): Selection {
	const was = lastCell(before, tail)
	const rows: Now = (rank) => movedRank(before.rows, after.rows, rank)
	const cols: Now = (rank) => movedRank(before.cols, after.cols, rank)
	const spans = sel.ranges.map((g) => ({
		rows: { now: rows, full: g.r0 === 0 && g.r1 >= was.r },
		cols: { now: cols, full: g.c0 === 0 && g.c1 >= was.c }
	}))
	return moveSelection(sel, lastCell(after, tail), spans, { rows, cols }, { rows, cols })
}

/** The lines of a range on one axis */
interface SpanIds {
	/** From the first one on; those in the virtual tail have no id. Empty when `full` */
	lines: string[]
	/** The range covers the whole axis with its tail */
	full: boolean
}

interface CellIds {
	row?: string
	col?: string
}

/** The lines a `Selection` is on by id, to find them again after the axes changed */
export interface SelectionIds {
	active: CellIds
	anchor: CellIds
	/** As `Selection.ranges` */
	ranges: { rows: SpanIds; cols: SpanIds }[]
}

export function selectionIds(sel: Selection, axes: SelectionAxes, tail: TailLengths): SelectionIds {
	const { rows, cols } = axes
	const end = lastCell(axes, tail)
	const span = (lo: number, hi: number, axis: RankMap<string>, last: number): SpanIds => {
		const full = lo === 0 && hi >= last
		const lines: string[] = []
		if (!full) {
			for (let i = lo; i <= Math.min(hi, axis.length - 1); i++) {
				lines.push(axis.idAt(i) as string)
			}
		}
		return { lines, full }
	}
	const cell = (p: CellPos): CellIds => ({ row: rows.idAt(p.r), col: cols.idAt(p.c) })
	return {
		active: cell(sel.active),
		anchor: cell(sel.anchor),
		ranges: sel.ranges.map((g) => ({
			rows: span(g.r0, g.r1, rows, end.r),
			cols: span(g.c0, g.c1, cols, end.c)
		}))
	}
}

/**
 * `sel` on the lines `ids` (its `selectionIds`) names, at their ranks in `axes`. Unlike `reanchor`
 * it needs no copy of the old axes, so an undo step can keep the ids. The price: a line in the
 * virtual tail keeps its rank instead of its distance from the last real line.
 */
export function restoreSelection(
	sel: Selection,
	ids: SelectionIds,
	axes: SelectionAxes,
	tail: TailLengths
): Selection {
	const end = lastCell(axes, tail)
	const row = (id: string | undefined, rank: number) =>
		id === undefined ? Math.min(rank, end.r) : axes.rows.rankOf(id)
	const col = (id: string | undefined, rank: number) =>
		id === undefined ? Math.min(rank, end.c) : axes.cols.rankOf(id)
	const spans = sel.ranges.map((g, i) => {
		const { rows, cols } = ids.ranges[i]
		return {
			rows: { now: (rank: number) => row(rows.lines[rank - g.r0], rank), full: rows.full },
			cols: { now: (rank: number) => col(cols.lines[rank - g.c0], rank), full: cols.full }
		}
	})
	const cell = (c: CellIds) => ({
		rows: (rank: number) => row(c.row, rank),
		cols: (rank: number) => col(c.col, rank)
	})
	return moveSelection(sel, end, spans, cell(ids.active), cell(ids.anchor))
}

/** The moving corner of the current range (what shift+arrow steps from) */
export function focusOf(sel: Selection): CellPos {
	const g = currentRange(sel)
	return {
		r: sel.anchor.r <= g.r0 ? g.r1 : g.r0,
		c: sel.anchor.c <= g.c0 ? g.c1 : g.c0
	}
}

/** One visible step from `from` along an axis, leaving merges by their far edge */
function step(nav: Nav, from: CellPos, dr: number, dc: number): CellPos {
	const m = nav.mergeAt(from.r, from.c)
	let { r, c } = from
	if (dr) {
		r = dr > 0 ? (m ? m.r1 : r) : m ? m.r0 : r
		do r += dr
		while (r > 0 && r < nav.rows - 1 && nav.rowHidden(r))
		r = clamp(r, 0, nav.rows - 1)
		if (nav.rowHidden(r)) r = from.r
	}
	if (dc) {
		c = dc > 0 ? (m ? m.c1 : c) : m ? m.c0 : c
		do c += dc
		while (c > 0 && c < nav.cols - 1 && nav.colHidden(c))
		c = clamp(c, 0, nav.cols - 1)
		if (nav.colHidden(c)) c = from.c
	}
	return { r, c }
}

/** Ctrl+arrow: the data edge in direction (dr, dc), Excel rules */
function jumpFrom(nav: Nav, from: CellPos, dr: number, dc: number): CellPos {
	let cur = from
	let next = step(nav, cur, dr, dc)
	if (next.r === cur.r && next.c === cur.c) return cur
	if (!nav.isEmpty(cur.r, cur.c) && !nav.isEmpty(next.r, next.c)) {
		// run to the last filled cell
		for (;;) {
			const n = step(nav, next, dr, dc)
			if ((n.r === next.r && n.c === next.c) || nav.isEmpty(n.r, n.c)) return next
			next = n
		}
	}
	// skip blanks to the next filled cell, or the sheet edge
	for (;;) {
		if (!nav.isEmpty(next.r, next.c)) return next
		cur = next
		next = step(nav, cur, dr, dc)
		if (next.r === cur.r && next.c === cur.c) return cur
	}
}

export function moveTo(sel: Selection, nav: Nav, r: number, c: number): Selection {
	return single(sel.sheet, nav, { r: clamp(r, 0, nav.rows - 1), c: clamp(c, 0, nav.cols - 1) })
}

/** Current range = rect(anchor, (r, c)); active stays */
export function extendTo(sel: Selection, nav: Nav, r: number, c: number): Selection {
	const rc = { r: clamp(r, 0, nav.rows - 1), c: clamp(c, 0, nav.cols - 1) }
	const range = expandMerges(nav, { r0: sel.anchor.r, c0: sel.anchor.c, r1: rc.r, c1: rc.c })
	return { ...sel, ranges: [...sel.ranges.slice(0, -1), range] }
}

/** Arrow keys: collapse and move (or extend with shift; `jump` = Ctrl) */
export function move(
	sel: Selection,
	nav: Nav,
	dr: number,
	dc: number,
	extend = false,
	jump = false
): Selection {
	const from = extend ? focusOf(sel) : sel.active
	const to = jump ? jumpFrom(nav, from, dr, dc) : step(nav, from, dr, dc)
	return extend ? extendTo(sel, nav, to.r, to.c) : moveTo(sel, nav, to.r, to.c)
}

/** PgUp/PgDn: `rows` visible rows per page */
export function page(
	sel: Selection,
	nav: Nav,
	dir: 1 | -1,
	rows: number,
	extend = false
): Selection {
	const from = extend ? focusOf(sel) : sel.active
	let r = clamp(from.r + dir * Math.max(1, rows), 0, nav.rows - 1)
	while (r > 0 && r < nav.rows - 1 && nav.rowHidden(r)) r += dir
	return extend ? extendTo(sel, nav, r, from.c) : moveTo(sel, nav, r, from.c)
}

/** Ctrl/Cmd+click: a new single-cell range, keeping the others */
export function addRange(sel: Selection, nav: Nav, r: number, c: number): Selection {
	const s = moveTo(sel, nav, r, c)
	return { ...s, ranges: [...sel.ranges, ...s.ranges] }
}

/** Header-click modifier: plain, shift, ctrl/cmd */
export type Mode = 'replace' | 'extend' | 'add'

/** `cell(i)`: the i-th of `count` cells of the line; the first one that shows becomes active */
function lines(
	sel: Selection,
	nav: Nav,
	range: RankRange,
	cell: (i: number) => CellPos,
	count: number,
	mode: Mode
): Selection {
	if (mode === 'extend')
		return { ...sel, ranges: [...sel.ranges.slice(0, -1), normalizeRange(range)] }
	const anchor = cell(0)
	// typing goes to the active cell: never one that a merge covers or that is hidden
	let active = origin(nav, anchor.r, anchor.c)
	for (let i = 0; i < count; i++) {
		const p = cell(i)
		const o = origin(nav, p.r, p.c)
		if (o.r !== p.r || o.c !== p.c || nav.rowHidden(p.r) || nav.colHidden(p.c)) continue
		active = p
		break
	}
	const s = { sheet: sel.sheet, active, anchor, ranges: [range] }
	return mode === 'add' ? { ...s, ranges: [...sel.ranges, range] } : s
}

/** Row header click (shift extends from the anchor row, ctrl adds) */
export function selectRow(sel: Selection, nav: Nav, r: number, mode: Mode = 'replace'): Selection {
	const row = clamp(r, 0, nav.rows - 1)
	const r0 = mode === 'extend' ? sel.anchor.r : row
	const range = { r0, c0: 0, r1: row, c1: nav.cols - 1 }
	return lines(sel, nav, range, (c) => ({ r: row, c }), nav.cols, mode)
}

export function selectCol(sel: Selection, nav: Nav, c: number, mode: Mode = 'replace'): Selection {
	const col = clamp(c, 0, nav.cols - 1)
	const c0 = mode === 'extend' ? sel.anchor.c : col
	const range = { r0: 0, c0, r1: nav.rows - 1, c1: col }
	return lines(sel, nav, range, (r) => ({ r, c: col }), nav.rows, mode)
}

export function selectAll(sel: Selection, nav: Nav): Selection {
	return {
		...sel,
		anchor: sel.active,
		ranges: [{ r0: 0, c0: 0, r1: nav.rows - 1, c1: nav.cols - 1 }]
	}
}

/** Tab/Enter: inside a multi-cell current range the active cell wraps within it (Tab row-wise,
 * Enter column-wise, shift reverses); otherwise a plain move */
export function cycle(sel: Selection, nav: Nav, dr: number, dc: number): Selection {
	const g = currentRange(sel)
	if (sel.ranges.length === 1 && g.r0 === g.r1 && g.c0 === g.c1) return move(sel, nav, dr, dc)
	if (sel.ranges.length === 1) {
		const m = nav.mergeAt(sel.active.r, sel.active.c)
		if (m && m.r0 === g.r0 && m.c0 === g.c0 && m.r1 === g.r1 && m.c1 === g.c1) {
			return move(sel, nav, dr, dc)
		}
	}
	// wraps within the current range only; Excel also walks across ctrl-added ranges
	let { r, c } = sel.active
	const h = g.r1 - g.r0 + 1
	const w = g.c1 - g.c0 + 1
	for (let i = 0; i < h * w; i++) {
		if (dc) {
			c += dc
			if (c > g.c1) [c, r] = [g.c0, r + 1 > g.r1 ? g.r0 : r + 1]
			else if (c < g.c0) [c, r] = [g.c1, r - 1 < g.r0 ? g.r1 : r - 1]
		} else {
			r += dr
			if (r > g.r1) [r, c] = [g.r0, c + 1 > g.c1 ? g.c0 : c + 1]
			else if (r < g.r0) [r, c] = [g.r1, c - 1 < g.c0 ? g.c1 : c - 1]
		}
		const o = origin(nav, r, c)
		if (nav.rowHidden(r) || nav.colHidden(c) || o.r !== r || o.c !== c) continue
		break
	}
	return { ...sel, active: { r, c } }
}

// vim: ts=4
