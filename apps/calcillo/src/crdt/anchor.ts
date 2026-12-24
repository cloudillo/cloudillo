// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Where the formulas of a stored rule count from. Everywhere outside the document they are relative
// to the top-left cell of `ranges[0]`. A range of whole lines starts at the first line, whichever that
// is, so such a rule also stores the real line its formulas were written for (`anchor`): a line inserted
// before it then needs no write. `anchorRule` makes the stored form, `fromTopLeft` reads it.

import type { AstNode } from '../engine/ast'
import { type SheetAxes, serialize } from '../engine/codec'
import { parse } from '../engine/parser'
import { offsetRefs } from '../engine/refs'
import { type SheetId, START_COL, START_ROW } from '../model/ids'
import { type CondFormatRule, EXPR_KEYS, type ValidationRule } from '../model/records'
import { TOKEN_OPEN } from '../model/token'

type Rule = CondFormatRule | ValidationRule

/** Parse `f`, map its tree, serialize; the text itself when it does not parse or `fn` keeps it */
export function mapFormula(f: string, fn: (ast: AstNode) => AstNode): string {
	const p = parse(f)
	if ('error' in p) return f
	const ast = fn(p.ast)
	return ast === p.ast ? f : (f.startsWith('=') ? '=' : '') + serialize(ast)
}

/** The rule with each of its expressions passed through `fn` */
function mapExprs<T extends Rule>(rule: T, fn: (expr: string) => string): T {
	const out = { ...rule } as T & Record<string, unknown>
	for (const key of EXPR_KEYS) {
		const expr = out[key]
		if (typeof expr === 'string') Object.assign(out, { [key]: fn(expr) })
	}
	return out
}

/** The form to store of a rule whose formulas count from its top-left cell */
export function anchorRule<T extends Rule>(rule: T, { rows, cols }: SheetAxes): T {
	const { anchor: _, ...rest } = rule
	const [g] = rule.ranges
	const fields: Record<string, unknown> = { ...rule }
	const refs = EXPR_KEYS.some((k) => {
		const expr = fields[k]
		return typeof expr === 'string' && expr.includes(TOKEN_OPEN)
	})
	const row = refs && g?.r0 === START_ROW ? rows.idAt(0) : undefined
	const col = refs && g?.c0 === START_COL ? cols.idAt(0) : undefined
	if (!row && !col) return rule.anchor ? (rest as T) : rule
	return { ...rest, anchor: { ...(row && { row }), ...(col && { col }) } } as T
}

/**
 * A stored rule of `sheet` with its formulas relative to its top-left cell, and no `anchor`; the
 * same object when it has none. Only references to the rule's own sheet count from the anchor: the
 * first row of the rule looks at the first row of another sheet, also after a row was inserted here.
 * An anchor that is gone (deleted while another user wrote the rule) counts as the first line.
 */
export function fromTopLeft<T extends Rule>(rule: T, sheet: SheetId, axes: SheetAxes): T {
	if (!rule.anchor) return rule
	const { anchor, ...rest } = rule
	const back = (rank: number) => (rank > 0 ? -rank : 0)
	const dRow = anchor.row ? back(axes.rows.rankOf(anchor.row)) : 0
	const dCol = anchor.col ? back(axes.cols.rankOf(anchor.col)) : 0
	if (!dRow && !dCol) return rest as unknown as T
	// without the other sheets' axes, `offsetRefs` leaves references to them alone
	const ctx = {
		sheetId: sheet,
		axes: new Map([[sheet, axes]]),
		sheets: new Map(),
		names: new Map()
	}
	return mapExprs(rest as unknown as T, (expr) =>
		mapFormula(expr, (ast) => offsetRefs(ast, dRow, dCol, ctx).ast)
	)
}

// vim: ts=4
