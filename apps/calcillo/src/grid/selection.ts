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

/** One axis of `reanchor`: [first, last] of a span after the change */
function reanchorSpan(
	[lo, hi]: [number, number],
	before: RankMap<string>,
	after: RankMap<string>,
	tail: number
): [number, number] {
	const end = after.length + tail - 1
	if (lo === 0 && hi >= before.length + tail - 1) return [0, end]
	let a = lo
	while (a <= hi && movedRank(before, after, a) < 0) a++
	if (a > hi) {
		// every line is gone: one rank, so that a delete right after hits one line at most
		const at = clamp(lo, 0, end)
		return [at, at]
	}
	let b = hi
	while (movedRank(before, after, b) < 0) b--
	const ends = [movedRank(before, after, a), movedRank(before, after, b)]
	return [Math.min(...ends), Math.max(...ends)]
}

/**
 * The selection on the same rows and columns after a peer inserted or deleted some: `before` and
 * `after` are the sheet's axes, `tail` its virtual-tail lengths.
 */
export function reanchor(
	sel: Selection,
	before: SelectionAxes,
	after: SelectionAxes,
	tail: { rows: number; cols: number }
): Selection {
	const rows = (g: RankRange) => reanchorSpan([g.r0, g.r1], before.rows, after.rows, tail.rows)
	const cols = (g: RankRange) => reanchorSpan([g.c0, g.c1], before.cols, after.cols, tail.cols)
	const cur = currentRange(sel)
	/** A corner whose line is gone stays the same corner of the current range */
	const point = (
		at: number,
		hi: number,
		[a, b]: [number, number],
		x: RankMap<string>,
		y: RankMap<string>
	) => {
		const to = movedRank(x, y, at)
		return clamp(to >= 0 ? to : at === hi ? b : a, a, b)
	}
	const pos = (p: CellPos): CellPos => ({
		r: point(p.r, cur.r1, rows(cur), before.rows, after.rows),
		c: point(p.c, cur.c1, cols(cur), before.cols, after.cols)
	})
	return {
		...sel,
		active: pos(sel.active),
		anchor: pos(sel.anchor),
		ranges: sel.ranges.map((g) => {
			const [r0, r1] = rows(g)
			const [c0, c1] = cols(g)
			return { r0, c0, r1, c1 }
		})
	}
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
