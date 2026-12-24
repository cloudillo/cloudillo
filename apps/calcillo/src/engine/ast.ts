// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Formula AST. Derived from the stored token text and cached in memory;
// never stored. References are always id-based: the A1 front end resolves them while lexing.

import type { ColId, NameId, RowId, SheetId } from '../model/ids'

export const ERR_CODES = [
	'#DIV/0!',
	'#VALUE!',
	'#REF!',
	'#NAME?',
	'#NUM!',
	'#N/A',
	'#NULL!',
	'#CIRC!',
	'#SPILL!'
] as const
export type ErrCode = (typeof ERR_CODES)[number]

export type UnaryOp = '+' | '-' | '%'
export type BinOp = '+' | '-' | '*' | '/' | '^' | '&' | '=' | '<>' | '<' | '<=' | '>' | '>=' | ':'

/** Binary precedence (higher binds tighter); `:` is parsed as a postfix of primaries */
export const BIN_PREC: Readonly<Record<BinOp, number>> = {
	'=': 1,
	'<>': 1,
	'<': 1,
	'<=': 1,
	'>': 1,
	'>=': 1,
	'&': 2,
	'+': 3,
	'-': 3,
	'*': 4,
	'/': 4,
	'^': 5,
	':': 8
}
export const PREC_NEG = 6 // prefix + -
export const PREC_PERCENT = 7 // postfix %
export const PREC_PRIMARY = 9

export interface CellRef {
	row: RowId
	col: ColId
	absRow: boolean
	absCol: boolean
}

export interface AxisRef<Id extends string> {
	id: Id
	abs: boolean
}

/** `sheet` is set only when the formula names a sheet; otherwise the formula's own sheet */
export interface RefNode extends CellRef {
	kind: 'ref'
	sheet?: SheetId
}
export interface RangeNode {
	kind: 'range'
	sheet?: SheetId
	from: CellRef
	to: CellRef
}
export interface ColRangeNode {
	kind: 'colrange'
	sheet?: SheetId
	from: AxisRef<ColId>
	to: AxisRef<ColId>
}
export interface RowRangeNode {
	kind: 'rowrange'
	sheet?: SheetId
	from: AxisRef<RowId>
	to: AxisRef<RowId>
}
export type RefLikeNode = RefNode | RangeNode | ColRangeNode | RowRangeNode

/** Resolved name (`⟦n:id⟧`) or an unknown identifier kept as text (→ `#NAME?`) */
export type NameNode =
	{ kind: 'name'; id: NameId; text?: undefined } | { kind: 'name'; id?: undefined; text: string }

/** Preserved unparseable / external reference (`⟦x:…⟧`) → `#REF!` */
export interface ExtNode {
	kind: 'ext'
	text: string
}

export type AstNode =
	| { kind: 'lit'; value: number | string | boolean | null } // null = omitted argument
	| RefLikeNode
	| NameNode
	| { kind: 'call'; name: string; args: AstNode[] } // name upper-cased
	| { kind: 'unary'; op: UnaryOp; arg: AstNode }
	| { kind: 'bin'; op: BinOp; left: AstNode; right: AstNode }
	| { kind: 'array'; rows: AstNode[][] } // constants only (lit / err)
	| { kind: 'err'; code: ErrCode }
	| ExtNode

export function precOf(n: AstNode): number {
	if (n.kind === 'bin') return BIN_PREC[n.op]
	if (n.kind === 'unary') return n.op === '%' ? PREC_PERCENT : PREC_NEG
	if (n.kind === 'lit' && typeof n.value === 'number' && n.value < 0) return PREC_NEG
	return PREC_PRIMARY
}

// vim: ts=4
