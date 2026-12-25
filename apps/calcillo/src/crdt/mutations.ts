// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Atomic document mutations. Each one is a single transaction with USER_ORIGIN; inside an outer
// transaction, that one's origin counts. Structural deletes shrink ranges and repair in that same
// transaction. Nothing derived (computed values, display text) is ever written. A mutation on a
// missing sheet is a no-op.

import { deleteItems } from '@cloudillo/crdt'
import * as Y from 'yjs'

import type { AstNode } from '../engine/ast'
import type { Extend, SheetAxes } from '../engine/codec'
import { mapRefs, offsetRefs } from '../engine/refs'
import { DEFAULT_COLS, DEFAULT_ROWS, edgeRank, MAX_COLS, MAX_ROWS, RankMap } from '../model/axis'
import type { CellInput } from '../model/cell'
import type { RuleId } from '../model/ids'
import {
	type CellKey,
	type ColId,
	cellKey,
	generateColIds,
	generateNameId,
	generateRowIds,
	generateRuleId,
	generateSheetId,
	type NameId,
	type RowId,
	type SheetId,
	START_COL,
	START_ROW,
	splitCellKey
} from '../model/ids'
import {
	type IdRange,
	idRangeToRank,
	intersectRanges,
	normalizeRange,
	type RankRange,
	rangeContains,
	rankRangeToId,
	subtractRange
} from '../model/range'
import {
	type CondFormatRule,
	EXPR_KEYS,
	type Hyperlink,
	isReadableRule,
	type MergeInfo,
	type NamedRange,
	type ValidationRule
} from '../model/records'
import {
	canonicalStyle,
	mergeStyle,
	type Style,
	type StyleId,
	type StylePatch,
	styleId
} from '../model/style'
import { TOKEN_OPEN } from '../model/token'
import { anchorRule, fromTopLeft, mapFormula } from './anchor'
import {
	buildSheetMap,
	eachCell,
	getSheet,
	getWorkbook,
	readCell,
	readLink,
	readMerges,
	readNames,
	readSheetOrder,
	resolveStyle,
	type Sheet,
	shownCondFormats,
	styleOf,
	type Workbook
} from './doc'
import { USER_ORIGIN } from './origins'
import { mergeRankRange, repairAfterDelete } from './repair'

type Axis = 'row' | 'col'

/** Ids to append to the axes (caller-generated tail ids) */
export interface AxisIds {
	rows?: readonly RowId[]
	cols?: readonly ColId[]
}

/** One cell write; `input: null` deletes the cell's content */
export interface CellEntry {
	row: RowId
	col: ColId
	input: CellInput | null
}

/** Run `fn` on the sheet inside one transaction; no-op when the sheet is gone */
function edit(yDoc: Y.Doc, sheetId: SheetId, fn: (sheet: Sheet, wb: Workbook) => void): void {
	yDoc.transact(() => {
		const sheet = getSheet(yDoc, sheetId)
		if (sheet) fn(sheet, getWorkbook(yDoc))
	}, USER_ORIGIN)
}

/** Fresh rank maps (mutations never trust the cache: an outer transaction may have edited) */
function axesOf(s: Sheet) {
	return { rows: new RankMap(s.rowOrder.toArray()), cols: new RankMap(s.colOrder.toArray()) }
}

const inSpan = (rank: number, a: number, b: number) => rank >= a && rank <= b

/** Ids of ranks a..b clipped to the materialized axis */
function idsIn<Id extends string>(map: RankMap<Id>, a: number, b: number): Id[] {
	const out: Id[] = []
	for (let r = Math.max(0, a); r <= Math.min(b, map.length - 1); r++) out.push(map.idAt(r) as Id)
	return out
}

/** New rows get their `cells` row map together with their id (see `buildSheetMap`) */
function addRowMaps(s: Sheet, rows: readonly RowId[]): void {
	for (const row of rows) s.cells.set(row, new Y.Map<CellInput>())
}

const tails = new WeakMap<Y.Doc, Set<string>>()

/** Ids this client appended to a tail in this session, which undo must keep (`crdt/undo`) */
export function tailIds(yDoc: Y.Doc): ReadonlySet<string> {
	return tails.get(yDoc) ?? new Set()
}

function appendAxis(s: Sheet, ids: AxisIds): void {
	const doc = s.map.doc
	if (doc) {
		const tail = tails.get(doc) ?? new Set()
		for (const id of [...(ids.rows ?? []), ...(ids.cols ?? [])]) tail.add(id)
		tails.set(doc, tail)
	}
	if (ids.rows?.length) {
		s.rowOrder.push([...ids.rows])
		addRowMaps(s, ids.rows)
	}
	if (ids.cols?.length) s.colOrder.push([...ids.cols])
}

/** Content with fewer blank rows than this below it gets spare ones */
export const SPARE_MIN = 20
/** How many blank rows then follow it */
export const SPARE_ROWS = 50

/**
 * Keep blank rows below the content just written into the rows `written`: two people who type there at
 * once then use rows that both have, and stay on their own. Not after a write that extends the rows
 * itself: with spare rows from both clients, the second value would land that much further down.
 */
function addSpareRows(s: Sheet, written: ReadonlySet<RowId>, extend?: AxisIds): void {
	if (!written.size || extend?.rows?.length) return
	const len = s.rowOrder.length
	// runs on every keystroke: the last ids decide, without a rank map
	const last = s.rowOrder.slice(Math.max(0, len - SPARE_MIN)).reverse()
	const below = last.findIndex((id) => written.has(id))
	if (below < 0) return
	const count = Math.min(SPARE_ROWS - below, MAX_ROWS - len)
	if (count > 0) appendAxis(s, { rows: generateRowIds(count) })
}

/** Write one cell's content; null deletes it */
function putInput(s: Sheet, row: RowId, col: ColId, input: CellInput | null): void {
	let rowMap = s.cells.get(row)
	if (input === null) {
		rowMap?.delete(col)
		return
	}
	if (!rowMap) {
		// only rows that arrived without a row map (e.g. an import) get here
		rowMap = new Y.Map()
		s.cells.set(row, rowMap)
	}
	rowMap.set(col, input)
}

/** Write cells; content near the last row adds spare rows (`addSpareRows`), unless `noSpares` */
export function setCells(
	yDoc: Y.Doc,
	sheetId: SheetId,
	entries: Iterable<CellEntry>,
	opts: { extend?: AxisIds; noSpares?: boolean } = {}
): void {
	edit(yDoc, sheetId, (s) => {
		if (opts.extend) appendAxis(s, opts.extend)
		const written = new Set<RowId>()
		for (const { row, col, input } of entries) {
			putInput(s, row, col, input)
			if (input) written.add(row)
		}
		if (!opts.noSpares) addSpareRows(s, written, opts.extend)
	})
}

/** Delete cell contents in `range` (`Infinity` ends allowed); styles stay */
export function clearCells(yDoc: Y.Doc, sheetId: SheetId, range: RankRange): void {
	edit(yDoc, sheetId, (s) => {
		const { rows, cols } = axesOf(s)
		const r = normalizeRange(range)
		for (const [row, rowMap] of s.cells.entries()) {
			if (!inSpan(rows.rankOf(row as RowId), r.r0, r.r1)) continue
			for (const col of Array.from(rowMap.keys())) {
				if (inSpan(cols.rankOf(col as ColId), r.c0, r.c1)) rowMap.delete(col)
			}
		}
	})
}

/**
 * One pasted cell. `input: null` clears the content; `style`/`link`: `undefined` keeps the
 * target's, `null` clears it (the row's or column's style then shows). `style: {}` is explicitly
 * the default one, also in a styled row or column.
 */
export interface BlockCell {
	input: CellInput | null
	style?: Style | null
	link?: Hyperlink | null
}

/** A cell as `putCell` recreates it elsewhere: the style is what shows, whichever line set it */
function readBlockCell(s: Sheet, reg: Y.Map<Style>, row: RowId, col: ColId): BlockCell {
	return {
		input: readCell(s, row, col) ?? null,
		style: resolveStyle(reg, s, row, col),
		link: readLink(s, cellKey(row, col)) ?? null
	}
}

/** Put one cell's content, style and hyperlink (style registered by content hash) */
function putCell(s: Sheet, reg: Y.Map<Style>, row: RowId, col: ColId, cell: BlockCell): void {
	putInput(s, row, col, cell.input)
	const k = cellKey(row, col)
	if (cell.style === null) s.styles.delete(k)
	else if (cell.style) pointStyle(s, reg, row, col, canonicalStyle(cell.style))
	if (cell.link === null) s.hyperlinks.delete(k)
	else if (cell.link) s.hyperlinks.set(k, cell.link)
}

/**
 * Write a row-major block with its top-left at rank `at`. Tail ids the block (or its
 * re-anchored formulas) need are caller-generated and appended first via `extend`; cells
 * still past the axis after that are skipped, and so is a null one. `replaceMerges`: the merges the
 * block touches go first. `merges`: what to merge afterwards, in sheet ranks. Content near the last row
 * adds spare rows, unless `noSpares`: a block that fills whole columns would no longer fill them.
 */
export function pasteBlock(
	yDoc: Y.Doc,
	sheetId: SheetId,
	at: { r: number; c: number },
	block: readonly (readonly (BlockCell | null)[])[],
	opts: {
		extend?: AxisIds
		merges?: readonly RankRange[]
		replaceMerges?: boolean
		noSpares?: boolean
	} = {}
): void {
	edit(yDoc, sheetId, (s, wb) => {
		if (opts.extend) appendAxis(s, opts.extend)
		const { rows, cols } = axesOf(s)
		if (opts.replaceMerges) {
			const w = block.reduce((n, line) => Math.max(n, line.length), 0)
			const target = { r0: at.r, c0: at.c, r1: at.r + block.length - 1, c1: at.c + w - 1 }
			removeMerges(s, target, rows, cols)
		}
		const written = new Set<RowId>()
		block.forEach((line, i) => {
			const row = rows.idAt(at.r + i)
			if (!row) return
			line.forEach((cell, j) => {
				const col = cols.idAt(at.c + j)
				if (!col || !cell) return
				putCell(s, wb.styleReg, row, col, cell)
				if (cell.input) written.add(row)
			})
		})
		for (const m of opts.merges ?? []) mergeIn(s, m, rows, cols)
		if (!opts.noSpares) addSpareRows(s, written, opts.extend)
	})
}

/** Pass every formula in the workbook through `rewrite(f, itsSheet)`; write the changed ones */
function rewriteFormulas(yDoc: Y.Doc, rewrite: (f: string, sheet: SheetId) => string): void {
	// an O(formulas) scan; an index of the formulas by what they read if it gets slow
	for (const id of readSheetOrder(yDoc)) {
		const s = getSheet(yDoc, id)
		if (!s) continue
		// writing an existing key keeps its place, so it is safe while iterating
		for (const [row, col, input] of eachCell(s)) {
			if (!('f' in input)) continue
			const f = rewrite(input.f, id)
			if (f !== input.f) s.cells.get(row)?.set(col, { f })
		}
	}
}

/**
 * Move the cells of `from` (content, style, hyperlink, the merges inside) so its top-left lands on
 * `to`, the target's previous cells and merges replaced (Excel cut/paste). Then every formula and
 * rule expression in the workbook, the moved ones included, is passed through
 * `rewrite(f, itsSheet)`; changed ones are written. Names, conditional formats and validations
 * follow the cells they cover (`moveNames`, `moveRules`).
 * Tail ids for the target come in `extend` (appended first); the part of `from` in the virtual tail
 * needs none. `noSpares` as in `pasteBlock`. All in one transaction.
 */
export function moveRange(
	yDoc: Y.Doc,
	sheetId: SheetId,
	from: RankRange,
	to: { r: number; c: number },
	rewrite: (f: string, sheet: SheetId) => string,
	opts: { extend?: AxisIds; noSpares?: boolean } = {}
): void {
	edit(yDoc, sheetId, (s, wb) => {
		const full = normalizeRange(from)
		// before the tail grows: what lies past the end holds nothing to move
		const src: RankRange = {
			...full,
			r1: Math.min(full.r1, s.rowOrder.length - 1),
			c1: Math.min(full.c1, s.colOrder.length - 1)
		}
		const blank = src.r1 < src.r0 || src.c1 < src.c0
		const toEnd: ToEnd = {
			rows: src.r1 === s.rowOrder.length - 1,
			cols: src.c1 === s.colOrder.length - 1
		}
		if (opts.extend) appendAxis(s, opts.extend)
		const { rows, cols } = axesOf(s)
		const dr = to.r - src.r0
		const dc = to.c - src.c0
		// no ids for the target (past the tail cap): clearing the source would lose it
		if (!blank && (!rows.idAt(src.r1 + dr) || !cols.idAt(src.c1 + dc))) return
		const merges: RankRange[] = []
		for (const [key, m] of readMerges(s)) {
			const mr = mergeRankRange(m, rows, cols)
			if (!mr) continue
			const g = normalizeRange(mr)
			if (!rangeContains(src, g.r0, g.c0) || !rangeContains(src, g.r1, g.c1)) continue
			merges.push({ r0: g.r0 + dr, c0: g.c0 + dc, r1: g.r1 + dr, c1: g.c1 + dc })
			s.merges.delete(key)
		}
		const target = { r0: to.r, c0: to.c, r1: full.r1 + dr, c1: full.c1 + dc }
		removeMerges(s, target, rows, cols)
		for (const g of merges) putMerge(s, g, rows, cols)
		// read the whole source first: source and target may overlap
		const moved: [RowId, ColId, BlockCell][] = []
		for (let r = src.r0; r <= src.r1; r++) {
			const row = rows.idAt(r)
			const toRow = rows.idAt(r + dr)
			for (let c = src.c0; c <= src.c1; c++) {
				const col = cols.idAt(c)
				const toCol = cols.idAt(c + dc)
				if (!row || !col) continue
				const cell = readBlockCell(s, wb.styleReg, row, col)
				putCell(s, wb.styleReg, row, col, { input: null, style: null, link: null })
				if (toRow && toCol) moved.push([toRow, toCol, cell])
			}
		}
		// the target's old cells go too (an empty source cell clears its target)
		for (const row of idsIn(rows, target.r0, target.r1)) {
			for (const col of idsIn(cols, target.c0, target.c1)) {
				putCell(s, wb.styleReg, row, col, { input: null, style: null, link: null })
			}
		}
		for (const [row, col, cell] of moved) putCell(s, wb.styleReg, row, col, cell)
		rewriteFormulas(yDoc, rewrite)
		moveNames(yDoc, s, src, toEnd, { dr, dc })
		moveRules(yDoc, s, src, toEnd, target, { dr, dc }, rewrite)
		if (!opts.noSpares) {
			const written = new Set(moved.flatMap(([row, , cell]) => (cell.input ? [row] : [])))
			addSpareRows(s, written, opts.extend)
		}
	})
}

/** Does a moved block reach the last existing row / column (before the move adds any)? */
interface ToEnd {
	rows: boolean
	cols: boolean
}

/** The corner ids of a range */
interface RangeEnds {
	r0: RowId
	c0: ColId
	r1: RowId
	c1: ColId
}

/**
 * The ends of range `r` after a block moved by `d`; null when they stay. `rowTo`/`colTo` give the new
 * id of a line the block holds. The range follows when all of it moved. One edge follows when all of
 * that edge moved, and only towards or away from the opposite edge, so the range keeps its other
 * lines. Any other move of a part leaves the range as it is.
 * An end of the sheet maps to itself, and only when the last line moves.
 * An edge that passes the opposite one leaves the ends in reverse order
 */
export function moveEnds(
	r: RangeEnds,
	rowTo: (id: RowId) => RowId | undefined,
	colTo: (id: ColId) => ColId | undefined,
	d: { dr: number; dc: number }
): RangeEnds | null {
	const [r0, r1] = [rowTo(r.r0), rowTo(r.r1)]
	const [c0, c1] = [colTo(r.c0), colTo(r.c1)]
	if (r0 && r1 && c0 && c1) return { r0, c0, r1, c1 }
	if (c0 && c1 && d.dc === 0) {
		if (r0) return { ...r, r0 }
		if (r1 && r1 !== r.r1) return { ...r, r1 }
	}
	if (r0 && r1 && d.dr === 0) {
		if (c0) return { ...r, c0 }
		if (c1 && c1 !== r.c1) return { ...r, c1 }
	}
	return null
}

/** Names follow a move as the ranges in formulas do (`moveEnds`) */
function moveNames(
	yDoc: Y.Doc,
	s: Sheet,
	src: RankRange,
	toEnd: ToEnd,
	d: { dr: number; dc: number }
): void {
	const { rows, cols } = axesOf(s)
	const movedRow = (id: RowId): RowId | undefined => {
		if (id === START_ROW && (!toEnd.rows || src.r0 > 0)) return undefined
		if (id === START_ROW && d.dr) return rows.idAt(d.dr)
		if (edgeRank(id) >= 0) return toEnd.rows ? id : undefined
		const r = rows.rankOf(id)
		return inSpan(r, src.r0, src.r1) ? rows.idAt(r + d.dr) : undefined
	}
	const movedCol = (id: ColId): ColId | undefined => {
		if (id === START_COL && (!toEnd.cols || src.c0 > 0)) return undefined
		if (id === START_COL && d.dc) return cols.idAt(d.dc)
		if (edgeRank(id) >= 0) return toEnd.cols ? id : undefined
		const c = cols.rankOf(id)
		return inSpan(c, src.c0, src.c1) ? cols.idAt(c + d.dc) : undefined
	}
	for (const [id, n] of readNames(yDoc)) {
		if (n.sheetId !== s.id) continue
		const ends = moveEnds({ r0: n.r0, c0: n.c0, r1: n.r1, c1: n.c1 }, movedRow, movedCol, d)
		if (ends) getWorkbook(yDoc).names.set(id, { ...n, ...ends })
	}
}

/**
 * `rule` on `ranges`, its expressions kept relative to their top-left cell: `from` is where they
 * count from now, `at` (before a move) where they will. `shift` moves an expression by the distance,
 * and `rewrite` then changes each one. The same object when nothing changes
 */
function rerange<T extends CondFormatRule | ValidationRule>(
	yDoc: Y.Doc,
	rule: T,
	sheet: SheetId,
	ranges: IdRange[],
	from: RankRange | null,
	at: RankRange | null,
	rewrite: (f: string, sheet: SheetId) => string = (f) => f,
	shift = (expr: string, d: { r: number; c: number }) => shiftExpr(yDoc, expr, sheet, d)
): T {
	const d = from && at ? { r: at.r0 - from.r0, c: at.c0 - from.c0 } : { r: 0, c: 0 }
	const next = { ...rule, ranges } as T & Record<string, unknown>
	let changed = ranges !== rule.ranges
	for (const key of EXPR_KEYS) {
		const expr = next[key]
		if (typeof expr !== 'string') continue
		const shifted = d.r || d.c ? shift(expr, d) : expr
		const out = rewrite(shifted, sheet)
		if (out === expr) continue
		;(next as Record<string, unknown>)[key] = out
		changed = true
	}
	return changed ? next : rule
}

/**
 * After a move of `src` to `target`: the part of a rule's ranges inside `src` moves along, and the
 * rest loses the target area, where only the moved cells' rules hold. A rule that moves in part is
 * split: the old one keeps what stays, a new one after it (the next priority) gets what moved.
 * A range to the end of the sheet stays open where its start and the last line move together.
 * Every rule expression in the workbook also goes through `rewrite`.
 */
function moveRules(
	yDoc: Y.Doc,
	s: Sheet,
	src: RankRange,
	toEnd: ToEnd,
	target: RankRange,
	{ dr, dc }: { dr: number; dc: number },
	rewrite: (f: string, sheet: SheetId) => string
): void {
	const { rows, cols } = axesOf(s)
	const rankOf = (r: IdRange) => (r.sheet === s.id ? idRangeToRank(r, rows, cols) : null)

	const targetToEnd: ToEnd = {
		rows: target.r1 >= rows.length - 1,
		cols: target.c1 >= cols.length - 1
	}
	/** `box`, run to the end of the sheet where it holds an open `r` from its start to the last line */
	const openLike = (box: RankRange, to: ToEnd, r: RankRange): RankRange => ({
		...box,
		r1: to.rows && r.r1 === MAX_ROWS - 1 && r.r0 >= box.r0 ? r.r1 : box.r1,
		c1: to.cols && r.c1 === MAX_COLS - 1 && r.c0 >= box.c0 ? r.c1 : box.c1
	})
	/**
	 * Ids of a piece that stays. One wholly past the last line has none to start at: it starts on the
	 * last line, whose cell just moved away, so lines added later still belong to it. Not where the
	 * target covers that line: then the piece is lost.
	 */
	const stayIds = (p: RankRange): IdRange | null => {
		const q = {
			...p,
			r0: p.r1 === MAX_ROWS - 1 ? Math.min(p.r0, rows.length - 1) : p.r0,
			c0: p.c1 === MAX_COLS - 1 ? Math.min(p.c0, cols.length - 1) : p.c0
		}
		return intersectRanges(q, target) ? null : rankRangeToId(s.id, q, rows, cols)
	}

	const replace = <T extends CondFormatRule | ValidationRule>(
		rule: T,
		sheet: SheetId,
		ranges: IdRange[],
		at: RankRange | null
	): T => rerange(yDoc, rule, sheet, ranges, rankOf(rule.ranges[0]), at, rewrite)

	/** What stays and what moved of a rule: null for none of it; the same object when unchanged */
	const split = <T extends CondFormatRule | ValidationRule>(
		rule: T,
		sheet: SheetId
	): [stays: T | null, moved: T | null] => {
		const stay: IdRange[] = []
		const go: RankRange[] = []
		let changed = false
		for (const range of rule.ranges) {
			const r = rankOf(range)
			const from = r && openLike(src, toEnd, r)
			const onto = r && openLike(target, targetToEnd, r)
			const inside = r && from && intersectRanges(r, from)
			if (!r || !from || !onto || (!inside && !intersectRanges(r, onto))) {
				stay.push(range)
				continue
			}
			changed = true
			if (inside) go.push(inside)
			for (const piece of subtractRange(r, from).flatMap((p) => subtractRange(p, onto))) {
				const ids = stayIds(piece)
				if (ids) stay.push(ids)
			}
		}
		if (!changed) return [replace(rule, sheet, rule.ranges, null), null]
		const landed = go
			.map((g) => ({
				r0: g.r0 + dr,
				c0: g.c0 + dc,
				r1: g.r1 === MAX_ROWS - 1 ? g.r1 : g.r1 + dr,
				c1: g.c1 === MAX_COLS - 1 ? g.c1 : g.c1 + dc
			}))
			.map((g) => rankRangeToId(s.id, g, rows, cols))
			.filter((g) => g !== null)
		return [
			stay.length ? replace(rule, sheet, stay, rankOf(stay[0])) : null,
			landed.length ? replace(rule, sheet, landed, go[0]) : null
		]
	}
	/** `split` of a stored rule of `sh`, to stored ones; null when nothing changes */
	const splitStored = <T extends CondFormatRule | ValidationRule>(stored: T, sh: Sheet) => {
		const rule = fromTopLeft(stored, sh.id, axesOf(sh))
		const [stays, moved] = split(rule, sh.id)
		if (stays === rule) return null
		// after `split`, which may have appended lines
		const axes = axesOf(sh)
		return [stays && anchorRule(stays, axes), moved && anchorRule(moved, axes)] as const
	}

	for (const id of readSheetOrder(yDoc)) {
		const sh = getSheet(yDoc, id)
		if (!sh) continue
		const rules = sh.condFormats.toArray()
		// from the end: a split inserts one
		for (let i = rules.length - 1; i >= 0; i--) {
			const rule = rules[i]
			if (!isReadableRule(rule)) continue
			const parts = splitStored(rule, sh)
			if (!parts) continue
			const [stays, moved] = parts
			const out = moved ? [stays ? { ...moved, id: generateRuleId() } : moved] : []
			if (stays) out.unshift(stays)
			sh.condFormats.delete(i, 1)
			if (out.length) sh.condFormats.insert(i, out)
		}
		for (const [key, rule] of Array.from(sh.validations.entries())) {
			if (!isReadableRule(rule)) continue
			const parts = splitStored(rule, sh)
			if (!parts) continue
			const [stays, moved] = parts
			if (stays ?? moved) sh.validations.set(key, (stays ?? moved) as ValidationRule)
			else sh.validations.delete(key)
			if (stays && moved) sh.validations.set(generateRuleId(), moved)
		}
	}
}

/**
 * Reorder the rows of `range`: the row at offset `perm[i]` lands on offset `i` with its
 * content, style and hyperlink, and each moved formula goes through `rewrite(f, dRow)`.
 * `rowOrder`/`colOrder` are never touched, so references from outside stay positional. The
 * range is clipped to the materialized axis; `perm` must match the clipped row count.
 */
export function sortRange(
	yDoc: Y.Doc,
	sheetId: SheetId,
	range: RankRange,
	perm: readonly number[],
	rewrite: (f: string, dRow: number) => string
): void {
	edit(yDoc, sheetId, (s, wb) => {
		const { rows, cols } = axesOf(s)
		const g = normalizeRange(range)
		const rowIds = idsIn(rows, g.r0, g.r1)
		const colIds = idsIn(cols, g.c0, g.c1)
		if (perm.length !== rowIds.length) return
		// read everything first: rows swap places
		const src = rowIds.map((row) =>
			colIds.map((col) => readBlockCell(s, wb.styleReg, row, col))
		)
		perm.forEach((from, i) => {
			if (from === i) return
			colIds.forEach((col, j) => {
				const cell = src[from][j]
				const input =
					cell.input && 'f' in cell.input
						? { f: rewrite(cell.input.f, i - from) }
						: cell.input
				putCell(s, wb.styleReg, rowIds[i], col, { ...cell, input })
			})
		})
	})
}

// Orphaned registry entries are never collected (they are tiny); add a GC pass on save/export if
// a document shows registry bloat.
function putStyle(reg: Y.Map<Style>, style: Style): StyleId {
	const id = styleId(style)
	if (!reg.has(id)) reg.set(id, style)
	return id
}

const isDefault = (s: Style) => Object.keys(s).length === 0

/** Give a cell the (canonical) `style`: a default one needs a pointer only to shadow a row/col style */
function pointStyle(s: Sheet, reg: Y.Map<Style>, row: RowId, col: ColId, style: Style): void {
	const k = cellKey(row, col)
	const below = s.rowStyles.get(row) ?? s.colStyles.get(col)
	if (isDefault(style) && isDefault(styleOf(reg, below))) s.styles.delete(k)
	else s.styles.set(k, putStyle(reg, style))
}

/**
 * Restyle `range` with `fn(current) → next` (`next` canonical). `c1: Infinity` = whole rows,
 * else `r1: Infinity` = whole columns: the line style (`rowStyles`/`colStyles`) is set and
 * existing cell styles in it are patched, plus the cells where a crossing col/row style would
 * otherwise shadow or replace the result. Other ranges are clipped to the materialized axis.
 */
function restyle(s: Sheet, reg: Y.Map<Style>, range: RankRange, fn: (base: Style) => Style) {
	const { rows, cols } = axesOf(s)
	const r = normalizeRange(range)
	const wholeRows = r.c1 === Number.POSITIVE_INFINITY
	const wholeCols = !wholeRows && r.r1 === Number.POSITIVE_INFINITY
	const rowIn = (id: string) => inSpan(rows.rankOf(id as RowId), r.r0, r.r1)
	const colIn = (id: string) => inSpan(cols.rankOf(id as ColId), r.c0, r.c1)

	// 1. target cells with their style before this edit
	const targets = new Map<CellKey, Style>()
	const add = (row: RowId, col: ColId) => {
		const k = cellKey(row, col)
		if (!targets.has(k)) targets.set(k, resolveStyle(reg, s, row, col))
	}
	if (wholeRows || wholeCols) {
		for (const k of s.styles.keys()) {
			const { row, col } = splitCellKey(k as CellKey)
			if (rowIn(row) && colIn(col)) add(row, col)
		}
		const lineIds: string[] = wholeRows ? idsIn(rows, r.r0, r.r1) : idsIn(cols, r.c0, r.c1)
		const cross = wholeRows ? s.colStyles : s.rowStyles
		for (const x of cross.keys()) {
			if (!(wholeRows ? colIn(x) : rowIn(x))) continue
			for (const id of lineIds) {
				if (wholeRows) add(id as RowId, x as ColId)
				else add(x as RowId, id as ColId)
			}
		}
		// 2. line styles
		const line: Y.Map<StyleId> = wholeRows ? s.rowStyles : s.colStyles
		for (const id of lineIds) {
			const next = fn(styleOf(reg, line.get(id)))
			if (isDefault(next)) line.delete(id)
			else line.set(id, putStyle(reg, next))
		}
	} else {
		for (const row of idsIn(rows, r.r0, r.r1)) {
			for (const col of idsIn(cols, r.c0, r.c1)) add(row, col)
		}
	}

	// 3. cell pointers
	for (const [k, base] of targets) {
		const { row, col } = splitCellKey(k)
		pointStyle(s, reg, row, col, fn(base))
	}
}

export function applyStyle(
	yDoc: Y.Doc,
	sheetId: SheetId,
	range: RankRange,
	patch: StylePatch
): void {
	edit(yDoc, sheetId, (s, wb) => {
		restyle(s, wb.styleReg, range, (base) => mergeStyle(base, patch))
	})
}

/** Reset `range` to the default style (same range conventions as `applyStyle`) */
export function clearStyle(yDoc: Y.Doc, sheetId: SheetId, range: RankRange): void {
	edit(yDoc, sheetId, (s, wb) => {
		restyle(s, wb.styleReg, range, () => ({}))
	})
}

/**
 * Append caller-generated tail ids. Two clients extending the same tail concurrently
 * both land — the axis grows twice and content written behind the second batch shifts rank.
 * It converges, and the spare rows (`addSpareRows`) make it rare. Ids derived from the sheet id and rank
 * would not do: both clients would create the row map of the same id, and the cells of one would be lost.
 */
export function extendAxis(yDoc: Y.Doc, sheetId: SheetId, ids: AxisIds): void {
	edit(yDoc, sheetId, (s) => appendAxis(s, ids))
}

/**
 * Insert `count` new ids before `atRank` (`atRank === length` appends; beyond it — the virtual
 * tail — is a no-op). Returns the new ids. Merges need no write: one whose range strictly
 * contains the insert point expands, because it is anchored to ids. So do ranges, and the formulas of a
 * rule on whole lines count from its `anchor`.
 */
function insertAxis(
	yDoc: Y.Doc,
	sheetId: SheetId,
	axis: Axis,
	atRank: number,
	count: number
): string[] {
	let out: string[] = []
	edit(yDoc, sheetId, (s) => {
		const arr = (axis === 'row' ? s.rowOrder : s.colOrder) as unknown as Y.Array<string>
		if (count <= 0 || atRank < 0 || atRank > arr.length) return
		const ids = axis === 'row' ? generateRowIds(count) : generateColIds(count)
		arr.insert(atRank, ids)
		if (axis === 'row') addRowMaps(s, ids as RowId[])
		out = ids
	})
	return out
}

export function insertRows(yDoc: Y.Doc, sheetId: SheetId, atRank: number, count: number): RowId[] {
	return insertAxis(yDoc, sheetId, 'row', atRank, count) as RowId[]
}

export function insertCols(yDoc: Y.Doc, sheetId: SheetId, atRank: number, count: number): ColId[] {
	return insertAxis(yDoc, sheetId, 'col', atRank, count) as ColId[]
}

/**
 * A rule expression of `sheet` with its relative refs shifted by `d`; the tail ids they need are
 * appended. `adjust` may replace the axes that the refs are resolved on
 */
function shiftExpr(
	yDoc: Y.Doc,
	expr: string,
	sheet: SheetId,
	d: { r: number; c: number },
	adjust?: (axes: Map<SheetId, SheetAxes>) => void
): string {
	return mapFormula(expr, (ast) => {
		const axes = new Map<SheetId, SheetAxes>()
		for (const id of readSheetOrder(yDoc)) {
			const sh = getSheet(yDoc, id)
			// fresh: an earlier expression may have appended tail ids
			if (sh) axes.set(id, axesOf(sh))
		}
		adjust?.(axes)
		const ctx = { sheetId: sheet, axes, sheets: new Map(), names: new Map() }
		const out: { ast: AstNode; extend: Extend } = offsetRefs(ast, d.r, d.c, ctx)
		for (const [id, ids] of out.extend) {
			const sh = getSheet(yDoc, id)
			if (sh) appendAxis(sh, ids)
		}
		return out.ast
	})
}

/** Pass every readable rule of a sheet through `fn`; write the ones it does not return as they are */
function editRules(s: Sheet, fn: <T extends CondFormatRule | ValidationRule>(rule: T) => T): void {
	s.condFormats.toArray().forEach((rule, i) => {
		const next = isReadableRule(rule) ? fn(rule) : rule
		if (next === rule) return
		s.condFormats.delete(i, 1)
		s.condFormats.insert(i, [next])
	})
	for (const [key, rule] of Array.from(s.validations.entries())) {
		const next = isReadableRule(rule) ? fn(rule) : rule
		if (next !== rule) s.validations.set(key, next)
	}
}

/**
 * An expression that counts from the first line, when a delete changes an axis of its sheet from
 * `before` to `after` and takes the line it was anchored to: its relative refs to that sheet stay on
 * the same ranks, so row 5 still looks at row 5. Those to other sheets do so already.
 * Two clients that delete first lines at the same time each write their own version, and the
 * one that stays may count from a line the other deleted; join them in `crdt/repair` if that happens
 */
function keepRanks(
	yDoc: Y.Doc,
	s: Sheet,
	axis: Axis,
	expr: string,
	before: readonly string[],
	after: readonly string[]
): string {
	if (!expr.includes(TOKEN_OPEN)) return expr
	const isRow = axis === 'row'
	return shiftExpr(yDoc, expr, s.id, { r: isRow ? 1 : 0, c: isRow ? 0 : 1 }, (axes) => {
		const own = axes.get(s.id)
		axes.clear()
		if (!own) return
		// shifted by one and read one back: the same rank, on the other lines
		const moved = new AnchorAxis(before, after, 1)
		if (isRow) own.rows = moved as RankMap<string> as RankMap<RowId>
		else own.cols = moved as RankMap<string> as RankMap<ColId>
		axes.set(s.id, own)
	})
}

/**
 * Before ranks at..last of one axis are deleted: move every stored range end among them to the
 * nearest id that survives inside its range. A range that dies whole keeps
 * its ends, so it reads as `#REF!`; a rule loses that range. One to the end of the sheet dies when
 * no real line is left in it. One from the start of the sheet stays there.
 */
function shrinkRanges(yDoc: Y.Doc, s: Sheet, axis: Axis, at: number, last: number): void {
	const isRow = axis === 'row'
	const prev = (isRow ? s.rowOrder : s.colOrder).toArray() as string[]
	const ranks = new RankMap(prev)
	const inside = (r: number) => r >= at && r <= last
	const without = <T>(ids: readonly T[]) => [...ids.slice(0, at), ...ids.slice(last + 1)]

	/** The new ends; the same array when neither moves, null when the range dies */
	const shrink = (ends: readonly [string, string]): readonly [string, string] | null => {
		if (ends[0] === START_ROW || ends[0] === START_COL) {
			return last - at + 1 < prev.length ? ends : null
		}
		const a = ranks.rankOf(ends[0])
		const b = ranks.rankOf(ends[1])
		if (a < 0 || b < 0 || (!inside(a) && !inside(b))) return ends
		if (inside(a) && inside(b)) return null
		const near = prev[(inside(a) ? b : a) > last ? last + 1 : at - 1]
		if (near === undefined) return null
		return inside(a) ? [near, ends[1]] : [ends[0], near]
	}
	/** The fields of a range record that change, {} for none, null when it dies */
	const shrinkRecord = (r: { r0: string; c0: string; r1: string; c1: string }) => {
		const ends: [string, string] = isRow ? [r.r0, r.r1] : [r.c0, r.c1]
		const next = shrink(ends)
		if (!next) return null
		if (next === ends) return {}
		return isRow ? { r0: next[0], r1: next[1] } : { c0: next[0], c1: next[1] }
	}
	const shrinkAst = (ast: AstNode, sheet: SheetId): AstNode => {
		let changed = false
		const out = mapRefs(ast, (n) => {
			if (n.kind === 'ref' || (n.sheet ?? sheet) !== s.id) return n
			if (n.kind === (isRow ? 'colrange' : 'rowrange')) return n
			const { from, to } = n as { from: object; to: object }
			const key = n.kind === 'range' ? axis : 'id'
			const id = (end: object) => (end as Record<string, string>)[key]
			const ends: [string, string] = [id(from), id(to)]
			const next = shrink(ends)
			if (!next || next === ends) return n
			changed = true
			return {
				...n,
				from: { ...from, [key]: next[0] },
				to: { ...to, [key]: next[1] }
			} as unknown as AstNode
		})
		return changed ? out : ast
	}
	const shrinkFormula = (f: string, sheet: SheetId) =>
		// only ranges shrink, and their two ends are adjacent tokens
		f.includes('⟧:⟦') ? mapFormula(f, (ast) => shrinkAst(ast, sheet)) : f

	rewriteFormulas(yDoc, shrinkFormula)
	for (const [id, n] of readNames(yDoc)) {
		const patch = n.sheetId === s.id && shrinkRecord(n)
		if (patch && Object.keys(patch).length) {
			getWorkbook(yDoc).names.set(id, { ...n, ...patch } as NamedRange)
		}
	}

	/**
	 * A rule expression is relative to the top-left of `ranges[0]`: when that cell moves by `d`, so
	 * do the relative refs. The moved axis reads ranks from before the delete and gives the ids
	 * that stand at the same distance from the new anchor after it.
	 */
	const reanchor = (expr: string, sheet: SheetId, d: { r: number; c: number }, newRank: number) =>
		shiftExpr(yDoc, expr, sheet, d, (axes) => {
			const own = axes.get(s.id)
			if (!own) return
			const now = (isRow ? s.rowOrder : s.colOrder).toArray() as string[]
			const gap = newRank > last ? last - at + 1 : 0
			const moved = new AnchorAxis(now, without(now), gap)
			if (isRow) own.rows = moved as RankMap<string> as RankMap<RowId>
			else own.cols = moved as RankMap<string> as RankMap<ColId>
		})

	/** The rule after the delete; the same object when nothing changes or it dies whole */
	const shrinkRule = <T extends CondFormatRule | ValidationRule>(
		stored: T,
		sheet: SheetId
	): T => {
		if (sheet !== s.id) {
			return rerange(yDoc, stored, sheet, stored.ranges, null, null, shrinkFormula)
		}
		const { rows, cols } = axesOf(s)
		const ranges: IdRange[] = []
		let changed = false
		for (const rg of stored.ranges) {
			const patch = shrinkRecord(rg)
			if (!patch || Object.keys(patch).length) changed = true
			if (patch) ranges.push({ ...rg, ...patch } as IdRange)
		}
		if (!ranges.length) return stored // the sweep drops it
		// the anchor stays unless its line goes, or the range that needs it
		const line = isRow ? stored.anchor?.row : stored.anchor?.col
		const lost = line !== undefined && inside(ranks.rankOf(line))
		const [was, now] = [stored.ranges[0], ranges[0]]
		const sameStart =
			(was.r0 === START_ROW) === (now.r0 === START_ROW) &&
			(was.c0 === START_COL) === (now.c0 === START_COL)
		const move = !!stored.anchor && (lost || !sameStart)
		const rule = move ? fromTopLeft(stored, sheet, { rows, cols }) : stored
		const from = idRangeToRank(rule.ranges[0], rows, cols)
		const to = idRangeToRank(ranges[0], rows, cols)
		const rewrite = (f: string, sh: SheetId) => {
			if (!lost) return shrinkFormula(f, sh)
			// fresh: an earlier expression may have appended tail ids
			const now = (isRow ? s.rowOrder : s.colOrder).toArray() as string[]
			return shrinkFormula(keepRanks(yDoc, s, axis, f, now, without(now)), sh)
		}
		const next = rerange(
			yDoc,
			rule,
			sheet,
			changed ? ranges : rule.ranges,
			from,
			to,
			rewrite,
			(expr, d) => (to ? reanchor(expr, sheet, d, isRow ? to.r0 : to.c0) : expr)
		)
		if (!move) return next
		const after = axesOf(s)
		if (isRow) after.rows = new RankMap(without(s.rowOrder.toArray()))
		else after.cols = new RankMap(without(s.colOrder.toArray()))
		return anchorRule(next, after)
	}
	for (const id of readSheetOrder(yDoc)) {
		const sh = getSheet(yDoc, id)
		if (sh) editRules(sh, (rule) => shrinkRule(rule, id))
	}
}

/** Reads ranks on `prev`, gives ids of `post` shifted by `gap` (see `reanchor`) */
class AnchorAxis extends RankMap<string> {
	constructor(
		prev: readonly string[],
		private readonly post: readonly string[],
		private readonly gap: number
	) {
		super(prev)
	}
	override get length(): number {
		return this.post.length + this.gap
	}
	override idAt(rank: number): string | undefined {
		return this.post[rank - this.gap]
	}
}

/**
 * Delete ranks atRank..atRank+count-1 (clipped to the materialized axis), after moving the range
 * ends among them, and repair
 */
function deleteAxis(
	yDoc: Y.Doc,
	sheetId: SheetId,
	axis: Axis,
	atRank: number,
	count: number
): void {
	edit(yDoc, sheetId, (s) => {
		const arr = (axis === 'row' ? s.rowOrder : s.colOrder) as unknown as Y.Array<string>
		const n = Math.min(count, arr.length - atRank)
		if (atRank < 0 || n <= 0) return
		shrinkRanges(yDoc, s, axis, atRank, atRank + n - 1)
		const prev = arr.toArray()
		arr.delete(atRank, n)
		repairAfterDelete(s, axis, prev.slice(atRank, atRank + n), prev)
	})
}

export function deleteRows(yDoc: Y.Doc, sheetId: SheetId, atRank: number, count: number): void {
	deleteAxis(yDoc, sheetId, 'row', atRank, count)
}

export function deleteCols(yDoc: Y.Doc, sheetId: SheetId, atRank: number, count: number): void {
	deleteAxis(yDoc, sheetId, 'col', atRank, count)
}

/** `size: null` resets to the default height */
export function setRowHeight(
	yDoc: Y.Doc,
	sheetId: SheetId,
	rows: readonly RowId[],
	size: number | null
): void {
	edit(yDoc, sheetId, (s) => {
		for (const id of rows) {
			if (size === null) s.rowHeights.delete(id)
			else s.rowHeights.set(id, size)
		}
	})
}

/** `size: null` resets to the default width */
export function setColWidth(
	yDoc: Y.Doc,
	sheetId: SheetId,
	cols: readonly ColId[],
	size: number | null
): void {
	edit(yDoc, sheetId, (s) => {
		for (const id of cols) {
			if (size === null) s.colWidths.delete(id)
			else s.colWidths.set(id, size)
		}
	})
}

export function setHidden(
	yDoc: Y.Doc,
	sheetId: SheetId,
	axis: Axis,
	ids: readonly (RowId | ColId)[],
	hidden: boolean
): void {
	edit(yDoc, sheetId, (s) => {
		const map = axis === 'row' ? s.hiddenRows : s.hiddenCols
		for (const id of ids) {
			if (hidden) map.set(id, true)
			else map.delete(id)
		}
	})
}

/** Delete every merge intersecting `r` */
function removeMerges(s: Sheet, r: RankRange, rows: RankMap<RowId>, cols: RankMap<ColId>) {
	for (const [key, m] of readMerges(s)) {
		const mr = mergeRankRange(m, rows, cols)
		if (mr && intersectRanges(normalizeRange(mr), r)) s.merges.delete(key)
	}
}

/** Write the merge of a materialized, normalized range */
function putMerge(s: Sheet, r: RankRange, rows: RankMap<RowId>, cols: RankMap<ColId>) {
	const ids = rankRangeToId(s.id, r, rows, cols)
	if (!ids) return
	const info: MergeInfo = { startRow: ids.r0, endRow: ids.r1, startCol: ids.c0, endCol: ids.c1 }
	s.merges.set(cellKey(ids.r0, ids.c0), info)
}

/**
 * Merge `range` (replacing merges it intersects). An end past the last real row or column is clamped
 * to it (extend first to merge further). No-op for 1×1. Covered cells keep their content, hidden
 * under the merge.
 */
export function merge(yDoc: Y.Doc, sheetId: SheetId, range: RankRange): void {
	edit(yDoc, sheetId, (s) => {
		const { rows, cols } = axesOf(s)
		const r = normalizeRange(range)
		// an end that has no line means the last one there is: select all, or a drag to the very end
		const r1 = Math.min(r.r1, rows.length - 1)
		const c1 = Math.min(r.c1, cols.length - 1)
		mergeIn(s, { ...r, r1, c1 }, rows, cols)
	})
}

/** `merge` inside an open transaction; `range` must be normalized */
function mergeIn(s: Sheet, range: RankRange, rows: RankMap<RowId>, cols: RankMap<ColId>) {
	// a merge never holds an end id
	const r = {
		...range,
		r1: range.r1 >= MAX_ROWS - 1 ? rows.length - 1 : range.r1,
		c1: range.c1 >= MAX_COLS - 1 ? cols.length - 1 : range.c1
	}
	if (!rankRangeToId(s.id, r, rows, cols) || (r.r0 === r.r1 && r.c0 === r.c1)) return
	removeMerges(s, r, rows, cols)
	putMerge(s, r, rows, cols)
}

/** Remove every merge intersecting `range` */
export function unmerge(yDoc: Y.Doc, sheetId: SheetId, range: RankRange): void {
	edit(yDoc, sheetId, (s) => {
		const { rows, cols } = axesOf(s)
		removeMerges(s, normalizeRange(range), rows, cols)
	})
}

/** Freeze after `rowId`/`colId`; an absent key unfreezes that axis */
export function setFrozen(
	yDoc: Y.Doc,
	sheetId: SheetId,
	frozen: { rowId?: RowId; colId?: ColId }
): void {
	edit(yDoc, sheetId, (s) => {
		for (const k of ['rowId', 'colId'] as const) {
			const id = frozen[k]
			if (id) s.frozen.set(k, id)
			else s.frozen.delete(k)
		}
	})
}

/** Insert `id` before the sheet at visible `index` (end when out of range) */
function placeInOrder(yDoc: Y.Doc, wb: Workbook, id: SheetId, index: number): void {
	const visible = readSheetOrder(yDoc).filter((x) => x !== id)
	const before = visible[index]
	if (before === undefined) wb.sheetOrder.push([id])
	else wb.sheetOrder.insert(wb.sheetOrder.toArray().indexOf(before), [id])
}

function removeFromOrder(wb: Workbook, id: SheetId): void {
	const raw = wb.sheetOrder.toArray()
	for (let i = raw.length - 1; i >= 0; i--) {
		if (raw[i] === id) wb.sheetOrder.delete(i, 1)
	}
}

/** New DEFAULT_ROWS × DEFAULT_COLS sheet, as the last one */
export function addSheet(yDoc: Y.Doc, name: string): SheetId {
	const id = generateSheetId()
	yDoc.transact(() => {
		const wb = getWorkbook(yDoc)
		wb.sheets.set(
			id,
			buildSheetMap(name, generateRowIds(DEFAULT_ROWS), generateColIds(DEFAULT_COLS))
		)
		wb.sheetOrder.push([id])
	}, USER_ORIGIN)
	return id
}

export function renameSheet(yDoc: Y.Doc, sheetId: SheetId, name: string): void {
	edit(yDoc, sheetId, (s) => {
		s.map.set('name', name)
	})
}

/** No-op on the last visible sheet. Names and formulas pointing at it go `#REF!` */
export function deleteSheet(yDoc: Y.Doc, sheetId: SheetId): void {
	yDoc.transact(() => {
		const wb = getWorkbook(yDoc)
		const visible = readSheetOrder(yDoc)
		if (!visible.includes(sheetId) || visible.length <= 1) return
		removeFromOrder(wb, sheetId)
		wb.sheets.delete(sheetId)
	}, USER_ORIGIN)
}

/** Move to visible position `toIndex` */
export function moveSheet(yDoc: Y.Doc, sheetId: SheetId, toIndex: number): void {
	yDoc.transact(() => {
		const wb = getWorkbook(yDoc)
		if (!wb.sheets.has(sheetId)) return
		removeFromOrder(wb, sheetId)
		placeInOrder(yDoc, wb, sheetId, toIndex)
	}, USER_ORIGIN)
}

/** `color: null` clears it */
export function setSheetColor(yDoc: Y.Doc, sheetId: SheetId, color: string | null): void {
	edit(yDoc, sheetId, (s) => {
		if (color === null) s.map.delete('color')
		else s.map.set('color', color)
	})
}

/**
 * Copy a sheet (same row/col ids, so sheet-less formula tokens keep pointing into the copy)
 * right after the source. Rule ranges on the source and references that name it (`Sheet1!A1` on
 * Sheet1) are retargeted to the copy, and CF rules get fresh ids; formulas on other sheets stay.
 * Null when the source is gone.
 */
export function duplicateSheet(yDoc: Y.Doc, sheetId: SheetId, name: string): SheetId | null {
	const id = generateSheetId()
	let done = false
	edit(yDoc, sheetId, (src, wb) => {
		const toCopy = (f: string) =>
			f.replaceAll(`${TOKEN_OPEN}s:${sheetId},`, `${TOKEN_OPEN}s:${id},`)
		const retarget = <T extends { ranges: IdRange[] }>(rule: T): T => {
			const out: T & { [K in (typeof EXPR_KEYS)[number]]?: unknown } = {
				...rule,
				ranges: rule.ranges.map((rg) => (rg.sheet === sheetId ? { ...rg, sheet: id } : rg))
			}
			for (const k of EXPR_KEYS) {
				const f = out[k]
				if (typeof f === 'string') Object.assign(out, { [k]: toCopy(f) })
			}
			return out
		}
		const json = src.map.toJSON() as Record<string, unknown>
		// any peer can write a malformed row or cell: those are copied as they are, malformed rules not
		const mapValues = (o: unknown, fn: (v: unknown) => unknown): unknown =>
			typeof o === 'object' && o !== null
				? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, fn(v)]))
				: o
		json.cells = mapValues(json.cells, (row) =>
			mapValues(row, (input) => {
				const f = (input as { f?: unknown } | null)?.f
				return typeof f === 'string' ? { ...(input as object), f: toCopy(f) } : input
			})
		)
		json.condFormats = src.condFormats
			.toArray()
			.filter(isReadableRule)
			.map((rule) => ({ ...retarget(rule), id: generateRuleId() }))
		json.validations = Object.fromEntries(
			Array.from(src.validations.entries())
				.filter(([, v]) => isReadableRule(v))
				.map(([k, v]) => [k, retarget(v)])
		)
		wb.sheets.set(id, buildSheetMap(name, src.rowOrder.toArray(), src.colOrder.toArray(), json))
		placeInOrder(yDoc, wb, id, readSheetOrder(yDoc).indexOf(sheetId) + 1)
		done = true
	})
	return done ? id : null
}

// --- Named ranges (root `namedRanges`; callers validate the name, see ui/names.ts) ---

const nameAnchor = (r: IdRange) => ({ sheetId: r.sheet, r0: r.r0, c0: r.c0, r1: r.r1, c1: r.c1 })

/** Edit an existing name in one transaction; no-op when the id is gone */
function editName(yDoc: Y.Doc, id: NameId, fn: (cur: NamedRange) => NamedRange): void {
	yDoc.transact(() => {
		const names = getWorkbook(yDoc).names
		const cur = names.get(id)
		if (cur) names.set(id, fn(cur))
	}, USER_ORIGIN)
}

export function addName(yDoc: Y.Doc, name: string, range: IdRange): NameId {
	const id = generateNameId()
	yDoc.transact(() => {
		getWorkbook(yDoc).names.set(id, { ...nameAnchor(range), name })
	}, USER_ORIGIN)
	return id
}

/** Keeps the id, so `⟦n:id⟧` formula tokens print the new name */
export function renameName(yDoc: Y.Doc, id: NameId, name: string): void {
	editName(yDoc, id, (cur) => ({ ...cur, name }))
}

export function updateNameRange(yDoc: Y.Doc, id: NameId, range: IdRange): void {
	editName(yDoc, id, (cur) => ({ ...cur, ...nameAnchor(range) }))
}

/** Formulas using it evaluate to `#REF!` (the engine misses the id) */
export function deleteName(yDoc: Y.Doc, id: NameId): void {
	yDoc.transact(() => {
		getWorkbook(yDoc).names.delete(id)
	}, USER_ORIGIN)
}

// --- Conditional formatting (sheet `condFormats`, array order = priority) ---

/** A CF rule without its id (`addCFRule` generates it, `updateCFRule` keeps it) */
export type NewCFRule = {
	[K in CondFormatRule['kind']]: Omit<Extract<CondFormatRule, { kind: K }>, 'id'>
}[CondFormatRule['kind']]

/**
 * Removes the copies of a rule that readers do not show (`readCondFormats`), before an edit of the
 * one they do. `at` is then the index of that one, -1 on an unknown id, and `lower` turns an index
 * from before into one from after. Rules with an empty id are separate rules, not copies.
 */
function dropCFCopies(sheet: Sheet, id: RuleId): { at: number; lower: (index: number) => number } {
	const rules = sheet.condFormats.toArray()
	const same = rules.flatMap((r, i) => (r?.id === id ? [i] : []))
	const copy = id ? shownCondFormats(sheet).find((s) => s.rule.id === id) : undefined
	const shown = copy?.index ?? same[0] ?? -1
	const gone = id ? same.filter((i) => i !== shown) : []
	deleteItems(sheet.condFormats, (_, i) => gone.includes(i))
	const lower = (index: number) => index - gone.filter((i) => i < index).length
	return { at: lower(shown), lower }
}

/** Appends the rule (lowest priority); returns its id */
export function addCFRule(yDoc: Y.Doc, sheetId: SheetId, rule: NewCFRule): RuleId {
	const id = generateRuleId()
	edit(yDoc, sheetId, (sheet) => {
		const stored = anchorRule({ ...rule, id } as CondFormatRule, axesOf(sheet))
		sheet.condFormats.push([stored])
	})
	return id
}

/** Replaces the rule in place, keeping its id and priority; no-op on an unknown id */
export function updateCFRule(yDoc: Y.Doc, sheetId: SheetId, id: RuleId, rule: NewCFRule): void {
	edit(yDoc, sheetId, (sheet) => {
		const { at } = dropCFCopies(sheet, id)
		if (at < 0) return
		sheet.condFormats.delete(at, 1)
		const stored = anchorRule({ ...rule, id } as CondFormatRule, axesOf(sheet))
		sheet.condFormats.insert(at, [stored])
	})
}

export function deleteCFRule(yDoc: Y.Doc, sheetId: SheetId, id: RuleId): void {
	edit(yDoc, sheetId, (sheet) => {
		const { at } = dropCFCopies(sheet, id)
		if (at >= 0) sheet.condFormats.delete(at, 1)
	})
}

/**
 * Moves the rule to priority `index` (0 = highest) of the resulting array. The index counts every
 * stored rule, also the copies that go
 */
export function moveCFRule(yDoc: Y.Doc, sheetId: SheetId, id: RuleId, index: number): void {
	edit(yDoc, sheetId, (sheet) => {
		const { at, lower } = dropCFCopies(sheet, id)
		if (at < 0) return
		const cur = sheet.condFormats.get(at)
		sheet.condFormats.delete(at, 1)
		const to = Math.min(Math.max(lower(index), 0), sheet.condFormats.length)
		sheet.condFormats.insert(to, [cur])
	})
}

// --- data validation ---

/**
 * Stores the rule under `id`, or as a new one; returns its id. As in Excel it takes over its cells:
 * they leave every other rule of the sheet, since the first rule that covers a cell decides
 */
export function setValidation(
	yDoc: Y.Doc,
	sheetId: SheetId,
	id: RuleId | undefined,
	rule: ValidationRule
): RuleId {
	const key = id ?? generateRuleId()
	edit(yDoc, sheetId, (sheet) => {
		const { rows, cols } = axesOf(sheet)
		const rankOf = (r: IdRange) => (r.sheet === sheetId ? idRangeToRank(r, rows, cols) : null)
		const taken = rule.ranges.map(rankOf).filter((r) => r !== null)
		for (const [other, old] of Array.from(sheet.validations.entries())) {
			if (other === key || !isReadableRule(old)) continue
			let changed = false
			const left = old.ranges.flatMap((range) => {
				const r = rankOf(range)
				if (!r || !taken.some((t) => intersectRanges(r, t))) return [range]
				changed = true
				return (
					taken
						.reduce((parts, t) => parts.flatMap((p) => subtractRange(p, t)), [r])
						// what is left past the last line has no id to start at and goes; starting it on the
						// last line would contest a cell the new rule takes
						.map((p) => rankRangeToId(sheetId, p, rows, cols))
						.filter((p) => p !== null)
				)
			})
			if (!changed) continue
			if (!left.length) sheet.validations.delete(other)
			else {
				const own = fromTopLeft(old, sheetId, { rows, cols })
				const from = rankOf(old.ranges[0])
				const next = rerange(yDoc, own, sheetId, left, from, rankOf(left[0]))
				sheet.validations.set(other, anchorRule(next, axesOf(sheet)))
			}
		}
		sheet.validations.set(key, anchorRule(rule, axesOf(sheet)))
	})
	return key
}

export function deleteValidation(yDoc: Y.Doc, sheetId: SheetId, id: RuleId): void {
	edit(yDoc, sheetId, (sheet) => sheet.validations.delete(id))
}

// --- hyperlinks ---

/** Set the hyperlink of one cell (replacing any previous one); the URL is stored unchecked */
export function setHyperlink(
	yDoc: Y.Doc,
	sheetId: SheetId,
	row: RowId,
	col: ColId,
	link: Hyperlink
): void {
	const value: Hyperlink = link.tooltip
		? { url: link.url, tooltip: link.tooltip }
		: { url: link.url }
	edit(yDoc, sheetId, (s) => s.hyperlinks.set(cellKey(row, col), value))
}

export function removeHyperlink(yDoc: Y.Doc, sheetId: SheetId, row: RowId, col: ColId): void {
	edit(yDoc, sheetId, (s) => s.hyperlinks.delete(cellKey(row, col)))
}

// vim: ts=4
