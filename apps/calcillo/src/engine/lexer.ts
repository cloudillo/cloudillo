// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Formula lexer with two reference front ends: token mode reads stored
// `⟦…⟧` tokens; A1 mode reads user/xlsx A1 text and resolves it to ids through an
// `A1Resolver`. Both emit the same operand nodes, and both assemble ranges here.

import { lettersToCol, parseCellA1, unquoteSheetName } from '../model/a1'
import { MAX_COLS, MAX_ROWS } from '../model/axis'
import { type ColId, END_COL, END_ROW, type NameId, type RowId, type SheetId } from '../model/ids'
import { parseRefToken, type RefToken, TOKEN_CLOSE, TOKEN_OPEN } from '../model/token'
import { N_ } from '../n'
import type { AstNode, CellRef, ErrCode } from './ast'

/** Its message is an i18n key: static text, marked with `N_` */
export class FormulaError extends Error {}

/** A1 → id resolution; `null` keeps the reference as inert `⟦x:…⟧` text (→ `#REF!`) */
export interface A1Resolver {
	sheet(name: string): SheetId | null
	/** `sheet` undefined = the formula's own sheet */
	row(sheet: SheetId | undefined, rank: number): RowId | null
	col(sheet: SheetId | undefined, rank: number): ColId | null
	name(text: string): NameId | null
	/** Ranks from here on cannot be placed; 0 for an unknown sheet */
	limit(sheet: SheetId | undefined, axis: 'rows' | 'cols'): number
	/** Where a range end past `limit` is clamped to; at most `limit` */
	endLimit(sheet: SheetId | undefined, axis: 'rows' | 'cols'): number
	/** Added to every relative rank before it is resolved; what cannot be placed is then `#REF!` */
	shift?: { r: number; c: number }
}

export type Tok =
	| { t: 'node'; node: AstNode } // operand: literal, reference, name, error
	| { t: 'func'; name: string } // `NAME(` — the parenthesis is consumed
	| { t: 'op'; v: string }
	| { t: '(' | ')' | ',' | ';' | '{' | '}' }

const NUM = /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y
const IDENT = /[\p{L}_\\][\p{L}\p{N}_.]*/uy
const ERR = /#(?:DIV\/0!|VALUE!|REF!|NAME\?|NUM!|N\/A|NULL!|CIRC!|SPILL!)/iy
// [sheet!] then cell[:cell] | col:col | row:row, not followed by an identifier char or `(`.
// Sticky and shared: set `lastIndex` before each `exec`
export const A1_REF =
	/(?:('(?:[^']|'')+'|[\p{L}_][\p{L}\p{N}_.]*)!)?(?:(\$?[A-Za-z]{1,3}\$?\d+)(?::(\$?[A-Za-z]{1,3}\$?\d+))?|(\$?[A-Za-z]{1,3}):(\$?[A-Za-z]{1,3})|(\$?\d+):(\$?\d+))(?![\p{L}\p{N}_.(!$])/uy
const OPS = ['<>', '<=', '>=', '+', '-', '*', '/', '^', '&', '=', '<', '>', '%', ':']
const PUNCT = '(),;{}'

function match(re: RegExp, src: string, i: number): RegExpExecArray | null {
	re.lastIndex = i
	return re.exec(src)
}

/** Read one `⟦…⟧` token at `i`; returns the token and the index after it */
function readToken(src: string, i: number): [RefToken, number] {
	let j = i + 1
	while (j < src.length && src[j] !== TOKEN_CLOSE) j += src[j] === '\\' ? 2 : 1
	const token = j < src.length ? parseRefToken(src.slice(i, j + 1)) : null
	if (!token) throw new FormulaError(N_('Invalid reference token'))
	return [token, j + 1]
}

function sheetOf(sheet: SheetId | undefined): { sheet?: SheetId } {
	return sheet ? { sheet } : {}
}

/** Token mode: a token, plus a range when `:⟦…⟧` of the same kind and sheet follows */
function lexToken(src: string, i: number): [AstNode, number] {
	const [a, j] = readToken(src, i)
	if (a.kind === 'name') return [{ kind: 'name', id: a.name }, j]
	if (a.kind === 'text') return [{ kind: 'ext', text: a.text }, j]
	const cellOf = (t: RefToken & { kind: 'cell' }): CellRef => ({
		row: t.row,
		col: t.col,
		absRow: t.absRow,
		absCol: t.absCol
	})
	if (src[j] === ':' && src[j + 1] === TOKEN_OPEN) {
		const [b, k] = readToken(src, j + 1)
		if (b.kind === a.kind && (!('sheet' in b) || !b.sheet || b.sheet === a.sheet)) {
			const s = sheetOf(a.sheet)
			if (a.kind === 'cell' && b.kind === 'cell')
				return [{ kind: 'range', ...s, from: cellOf(a), to: cellOf(b) }, k]
			if (a.kind === 'row' && b.kind === 'row')
				return [
					{
						kind: 'rowrange',
						...s,
						from: { id: a.row, abs: a.abs },
						to: { id: b.row, abs: b.abs }
					},
					k
				]
			if (a.kind === 'col' && b.kind === 'col')
				return [
					{
						kind: 'colrange',
						...s,
						from: { id: a.col, abs: a.abs },
						to: { id: b.col, abs: b.abs }
					},
					k
				]
		}
	}
	if (a.kind !== 'cell') throw new FormulaError(N_('Incomplete row/column reference'))
	return [{ kind: 'ref', ...sheetOf(a.sheet), ...cellOf(a) }, j]
}

/**
 * The ranks of a two-ended reference, an end past `limit` clamped: the cells beyond do not exist,
 * so the result is the same. Null when both ends are past it. It is clamped to `endLimit`, which
 * does not move as the axis grows, so repeated deep ranges do not grow it each time; to `limit`
 * when the range starts past `endLimit`.
 * Rows added later beyond the clamped end are not covered: only a range typed to the very last row
 * (column) has the end id (`ends` in `a1Ref`).
 */
function clampEnds(a: number, b: number, limit: number, endLimit: number): [number, number] | null {
	const start = Math.min(a, b)
	if (start >= limit) return null
	const last = (start < endLimit ? endLimit : limit) - 1
	const clamp = (rank: number) => (rank < limit ? rank : last)
	return [clamp(a), clamp(b)]
}

/** One end of a range, its rank as typed */
interface TypedEnd {
	rank: number
	abs: boolean
}
/** Rank of a second end that is the last possible row (column), whatever the shift */
const SHEET_END = Number.POSITIVE_INFINITY

/**
 * Two ranks, in either direction, that span an axis of `size` from its start to its end: whole
 * columns (rows)
 */
const spansAll = (a: number, b: number, size: number) =>
	Math.min(a, b) === 0 && Math.max(a, b) >= size - 1

/** A1 mode reference match → node (ext when the resolver cannot place it) */
function a1Ref(m: RegExpExecArray, r: A1Resolver): AstNode {
	const ext: AstNode = { kind: 'ext', text: m[0] }
	const { r: dRow, c: dCol } = r.shift ?? { r: 0, c: 0 }
	const lost: AstNode = dRow || dCol ? { kind: 'err', code: '#REF!' } : ext
	let sheet: SheetId | undefined
	if (m[1] !== undefined) {
		const s = r.sheet(unquoteSheetName(m[1]))
		if (!s) return ext
		sheet = s
	}
	const s = sheetOf(sheet)
	const abs = (x: string) => x.startsWith('$')
	const bare = (x: string) => x.replace('$', '')
	/**
	 * Both ends of a range on one axis, shifted and clamped; null when they cannot be placed. An end
	 * typed as the last possible one comes second, so that only a second end holds the end id.
	 */
	const ends = (axis: 'rows' | 'cols', a: TypedEnd, b: TypedEnd): [TypedEnd, TypedEnd] | null => {
		const [size, d] = axis === 'rows' ? [MAX_ROWS, dRow] : [MAX_COLS, dCol]
		const at = (e: TypedEnd) => (e.abs ? e.rank : e.rank + d)
		const max = r.limit(sheet, axis)
		const [lo, hi] = a.rank <= b.rank ? [a, b] : [b, a]
		if (hi.rank === size - 1 && lo.rank < hi.rank) {
			if (at(lo) >= max) return null
			return [
				{ rank: at(lo), abs: lo.abs },
				{ rank: SHEET_END, abs: hi.abs }
			]
		}
		const c = clampEnds(at(a), at(b), max, r.endLimit(sheet, axis))
		return (
			c && [
				{ rank: c[0], abs: a.abs },
				{ rank: c[1], abs: b.abs }
			]
		)
	}
	const rowId = (rank: number) => (rank === SHEET_END ? END_ROW : r.row(sheet, rank))
	const colId = (rank: number) => (rank === SHEET_END ? END_COL : r.col(sheet, rank))
	/** Whole columns (rows) between two typed ends */
	const colRange = (a: TypedEnd, b: TypedEnd): AstNode => {
		const at = ends('cols', a, b)
		const from = at && colId(at[0].rank)
		const to = at && colId(at[1].rank)
		return from && to
			? {
					kind: 'colrange',
					...s,
					from: { id: from, abs: at[0].abs },
					to: { id: to, abs: at[1].abs }
				}
			: lost
	}
	const rowRange = (a: TypedEnd, b: TypedEnd): AstNode => {
		const at = ends('rows', a, b)
		const from = at && rowId(at[0].rank)
		const to = at && rowId(at[1].rank)
		return from && to
			? {
					kind: 'rowrange',
					...s,
					from: { id: from, abs: at[0].abs },
					to: { id: to, abs: at[1].abs }
				}
			: lost
	}

	if (m[2] !== undefined) {
		const typed = (x: string): { row: TypedEnd; col: TypedEnd } => {
			const a = parseCellA1(x)
			if (!a) throw new FormulaError(N_('Invalid reference'))
			return { row: { rank: a.row, abs: a.absRow }, col: { rank: a.col, abs: a.absCol } }
		}
		const cell = (row: TypedEnd, col: TypedEnd): CellRef | null => {
			const y = rowId(row.rank)
			const x = y && colId(col.rank)
			return y && x ? { row: y, col: x, absRow: row.abs, absCol: col.abs } : null
		}
		const a = typed(m[2])
		if (m[3] === undefined) {
			const at = cell(
				{ ...a.row, rank: a.row.rank + (a.row.abs ? 0 : dRow) },
				{ ...a.col, rank: a.col.rank + (a.col.abs ? 0 : dCol) }
			)
			return at ? { kind: 'ref', ...s, ...at } : lost
		}
		const b = typed(m[3])
		if (spansAll(a.row.rank, b.row.rank, MAX_ROWS)) return colRange(a.col, b.col)
		if (spansAll(a.col.rank, b.col.rank, MAX_COLS)) return rowRange(a.row, b.row)
		const rows = ends('rows', a.row, b.row)
		const cols = ends('cols', a.col, b.col)
		if (!rows || !cols) return lost
		const from = cell(rows[0], cols[0])
		const to = cell(rows[1], cols[1])
		return from && to ? { kind: 'range', ...s, from, to } : lost
	}
	if (m[4] !== undefined && m[5] !== undefined) {
		return colRange(
			{ rank: lettersToCol(bare(m[4])), abs: abs(m[4]) },
			{ rank: lettersToCol(bare(m[5])), abs: abs(m[5]) }
		)
	}
	const [x, y] = [m[6] ?? '', m[7] ?? '']
	const r0 = Number(bare(x)) - 1
	const r1 = Number(bare(y)) - 1
	if (r0 < 0 || r1 < 0) throw new FormulaError(N_('Invalid reference'))
	return rowRange({ rank: r0, abs: abs(x) }, { rank: r1, abs: abs(y) })
}

/** Tokenize a formula body (no leading `=`). Token mode unless an A1 resolver is given. */
export function lex(src: string, resolver?: A1Resolver): Tok[] {
	const out: Tok[] = []
	let i = 0
	while (i < src.length) {
		const ch = src[i] ?? ''
		if (/\s/.test(ch)) {
			i++
			continue
		}
		if (ch === '"') {
			let j = i + 1
			let s = ''
			for (;;) {
				if (j >= src.length) throw new FormulaError(N_('Unterminated string'))
				if (src[j] === '"') {
					if (src[j + 1] !== '"') break
					s += '"'
					j += 2
				} else s += src[j++]
			}
			out.push({ t: 'node', node: { kind: 'lit', value: s } })
			i = j + 1
			continue
		}
		if (ch === TOKEN_OPEN && !resolver) {
			const [node, j] = lexToken(src, i)
			out.push({ t: 'node', node })
			i = j
			continue
		}
		if (ch === '#') {
			const m = match(ERR, src, i)
			if (!m) throw new FormulaError(N_('Unknown error literal'))
			out.push({ t: 'node', node: { kind: 'err', code: m[0].toUpperCase() as ErrCode } })
			i += m[0].length
			continue
		}
		if (resolver) {
			const m = match(A1_REF, src, i)
			if (m) {
				out.push({ t: 'node', node: a1Ref(m, resolver) })
				i += m[0].length
				continue
			}
		}
		const num = match(NUM, src, i)
		if (num) {
			const value = Number(num[0])
			if (!Number.isFinite(value)) throw new FormulaError(N_('Number out of range'))
			out.push({ t: 'node', node: { kind: 'lit', value } })
			i += num[0].length
			continue
		}
		const id = match(IDENT, src, i)
		if (id) {
			const text = id[0]
			i += text.length
			if (src[i] === '(') {
				out.push({ t: 'func', name: text.toUpperCase() })
				i++
			} else if (/^(TRUE|FALSE)$/i.test(text)) {
				out.push({ t: 'node', node: { kind: 'lit', value: text.toUpperCase() === 'TRUE' } })
			} else {
				const nameId = resolver?.name(text)
				out.push({
					t: 'node',
					node: nameId ? { kind: 'name', id: nameId } : { kind: 'name', text }
				})
			}
			continue
		}
		const op = OPS.find((o) => src.startsWith(o, i))
		if (op) {
			out.push({ t: 'op', v: op })
			i += op.length
			continue
		}
		if (PUNCT.includes(ch)) {
			out.push({ t: ch as '(' | ')' | ',' | ';' | '{' | '}' })
			i++
			continue
		}
		throw new FormulaError(N_('Unexpected character'))
	}
	return out
}

// vim: ts=4
