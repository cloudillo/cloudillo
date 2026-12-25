// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Copy / cut / paste. Copy writes TSV of display text plus an HTML
// table whose `data-calcillo` attribute carries the full-fidelity payload; paste prefers that
// payload (validated with runtype), then a foreign HTML table when nothing else was copied with
// it, then TSV. Cut + paste of the same clip on the same sheet is a move (`moveRange`). The last
// copy/cut is kept here as the marching-ants state the grid overlay paints.

import * as T from '@symbion/runtype'
import type * as Y from 'yjs'

import {
	getSheet,
	getWorkbook,
	numFmtAt,
	readLink,
	readMerges,
	readNames,
	readSheetOrder,
	resolveStyle
} from '../crdt/doc'
import {
	type AxisIds,
	type BlockCell,
	extendAxis,
	moveEnds,
	moveRange,
	pasteBlock
} from '../crdt/mutations'
import { mergeRankRange } from '../crdt/repair'
import type { AxisRef, CellRef } from '../engine/ast'
import {
	type CodecCtx,
	type Extend,
	formulaFromInput,
	growthLimits,
	idAtRank,
	serialize
} from '../engine/codec'
import { parse } from '../engine/parser'
import { mapRefs, offsetRefs } from '../engine/refs'
import { parseInput } from '../format/input'
import { currentRange, type Selection } from '../grid/selection'
import { COL_TAIL, ROW_TAIL } from '../grid/viewport'
import { sheetMerges } from '../layout/sheet-geometry'
import { RankMap } from '../model/axis'
import type { CellInput, CellType, DeltaOp } from '../model/cell'
import { decodeRunStyle, plainText } from '../model/cell'
import { type ColId, cellKey, END_COL, END_ROW, type RowId, type SheetId } from '../model/ids'
import { normalizeRange, type RankRange } from '../model/range'
import type { Hyperlink } from '../model/records'
import { decodeStyle, type Style } from '../model/style'
import type { SheetSession } from '../session/session'
import { userStep } from '../session/user-step'

const tClipCell = T.struct({
	a1Formula: T.optional(T.string),
	value: T.optional(T.union(T.string, T.number, T.boolean)),
	t: T.optional(T.literal('n', 's', 'b', 'd', 'e')),
	rt: T.optional(
		T.array(T.struct({ insert: T.string, attributes: T.optional(T.record(T.unknown)) }))
	),
	link: T.optional(T.struct({ url: T.string, tooltip: T.optional(T.string) })),
	style: T.optional(T.unknown) // read by `decodeStyle`
})

/** `src` = the source top-left rank; formulas are A1 at their source cell, re-anchored by
 * (target − source) on paste (unshifted when `src` is absent) */
const tPayload = T.struct({
	v: T.literal(1),
	src: T.optional(T.struct({ r: T.number, c: T.number })),
	cells: T.array(T.array(tClipCell)),
	merges: T.optional(T.array(T.struct({ r: T.number, c: T.number, h: T.number, w: T.number })))
})

export interface ClipCell {
	a1Formula?: string
	value?: string | number | boolean
	t?: CellType
	/** Rich text; `value` is then its plain text */
	rt?: DeltaOp[]
	link?: Hyperlink
	style?: Style
}

/** A merge, offset from the block's top-left */
export interface ClipMerge {
	r: number
	c: number
	h: number
	w: number
}

export interface ClipPayload {
	v: 1
	src?: { r: number; c: number }
	cells: ClipCell[][]
	merges?: ClipMerge[]
}

/**
 * Validated payload, or null: unknown fields and the bad parts of a style are dropped, anything else
 * malformed rejects
 */
export function decodePayload(json: string): ClipPayload | null {
	let raw: unknown
	try {
		raw = JSON.parse(json)
	} catch {
		return null
	}
	const r = T.decode(tPayload, raw, { unknownFields: 'drop' })
	if (!T.isOk(r)) return null
	const payload = r.ok as ClipPayload
	for (const line of payload.cells) {
		for (const cell of line) {
			if (cell.style !== undefined) cell.style = decodeStyle(cell.style)
		}
	}
	return payload
}

const needsQuote = /[\t\n\r"]/

export function toTsv(rows: readonly (readonly string[])[]): string {
	return rows
		.map((r) =>
			r.map((s) => (needsQuote.test(s) ? `"${s.replace(/"/g, '""')}"` : s)).join('\t')
		)
		.join('\n')
}

/** TSV with Excel quoting (quoted fields may hold tabs, newlines and `""`) */
export function parseTsv(text: string): string[][] {
	const rows: string[][] = []
	let row: string[] = []
	let field = ''
	let i = 0
	const src = text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
	while (i <= src.length) {
		if (src[i] === '"' && field === '') {
			// quoted field
			i++
			while (i < src.length) {
				if (src[i] === '"') {
					if (src[i + 1] === '"') {
						field += '"'
						i += 2
						continue
					}
					i++
					break
				}
				field += src[i++]
			}
			continue
		}
		const ch = src[i]
		if (ch === '\t') {
			row.push(field)
			field = ''
		} else if (ch === '\n' || ch === undefined) {
			row.push(field)
			rows.push(row)
			row = []
			field = ''
		} else field += ch
		i++
	}
	return rows
}

/**
 * Codec context over the live document that accumulates tail ids across many formulas, so
 * every formula and the target block agree on the ids of the same tail rank. `commit()` must
 * run inside the write's transact: it appends other sheets' tails and returns this sheet's.
 */
export function tailCtx(yDoc: Y.Doc, sheetId: SheetId) {
	const ids = new Map<SheetId, { rows: RowId[]; cols: ColId[] }>()
	const sheets = new Map<SheetId, string>()
	const axes = new Map<SheetId, { rows: RankMap<RowId>; cols: RankMap<ColId> }>()
	for (const id of readSheetOrder(yDoc)) {
		const sh = getSheet(yDoc, id)
		if (!sh) continue
		const a = { rows: sh.rowOrder.toArray(), cols: sh.colOrder.toArray() }
		ids.set(id, a)
		sheets.set(id, sh.name)
		axes.set(id, { rows: new RankMap(a.rows), cols: new RankMap(a.cols) })
	}
	const names = readNames(yDoc)
	const ctx: CodecCtx = { sheetId, sheets, axes, names }
	/** For typed-out formulas only: the block itself may grow the sheet further */
	const limits = growthLimits(axes)
	const tail: Extend = new Map()
	const grow = (ext: Extend) => {
		for (const [s, e] of ext) {
			const a = ids.get(s)
			if (!a || (!e.rows.length && !e.cols.length)) continue
			a.rows.push(...e.rows)
			a.cols.push(...e.cols)
			axes.set(s, { rows: new RankMap([...a.rows]), cols: new RankMap([...a.cols]) })
			const t = tail.get(s) ?? { rows: [], cols: [] }
			t.rows.push(...e.rows)
			t.cols.push(...e.cols)
			tail.set(s, t)
		}
	}
	const prefix = (f: string) => (f.startsWith('=') ? '=' : '')
	return {
		ctx,
		/** Id at `rank` on this sheet, tail ids generated as needed */
		idAt(axis: 'rows' | 'cols', rank: number): string | null {
			const e: Extend = new Map()
			const id = idAtRank(ctx, e, sheetId, axis, rank)
			grow(e)
			return id
		},
		/** Stored formula with its relative refs shifted (`offsetRefs`) */
		shift(f: string, dRow: number, dCol: number): string {
			if (!dRow && !dCol) return f
			const p = parse(f)
			if ('error' in p) return f
			const r = offsetRefs(p.ast, dRow, dCol, ctx)
			grow(r.extend)
			return prefix(f) + serialize(r.ast)
		},
		/** A1 text → stored formula with its relative refs shifted, or null when it does not parse */
		fromA1(text: string, shift?: { r: number; c: number }): string | null {
			const r = formulaFromInput(text, { ...ctx, limits }, shift)
			if ('error' in r) return null
			grow(r.extend)
			return r.f
		},
		commit(): AxisIds {
			for (const [s, t] of tail) if (s !== sheetId) extendAxis(yDoc, s, t)
			return tail.get(sheetId) ?? {}
		}
	}
}

export interface ClipData {
	text: string
	html: string
}

/** Last copy/cut (marching ants); a cut is pasted as a move once */
export interface Clip {
	sheetId: SheetId
	range: RankRange
	cut: boolean
	text: string
	/** A cut's corner ids, so peer inserts/deletes before the paste can't shift the move */
	ids?: { r0: RowId; r1: RowId; c0: ColId; c1: ColId }
	/** How far the range reaches past the `ids` ends, into the virtual tail */
	over?: { r: number; c: number }
}

let clip: Clip | null = null
export const currentClip = (): Clip | null => clip
export function clearClip(): void {
	clip = null
}

/** Payload + display texts of `range`, clipped to the materialized axis */
export function makePayload(
	session: SheetSession,
	sheetId: SheetId,
	range: RankRange
): { payload: ClipPayload; texts: string[][] } {
	const axis = session.axis(sheetId)
	const sheet = getSheet(session.yDoc, sheetId)
	const reg = getWorkbook(session.yDoc).styleReg
	const g = normalizeRange(range)
	const cells: ClipCell[][] = []
	const texts: string[][] = []
	const merges: ClipMerge[] = []
	if (axis && sheet) {
		const r1 = Math.min(g.r1, axis.rows.length - 1)
		const c1 = Math.min(g.c1, axis.cols.length - 1)
		for (let r = g.r0; r <= r1; r++) {
			const line: ClipCell[] = []
			const tline: string[] = []
			const row = axis.rows.idAt(r) as RowId
			for (let c = g.c0; c <= c1; c++) {
				const col = axis.cols.idAt(c) as ColId
				const cell: ClipCell = {}
				const input = session.input(sheetId, row, col)
				if (input && 'f' in input) cell.a1Formula = session.formulaText(sheetId, row, col)
				else if (input && 'v' in input) {
					cell.value = input.v
					if (input.t) cell.t = input.t
				} else if (input && 'rt' in input) {
					cell.value = plainText(input)
					// an embed (never written by this app) would make the payload undecodable
					cell.rt = input.rt
						.filter((op) => typeof op.insert === 'string')
						.map(({ insert, attributes }) => {
							const style = decodeRunStyle(attributes)
							return Object.keys(style).length
								? { insert, attributes: style }
								: { insert }
						})
				}
				const link = readLink(sheet, cellKey(row, col))
				if (link) cell.link = link
				const style = resolveStyle(reg, sheet, row, col)
				if (Object.keys(style).length) cell.style = style
				line.push(cell)
				tline.push(session.display(sheetId, row, col).text)
			}
			cells.push(line)
			texts.push(tline)
		}
		for (const [, info] of readMerges(sheet)) {
			const found = mergeRankRange(info, axis.rows, axis.cols)
			const m = found && normalizeRange(found)
			if (!m || m.r0 < g.r0 || m.c0 < g.c0 || m.r1 > r1 || m.c1 > c1) continue
			merges.push({
				r: m.r0 - g.r0,
				c: m.c0 - g.c0,
				h: m.r1 - m.r0 + 1,
				w: m.c1 - m.c0 + 1
			})
		}
	}
	const payload: ClipPayload = { v: 1, src: { r: g.r0, c: g.c0 }, cells }
	if (merges.length) payload.merges = merges
	return { payload, texts }
}

/** Inline CSS of the basic style properties a foreign spreadsheet understands */
function applyCss(el: HTMLElement, s: Style): void {
	if (s.bold) el.style.fontWeight = 'bold'
	if (s.italic) el.style.fontStyle = 'italic'
	const deco = [s.underline && 'underline', s.strike && 'line-through'].filter(Boolean)
	if (deco.length) el.style.textDecoration = deco.join(' ')
	if (s.color) el.style.color = s.color
	if (s.fill) el.style.backgroundColor = s.fill
	if (s.hAlign) el.style.textAlign = s.hAlign
	if (s.vAlign) el.style.verticalAlign = s.vAlign
	if (s.fontFamily) el.style.fontFamily = s.fontFamily
	if (s.fontSize) el.style.fontSize = `${s.fontSize}pt`
	if (s.wrap) el.style.whiteSpace = 'normal'
}

/** HTML table built with DOM APIs (no innerHTML); the payload rides in `data-calcillo` */
function buildHtml(payload: ClipPayload, texts: string[][]): string {
	const table = document.createElement('table')
	table.dataset.calcillo = JSON.stringify(payload)
	const body = document.createElement('tbody')
	texts.forEach((line, i) => {
		const tr = document.createElement('tr')
		line.forEach((text, j) => {
			const td = document.createElement('td')
			td.textContent = text
			const style = payload.cells[i]?.[j]?.style
			if (style) applyCss(td, style)
			tr.appendChild(td)
		})
		body.appendChild(tr)
	})
	table.appendChild(body)
	return `<meta charset="utf-8">${table.outerHTML}`
}

export function copySelection(
	session: SheetSession,
	sheetId: SheetId,
	range: RankRange,
	cut = false
): ClipData {
	const { payload, texts } = makePayload(session, sheetId, range)
	const text = toTsv(texts)
	const n = normalizeRange(range)
	clip = { sheetId, range: n, cut, text }
	const axis = cut ? session.axis(sheetId) : undefined
	const r1 = Math.min(n.r1, (axis?.rows.length ?? 0) - 1)
	const c1 = Math.min(n.c1, (axis?.cols.length ?? 0) - 1)
	const [top, bottom] = [axis?.rows.idAt(n.r0), axis?.rows.idAt(r1)]
	const [left, right] = [axis?.cols.idAt(n.c0), axis?.cols.idAt(c1)]
	// wholly in the virtual tail: the ranks stay
	if (top && bottom && left && right) {
		clip.ids = { r0: top, r1: bottom, c0: left, c1: right }
		clip.over = { r: n.r1 - r1, c: n.c1 - c1 }
	}
	return { text, html: buildHtml(payload, texts) }
}

/** Copy now, move on the next paste of this clip (nothing is written until then) */
export function cutSelection(session: SheetSession, sheetId: SheetId, range: RankRange): ClipData {
	return copySelection(session, sheetId, range, true)
}

/** One source cell: an A1 formula, a literal, or text to parse; `style` undefined keeps */
export interface SrcCell {
	a1Formula?: string
	value?: string | number | boolean
	t?: CellType
	rt?: DeltaOp[]
	text?: string
	style?: Style | null
	/** Absent: the pasted cell has no hyperlink */
	link?: Hyperlink
}

/** What a write filled; 'past-end' = nothing, the sheet cannot grow that far; null = nothing to write */
export type Written = RankRange | 'past-end' | null

/** Past this many cells a paste is not tiled but written once (select all + paste on a
 *  huge sheet would write millions); chunked writes would lift it */
const MAX_TILE_CELLS = 200_000

/** Protects memory: one long line makes a small text a huge rectangle, as every line is as wide */
const MAX_PASTE_CELLS = 1_000_000

/** Rows × cols the source fills at the current range: tiled when the range is a multiple */
function pasteSize(sel: Selection, h: number, w: number, axis: { rows: number; cols: number }) {
	const g = { ...currentRange(sel) }
	// whole lines run to the very end of the virtual tail and mean the real ranks only (`dropTail`)
	if (g.r0 < axis.rows && g.r1 >= axis.rows + ROW_TAIL - 1) g.r1 = axis.rows - 1
	if (g.c0 < axis.cols && g.c1 >= axis.cols + COL_TAIL - 1) g.c1 = axis.cols - 1
	const gh = g.r1 - g.r0 + 1
	const gw = g.c1 - g.c0 + 1
	const fits = g.r1 < axis.rows && g.c1 < axis.cols // no tiling into the virtual tail
	return fits && gh * gw <= MAX_TILE_CELLS && gh % h === 0 && gw % w === 0
		? { r: g.r0, c: g.c0, h: gh, w: gw }
		: { r: g.r0, c: g.c0, h, w }
}

/**
 * Write `cells` at the current range (tiled), formulas re-anchored from `src` and `merges` applied
 * to each tile; one undo step. Merges that do not fit the block are ignored (the clipboard is
 * untrusted). The target's own merges go, except under a single text: as if typed, it fills only
 * the cells that show
 */
export function pasteCells(
	session: SheetSession,
	sheetId: SheetId,
	sel: Selection,
	cells: SrcCell[][],
	src?: { r: number; c: number },
	merges: readonly ClipMerge[] = []
): Written {
	const axis = session.axis(sheetId)
	const h = cells.length
	const w = cells.reduce((m, l) => Math.max(m, l.length), 0)
	if (!axis || !h || !w) return null
	const t = pasteSize(sel, h, w, { rows: axis.rows.length, cols: axis.cols.length })
	if (t.h * t.w > MAX_PASTE_CELLS) return 'past-end'
	// spare rows would leave the end of the columns unfilled
	const wholeCols = t.r === 0 && t.h >= axis.rows.length
	const tc = tailCtx(session.yDoc, sheetId)
	if (!tc.idAt('rows', t.r + t.h - 1) || !tc.idAt('cols', t.c + t.w - 1)) return 'past-end'
	const locale = session.locale()
	const toInput = (s: SrcCell, i: number, j: number, r: number, c: number): CellInput | null => {
		if (s.a1Formula !== undefined) {
			// shifted before it is resolved: its source position may be far past this sheet's end
			const shift = src && { r: r - (src.r + i), c: c - (src.c + j) }
			const f = tc.fromA1(s.a1Formula, shift)
			return f ? { f } : { v: s.a1Formula }
		}
		if (s.rt?.length) return { rt: s.rt }
		if (s.value !== undefined) {
			if (s.value === '') return null
			return s.t ? { v: s.value, t: s.t } : { v: s.value }
		}
		if (!s.text) return null
		// the number format a typed literal implies (`12%`) is dropped on paste
		const numFmt =
			s.style === undefined // the target keeps its style
				? numFmtAt(session.yDoc, sheetId, axis.rows.idAt(r), axis.cols.idAt(c))
				: undefined
		const p = parseInput(s.text, locale, numFmt)
		if ('formula' in p) {
			const f = tc.fromA1(p.formula)
			return f ? { f } : { v: s.text }
		}
		return p.t ? { v: p.v, t: p.t } : { v: p.v }
	}
	const typed = h === 1 && w === 1 && cells[0]?.[0]?.style === undefined
	const kept = typed ? sheetMerges(session, sheetId) : null
	const block: (BlockCell | null)[][] = []
	for (let r = 0; r < t.h; r++) {
		const line: (BlockCell | null)[] = []
		for (let c = 0; c < t.w; c++) {
			if (kept?.isCovered(t.r + r, t.c + c)) {
				line.push(null)
				continue
			}
			const i = r % h
			const j = c % w
			const s = cells[i]?.[j] ?? { value: '' }
			line.push({
				input: toInput(s, i, j, t.r + r, t.c + c),
				style: s.style,
				link: s.link ?? null
			})
		}
		block.push(line)
	}
	const fits = merges.filter(
		(m) =>
			[m.r, m.c, m.h, m.w].every(Number.isInteger) &&
			Math.min(m.r, m.c) >= 0 &&
			Math.min(m.h, m.w) >= 1 &&
			m.r + m.h <= h &&
			m.c + m.w <= w
	)
	const merged: RankRange[] = []
	for (let r = t.r; r < t.r + t.h; r += h) {
		for (let c = t.c; c < t.c + t.w; c += w) {
			for (const m of fits) {
				const at = { r0: r + m.r, c0: c + m.c }
				merged.push({ ...at, r1: at.r0 + m.h - 1, c1: at.c0 + m.w - 1 })
			}
		}
	}
	userStep(session, sheetId, sel, () => {
		pasteBlock(session.yDoc, sheetId, t, block, {
			extend: tc.commit(),
			merges: merged,
			replaceMerges: !typed,
			noSpares: wholeCols
		})
	})
	return { r0: t.r, c0: t.c, r1: t.r + t.h - 1, c1: t.c + t.w - 1 }
}

/** Payload → paste (full fidelity: a missing style is the default one, not the target's) */
export function pastePayload(
	session: SheetSession,
	sheetId: SheetId,
	sel: Selection,
	p: ClipPayload
): Written {
	const cells = p.cells.map((l) =>
		l.map(
			(c): SrcCell => ({
				a1Formula: c.a1Formula,
				value: c.value ?? '',
				t: c.t,
				rt: c.rt,
				link: c.link,
				style: c.style ?? {}
			})
		)
	)
	return pasteCells(session, sheetId, sel, cells, p.src, p.merges)
}

/**
 * Move `from` so its top-left lands on `to`: entries move, and formulas pointing at moved
 * cells (inside the block too) follow them, a range as `moveEnds` says — one undo step.
 */
export function moveCells(
	session: SheetSession,
	sheetId: SheetId,
	sel: Selection,
	from: RankRange,
	to: { r: number; c: number }
): Written {
	const g = normalizeRange(from)
	const dr = to.r - g.r0
	const dc = to.c - g.c0
	const target = { r0: to.r, c0: to.c, r1: g.r1 + dr, c1: g.c1 + dc }
	if (!dr && !dc) return target
	const tc = tailCtx(session.yDoc, sheetId)
	const old = tc.ctx.axes.get(sheetId)
	if (!old) return target
	// the ranks before the tail grows; `old` shares its arrays with `tc`
	const r1 = Math.min(g.r1, old.rows.length - 1)
	const c1 = Math.min(g.c1, old.cols.length - 1)
	const toLastRow = g.r1 >= old.rows.length - 1
	const toLastCol = g.c1 >= old.cols.length - 1
	// every existing row (column) moves: whole-column (whole-row) references follow
	const allRows = dr === 0 && g.r0 === 0 && toLastRow
	const allCols = dc === 0 && g.c0 === 0 && toLastCol
	// ids only where content lands: a whole line must not drag the virtual tail along
	if (r1 >= g.r0 && c1 >= g.c0 && !(tc.idAt('rows', r1 + dr) && tc.idAt('cols', c1 + dc))) {
		return 'past-end'
	}
	const rowTo = new Map<RowId, RowId>()
	const colTo = new Map<ColId, ColId>()
	for (let r = g.r0; r <= r1; r++) {
		const id = old.rows.idAt(r)
		const dst = tc.idAt('rows', r + dr)
		if (id && dst) rowTo.set(id, dst as RowId)
	}
	for (let c = g.c0; c <= c1; c++) {
		const id = old.cols.idAt(c)
		const dst = tc.idAt('cols', c + dc)
		if (id && dst) colTo.set(id, dst as ColId)
	}
	// the end of the sheet goes along with the last existing line, and stays the end
	if (rowTo.size && toLastRow) rowTo.set(END_ROW, END_ROW)
	if (colTo.size && toLastCol) colTo.set(END_COL, END_COL)
	// not `old`: it does not know the ranks of the new tail ids
	const now = tc.ctx.axes.get(sheetId) ?? old
	const rowOf = ({ row, absRow }: CellRef) => ({ row, absRow })
	const colOf = ({ col, absCol }: CellRef) => ({ col, absCol })
	const rewrite = (f: string, sheet: SheetId): string => {
		const p = parse(f)
		if ('error' in p) return f
		let changed = false
		const cell = <C extends { row: RowId; col: ColId }>(ref: C): C => {
			const row = rowTo.get(ref.row)
			const col = colTo.get(ref.col)
			if (!row || !col) return ref
			changed = true
			return { ...ref, row, col }
		}
		const line = <Id extends string>(ref: AxisRef<Id>, to: Map<Id, Id>): AxisRef<Id> => {
			const id = to.get(ref.id)
			if (!id) return ref
			changed = true
			return { ...ref, id }
		}
		const ast = mapRefs(p.ast, (n) => {
			if ((n.sheet ?? sheet) !== sheetId) return n
			if (n.kind === 'ref') return cell(n)
			if (n.kind === 'range') {
				const ends = moveEnds(
					{ r0: n.from.row, c0: n.from.col, r1: n.to.row, c1: n.to.col },
					(id) => rowTo.get(id),
					(id) => colTo.get(id),
					{ dr, dc }
				)
				if (!ends) return n
				changed = true
				const from = { ...n.from, row: ends.r0, col: ends.c0 }
				const to = { ...n.to, row: ends.r1, col: ends.c1 }
				// an edge may have passed the opposite one: the lines swap, each with its `$`
				const [top, bottom] =
					now.rows.rankOf(from.row) > now.rows.rankOf(to.row) ? [to, from] : [from, to]
				const [left, right] =
					now.cols.rankOf(from.col) > now.cols.rankOf(to.col) ? [to, from] : [from, to]
				return {
					...n,
					from: { ...from, ...rowOf(top), ...colOf(left) },
					to: { ...to, ...rowOf(bottom), ...colOf(right) }
				}
			}
			if (n.kind === 'colrange' && allRows) {
				return { ...n, from: line(n.from, colTo), to: line(n.to, colTo) }
			}
			if (n.kind === 'rowrange' && allCols) {
				return { ...n, from: line(n.from, rowTo), to: line(n.to, rowTo) }
			}
			return n
		})
		return changed ? (f.startsWith('=') ? '=' : '') + serialize(ast) : f
	}
	userStep(session, sheetId, sel, () => {
		moveRange(session.yDoc, sheetId, g, to, rewrite, {
			extend: tc.commit(),
			noSpares: allRows
		})
	})
	return target
}

/** A table cell's text as shown: source white space collapsed, `<br>` a line break */
function htmlText(td: HTMLTableCellElement): string {
	// NUL marks the breaks: the HTML parser lets none through
	for (const br of Array.from(td.querySelectorAll('br'))) br.replaceWith('\0')
	return (td.textContent ?? '')
		.replace(/[ \t\r\n]+/g, ' ')
		.replace(/ ?\0 ?/g, '\n')
		.trim()
}

/** A table cell's text and basic inline styles; <style>-sheet classes (Excel's HTML) are ignored */
function htmlCell(td: HTMLTableCellElement): SrcCell {
	const css = td.style
	const style: Style = {}
	const weight = css.fontWeight
	if (weight === 'bold' || Number(weight) >= 600) style.bold = true
	if (css.fontStyle === 'italic') style.italic = true
	if (css.textDecoration.includes('underline')) style.underline = true
	if (css.textDecoration.includes('line-through')) style.strike = true
	if (css.color) style.color = css.color
	if (css.backgroundColor) style.fill = css.backgroundColor
	const align = css.textAlign
	if (align === 'left' || align === 'center' || align === 'right') style.hAlign = align
	return { text: htmlText(td), style }
}

/** Foreign HTML table → cells on a grid, blank where a span covers them, and its spans as merges */
function htmlCells(table: HTMLTableElement): { cells: SrcCell[][]; merges: ClipMerge[] } {
	const rows = Array.from(table.rows, (tr) => Array.from(tr.cells))
	/** Null when the grid gets too large */
	const place = (spans: boolean) => {
		const cells: SrcCell[][] = rows.map(() => [])
		const merges: ClipMerge[] = []
		let width = 0
		for (const [r, tds] of rows.entries()) {
			let c = 0
			for (const td of tds) {
				while (cells[r][c]) c++
				// 0 = to the last row
				const h = spans ? Math.min(td.rowSpan || rows.length, rows.length - r) : 1
				const w = spans ? td.colSpan : 1
				width = Math.max(width, c + w)
				if (spans && width * rows.length > MAX_TILE_CELLS) return null
				let free = true
				for (let i = r; i < r + h; i++) {
					for (let j = c; j < c + w; j++) {
						if (cells[i][j]) free = false
						else cells[i][j] = { text: '' }
					}
				}
				cells[r][c] = htmlCell(td)
				if (free && h * w > 1) merges.push({ r, c, h, w })
				c += w
			}
		}
		return { cells, merges }
	}
	return place(true) ?? place(false) ?? { cells: [], merges: [] }
}

/** The system clipboard may change the line ends */
const eol = (s: string) => s.replace(/\r\n?/g, '\n')

/**
 * Paste clipboard data at the selection. Returns the written range (to select).
 * A pending cut of the same text on the same sheet moves instead, and stays pending when the
 * target cannot take it.
 */
export function pasteData(
	session: SheetSession,
	sheetId: SheetId,
	sel: Selection,
	data: { text?: string; html?: string }
): Written {
	const text = data.text ?? ''
	// Blank cells have no text to compare, and neither has an image, say, that was copied since
	const ours = text !== '' || !!data.html?.includes('data-calcillo')
	if (clip?.cut && ours && eol(clip.text) === eol(text)) {
		const c = clip
		clip = null
		// a cut pasted onto another sheet is a plain copy (the source stays)
		const axis = session.axis(sheetId)
		const from =
			c.ids && axis
				? {
						r0: axis.rows.rankOf(c.ids.r0),
						r1: axis.rows.rankOf(c.ids.r1),
						c0: axis.cols.rankOf(c.ids.c0),
						c1: axis.cols.rankOf(c.ids.c1)
					}
				: { ...c.range }
		// a corner deleted by a peer: a plain paste, no move
		if (c.sheetId === sheetId && Math.min(from.r0, from.r1, from.c0, from.c1) >= 0) {
			from.r1 += c.over?.r ?? 0
			from.c1 += c.over?.c ?? 0
			const g = currentRange(sel)
			const moved = moveCells(session, sheetId, sel, from, { r: g.r0, c: g.c0 })
			if (moved === 'past-end') clip = c
			return moved
		}
	}
	if (data.html && typeof DOMParser !== 'undefined') {
		// DOMParser documents are inert: no scripts run, nothing is attached to the page
		const doc = new DOMParser().parseFromString(data.html, 'text/html')
		const table = doc.querySelector('table')
		if (table) {
			const json = table.getAttribute('data-calcillo')
			const p = json ? decodePayload(json) : null
			if (p) return pastePayload(session, sheetId, sel, p)
			const { cells, merges } = htmlCells(table)
			// more than the table was copied: the plain text has it all, with tabs between the cells
			for (const el of [table, ...doc.querySelectorAll('style, script, title')]) el.remove()
			const more = text && doc.body.textContent?.trim()
			if (cells.length && !more)
				return pasteCells(session, sheetId, sel, cells, undefined, merges)
		}
	}
	if (!text) return null
	return pasteCells(
		session,
		sheetId,
		sel,
		parseTsv(text).map((l) => l.map((t): SrcCell => ({ text: t })))
	)
}

export function writeEvent(e: ClipboardEvent, data: ClipData): void {
	if (!e.clipboardData) return
	e.preventDefault()
	e.clipboardData.setData('text/plain', data.text)
	e.clipboardData.setData('text/html', data.html)
}

export function pasteFromEvent(
	session: SheetSession,
	sheetId: SheetId,
	sel: Selection,
	e: ClipboardEvent
): Written {
	const dt = e.clipboardData
	if (!dt) return null
	e.preventDefault()
	return pasteData(session, sheetId, sel, {
		text: dt.getData('text/plain'),
		html: dt.getData('text/html')
	})
}

/** Async Clipboard API (menu items); rejects without permission */
export async function writeClipboard(data: ClipData): Promise<void> {
	await navigator.clipboard.write([
		new ClipboardItem({
			'text/plain': new Blob([data.text], { type: 'text/plain' }),
			'text/html': new Blob([data.html], { type: 'text/html' })
		})
	])
}

export async function readClipboard(): Promise<{ text?: string; html?: string }> {
	const out: { text?: string; html?: string } = {}
	for (const item of await navigator.clipboard.read()) {
		if (item.types.includes('text/html'))
			out.html = await (await item.getType('text/html')).text()
		if (item.types.includes('text/plain'))
			out.text = await (await item.getType('text/plain')).text()
	}
	return out
}

// vim: ts=4
