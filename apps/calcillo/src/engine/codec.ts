// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// A1 ⇄ id-token formula codec. Stored formulas are token text; display
// and edit text is A1 rendered from the current rank maps. Tail references (rank ≥ axis
// length) get pre-generated ids, returned in `extend` for the caller's `setCells` write.

import { colToLetters, formatCellA1, quoteSheetName } from '../model/a1'
import { ExtendedRankMap, materializeCount, RankMap } from '../model/axis'
import {
	type ColId,
	generateColIds,
	generateRowIds,
	type NameId,
	type RowId,
	type SheetId
} from '../model/ids'
import type { NamedRange } from '../model/records'
import { formatRefToken } from '../model/token'
import {
	type AstNode,
	type CellRef,
	type ExtNode,
	type NameNode,
	PREC_NEG,
	PREC_PERCENT,
	precOf,
	type RefLikeNode
} from './ast'
import { type AxesOf, findNameId } from './deps'
import type { A1Resolver } from './lexer'
import { parse } from './parser'

export interface SheetAxes {
	rows: RankMap<RowId>
	cols: RankMap<ColId>
}

export interface CodecCtx {
	/** The sheet the formula lives on (unqualified refs resolve here) */
	sheetId: SheetId
	/** SheetId → sheet name; name lookups are case-insensitive */
	sheets: ReadonlyMap<SheetId, string>
	axes: ReadonlyMap<SheetId, SheetAxes>
	/** Name lookups are case-insensitive on `.name` */
	names: ReadonlyMap<NameId, NamedRange>
	/** Highest axis length a reference may grow a sheet to; default: length + MAX_TAIL_IDS */
	limits?: AxisLimits
}

export type AxisLimits = ReadonlyMap<SheetId, { rows: number; cols: number }>

/** Tail ids to append per sheet, in rank order; pass to `setCells` `extend` / `extendAxis` */
export type Extend = Map<SheetId, { rows: RowId[]; cols: ColId[] }>

/** `ax` that also knows the tail ids of its sheet's `Extend` entry */
const extendAxes = (ax: SheetAxes, ids: { rows: RowId[]; cols: ColId[] }): SheetAxes => ({
	rows: new ExtendedRankMap(ax.rows, ids.rows),
	cols: new ExtendedRankMap(ax.cols, ids.cols)
})

/** The extended axes of each sheet in `extend` that `axesOf` knows */
export function tailAxes(extend: Extend, axesOf: AxesOf): Map<SheetId, SheetAxes> {
	const out = new Map<SheetId, SheetAxes>()
	for (const [sheet, ids] of extend) {
		const ax = axesOf(sheet)
		if (ax) out.set(sheet, extendAxes(ax, ids))
	}
	return out
}

// A hard cap so a deep reference (`A900000`) cannot materialize a million ids into the document. A
// range to the last possible row or column needs none: its second end is `END_ROW` / `END_COL`
export const MAX_TAIL_IDS = 10_000

/** `CodecCtx.limits` for a run over many formulas: MAX_TAIL_IDS in all, not per formula */
export function growthLimits(axes: CodecCtx['axes']): AxisLimits {
	return new Map(
		Array.from(axes, ([id, a]) => [
			id,
			{ rows: a.rows.length + MAX_TAIL_IDS, cols: a.cols.length + MAX_TAIL_IDS }
		])
	)
}

/** Ranks from here on have no id and cannot get one; 0 for an unknown sheet */
function limitOf(ctx: CodecCtx, sheet: SheetId, axis: 'rows' | 'cols'): number {
	const length = ctx.axes.get(sheet)?.[axis].length
	if (length === undefined) return 0
	return Math.max(length, ctx.limits?.get(sheet)?.[axis] ?? length + MAX_TAIL_IDS)
}

/** A range end past `limitOf` stops here, however long the axis has grown since */
function endLimitOf(ctx: CodecCtx, sheet: SheetId, axis: 'rows' | 'cols'): number {
	const length = ctx.axes.get(sheet)?.[axis].length ?? 0
	return Math.min(limitOf(ctx, sheet, axis), Math.max(length, MAX_TAIL_IDS))
}

/**
 * Id at `rank` on a sheet axis; ranks past the axis get tail ids (shared across one formula
 * through `extend`). `null` for a negative rank, an unknown sheet, or past `limitOf`; never an end
 * id, which only the second end of a range may hold.
 */
export function idAtRank(
	ctx: CodecCtx,
	extend: Extend,
	sheet: SheetId,
	axis: 'rows' | 'cols',
	rank: number
): string | null {
	const map: { length: number; idAt(rank: number): string | undefined } | undefined =
		ctx.axes.get(sheet)?.[axis]
	if (!map || rank < 0) return null
	const id = map.idAt(rank)
	if (id !== undefined) return id
	if (rank >= limitOf(ctx, sheet, axis)) return null
	const need = materializeCount(map.length, rank)
	let ext = extend.get(sheet)
	if (!ext) {
		ext = { rows: [], cols: [] }
		extend.set(sheet, ext)
	}
	const tail: string[] = ext[axis]
	if (tail.length < need) {
		const more = axis === 'rows' ? generateRowIds : generateColIds
		tail.push(...more(need - tail.length))
	}
	return tail[need - 1] ?? null
}

export function findSheet(ctx: CodecCtx, name: string): SheetId | null {
	const n = name.toLowerCase()
	for (const [id, s] of ctx.sheets) if (s.toLowerCase() === n) return id
	return null
}

type RefFmt = (n: RefLikeNode | NameNode | ExtNode) => string

function litText(v: number | string | boolean | null): string {
	if (v === null) return ''
	if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE'
	if (typeof v === 'string') return `"${v.replace(/"/g, '""')}"`
	return String(v)
}

function print(n: AstNode, ref: RefFmt): string {
	const sub = (c: AstNode, min: number) => {
		const s = print(c, ref)
		return precOf(c) < min ? `(${s})` : s
	}
	switch (n.kind) {
		case 'lit':
			return litText(n.value)
		case 'err':
			return n.code
		case 'call':
			return `${n.name}(${n.args.map((a) => print(a, ref)).join(',')})`
		case 'array':
			return `{${n.rows.map((r) => r.map((c) => print(c, ref)).join(',')).join(';')}}`
		case 'unary':
			return n.op === '%' ? `${sub(n.arg, PREC_PERCENT)}%` : `${n.op}${sub(n.arg, PREC_NEG)}`
		case 'bin': {
			const p = precOf(n)
			return `${sub(n.left, p)}${n.op}${sub(n.right, p + 1)}`
		}
		default:
			return ref(n)
	}
}

function tokenRef(n: RefLikeNode | NameNode | ExtNode): string {
	switch (n.kind) {
		case 'name':
			return n.id !== undefined ? formatRefToken({ kind: 'name', name: n.id }) : n.text
		case 'ext':
			return formatRefToken({ kind: 'text', text: n.text })
		case 'ref':
			return formatRefToken({
				kind: 'cell',
				sheet: n.sheet,
				row: n.row,
				col: n.col,
				absRow: n.absRow,
				absCol: n.absCol
			})
		case 'range':
			return `${formatRefToken({ kind: 'cell', sheet: n.sheet, ...n.from })}:${formatRefToken({ kind: 'cell', ...n.to })}`
		case 'colrange':
			return `${formatRefToken({ kind: 'col', sheet: n.sheet, col: n.from.id, abs: n.from.abs })}:${formatRefToken({ kind: 'col', col: n.to.id, abs: n.to.abs })}`
		case 'rowrange':
			return `${formatRefToken({ kind: 'row', sheet: n.sheet, row: n.from.id, abs: n.from.abs })}:${formatRefToken({ kind: 'row', row: n.to.id, abs: n.to.abs })}`
	}
}

function displayRef(n: RefLikeNode | NameNode | ExtNode, ctx: CodecCtx): string {
	if (n.kind === 'name')
		return n.id !== undefined ? (ctx.names.get(n.id)?.name ?? '#REF!') : n.text
	if (n.kind === 'ext') return n.text
	const axes = ctx.axes.get(n.sheet ?? ctx.sheetId)
	const sheetName = n.sheet ? ctx.sheets.get(n.sheet) : ''
	if (!axes || sheetName === undefined) return '#REF!'
	const pre = n.sheet ? `${quoteSheetName(sheetName)}!` : ''
	const cell = (c: CellRef) => {
		const row = axes.rows.rankOf(c.row)
		const col = axes.cols.rankOf(c.col)
		return row < 0 || col < 0 ? null : formatCellA1({ ...c, row, col })
	}
	let text: string | null
	switch (n.kind) {
		case 'ref':
			text = cell(n)
			break
		case 'range': {
			const a = cell(n.from)
			const b = cell(n.to)
			text = a && b ? `${a}:${b}` : null
			break
		}
		case 'colrange': {
			const a = axes.cols.rankOf(n.from.id)
			const b = axes.cols.rankOf(n.to.id)
			text =
				a < 0 || b < 0
					? null
					: `${n.from.abs ? '$' : ''}${colToLetters(a)}:${n.to.abs ? '$' : ''}${colToLetters(b)}`
			break
		}
		case 'rowrange': {
			const a = axes.rows.rankOf(n.from.id)
			const b = axes.rows.rankOf(n.to.id)
			text =
				a < 0 || b < 0
					? null
					: `${n.from.abs ? '$' : ''}${a + 1}:${n.to.abs ? '$' : ''}${b + 1}`
			break
		}
	}
	return text === null ? '#REF!' : pre + text
}

/** AST → stored token text (no leading `=`); this text is persisted */
export function serialize(ast: AstNode): string {
	return print(ast, tokenRef)
}

/** AST → A1 display text (no leading `=`) */
function display(ast: AstNode, ctx: CodecCtx): string {
	return print(ast, (n) => displayRef(n, ctx))
}

/**
 * A1 input → stored token text. A leading `=` in `text` is kept in `f`. `ext`: a reference could
 * not be placed and reads as #REF!. `shift` moves the relative references by that many ranks.
 */
export function formulaFromInput(
	text: string,
	ctx: CodecCtx,
	shift?: A1Resolver['shift']
): { f: string; extend: Extend; ext: boolean } | { error: string } {
	const extend: Extend = new Map()
	const resolver: A1Resolver = {
		sheet: (name) => findSheet(ctx, name),
		row: (sheet, rank) =>
			idAtRank(ctx, extend, sheet ?? ctx.sheetId, 'rows', rank) as RowId | null,
		col: (sheet, rank) =>
			idAtRank(ctx, extend, sheet ?? ctx.sheetId, 'cols', rank) as ColId | null,
		name: (t) => findNameId(ctx.names, t) ?? null,
		limit: (sheet, axis) => limitOf(ctx, sheet ?? ctx.sheetId, axis),
		endLimit: (sheet, axis) => endLimitOf(ctx, sheet ?? ctx.sheetId, axis),
		shift
	}
	const r = parse(text, resolver)
	if ('error' in r) return r
	let ext = false
	const f = print(r.ast, (n) => {
		if (n.kind === 'ext') ext = true
		return tokenRef(n)
	})
	return { f: (text.startsWith('=') ? '=' : '') + f, extend, ext }
}

/** A sheet being built in memory (xlsx import, legacy upgrade) */
export interface AxisPlan {
	id: SheetId
	rows: RowId[]
	cols: ColId[]
}

/**
 * Formula codec over in-memory plans: appends the tail ids a formula materializes to their plan.
 * Each plan's axes grow by at most MAX_TAIL_IDS over the whole run, not per formula, so chained
 * deep references stay bounded. `encode` is null when unparseable; `ext` and `shift` as in
 * `formulaFromInput`. `namesOf`: the names a sheet's formulas see, the same map on every call
 * (`findNameId`). `idAt` is the id at `rank`, null past that limit.
 */
export function planCodec<P extends AxisPlan>(
	plans: P[],
	sheets: ReadonlyMap<SheetId, string>,
	namesOf: (sheet: SheetId) => ReadonlyMap<NameId, NamedRange>
): {
	ctxOf(p: P): CodecCtx
	encode(p: P, text: string, shift?: A1Resolver['shift']): { f: string; ext: boolean } | null
	idAt(p: P, axis: 'rows' | 'cols', rank: number): string | null
} {
	const byId = new Map(plans.map((p) => [p.id, p]))
	const axes = new Map<SheetId, SheetAxes>(
		plans.map((p) => [p.id, { rows: new RankMap(p.rows), cols: new RankMap(p.cols) }])
	)
	const limits = growthLimits(axes)
	const ctxOf = (p: P): CodecCtx => ({
		sheetId: p.id,
		sheets,
		axes,
		names: namesOf(p.id),
		limits
	})
	const absorb = (extend: Extend) => {
		for (const [s, e] of extend) {
			const t = byId.get(s)
			const ax = axes.get(s)
			if (!t || !ax) continue
			t.rows.push(...e.rows)
			t.cols.push(...e.cols)
			// the maps hold these same arrays: rebuilding them for every formula is quadratic
			ax.rows.grow()
			ax.cols.grow()
		}
	}
	const encode = (p: P, text: string, shift?: A1Resolver['shift']) => {
		const r = formulaFromInput(text, ctxOf(p), shift)
		if ('error' in r) return null
		absorb(r.extend)
		return { f: r.f, ext: r.ext }
	}
	const idAt = (p: P, axis: 'rows' | 'cols', rank: number) => {
		const ext: Extend = new Map()
		const id = idAtRank(ctxOf(p), ext, p.id, axis, rank)
		absorb(ext)
		return id
	}
	return { ctxOf, encode, idAt }
}

/** Stored token text → A1 display text; a leading `=` in `f` is kept. Unparseable → `f` as is. */
export function formulaToDisplay(f: string, ctx: CodecCtx): string {
	const r = parse(f)
	if ('error' in r) return f
	return (f.startsWith('=') ? '=' : '') + display(r.ast, ctx)
}

// vim: ts=4
