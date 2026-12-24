// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Reference rewriting for copy / fill / sort: rank-space offsets of
// relative references; absolute axes keep their id.

import { type ColId, END_COL, END_ROW, type RowId } from '../model/ids'
import type { AstNode, CellRef, RefLikeNode } from './ast'
import { type CodecCtx, type Extend, idAtRank } from './codec'

/** Rebuild `ast` with every reference node replaced by `fn(node)` */
export function mapRefs(ast: AstNode, fn: (n: RefLikeNode) => AstNode): AstNode {
	const go = (n: AstNode): AstNode => {
		switch (n.kind) {
			case 'ref':
			case 'range':
			case 'colrange':
			case 'rowrange':
				return fn(n)
			case 'call':
				return { ...n, args: n.args.map(go) }
			case 'unary':
				return { ...n, arg: go(n.arg) }
			case 'bin':
				return { ...n, left: go(n.left), right: go(n.right) }
			default:
				return n
		}
	}
	return go(ast)
}

/**
 * Shift relative references by (dRow, dCol) ranks, resolved on `ctx`. A shift below rank 0
 * turns the reference into `#REF!`; a shift into the tail gets pre-generated ids in `extend`.
 * A reference that is already dangling (deleted id or sheet) is kept as is, and so is an end id:
 * the last possible row (column) stays the last one.
 */
export function offsetRefs(
	ast: AstNode,
	dRow: number,
	dCol: number,
	ctx: CodecCtx
): { ast: AstNode; extend: Extend } {
	const extend: Extend = new Map()
	if (!dRow && !dCol) return { ast, extend }

	const out = mapRefs(ast, (n) => {
		const sheet = n.sheet ?? ctx.sheetId
		const axes = ctx.axes.get(sheet)
		if (!axes) return n
		const row = (id: RowId, abs: boolean): RowId | null => {
			const r = abs || !dRow || id === END_ROW ? -1 : axes.rows.rankOf(id)
			return r < 0 ? id : (idAtRank(ctx, extend, sheet, 'rows', r + dRow) as RowId | null)
		}
		const col = (id: ColId, abs: boolean): ColId | null => {
			const c = abs || !dCol || id === END_COL ? -1 : axes.cols.rankOf(id)
			return c < 0 ? id : (idAtRank(ctx, extend, sheet, 'cols', c + dCol) as ColId | null)
		}
		const cell = (c: CellRef): CellRef | null => {
			const r = row(c.row, c.absRow)
			const k = col(c.col, c.absCol)
			return r && k ? { ...c, row: r, col: k } : null
		}
		const REF: AstNode = { kind: 'err', code: '#REF!' }
		switch (n.kind) {
			case 'ref': {
				const c = cell(n)
				return c ? { ...n, ...c } : REF
			}
			case 'range': {
				const a = cell(n.from)
				const b = cell(n.to)
				return a && b ? { ...n, from: a, to: b } : REF
			}
			case 'colrange': {
				const a = col(n.from.id, n.from.abs)
				const b = col(n.to.id, n.to.abs)
				return a && b ? { ...n, from: { ...n.from, id: a }, to: { ...n.to, id: b } } : REF
			}
			case 'rowrange': {
				const a = row(n.from.id, n.from.abs)
				const b = row(n.to.id, n.to.abs)
				return a && b ? { ...n, from: { ...n.from, id: a }, to: { ...n.to, id: b } } : REF
			}
		}
	})
	return { ast: out, extend }
}

// vim: ts=4
