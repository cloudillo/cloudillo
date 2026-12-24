// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Record types stored in the sheet / workbook maps. Every rule carries `ranges: IdRange[]` so
// repair can drop it when an end id is gone.

import type { ColId, RowId, RuleId, SheetId } from './ids'
import type { IdRange } from './range'
import type { Style } from './style'

/** `merges` value, keyed by the top-left CellKey */
export interface MergeInfo {
	startRow: RowId
	endRow: RowId
	startCol: ColId
	endCol: ColId
}

/** `hyperlinks` value, keyed by CellKey */
export interface Hyperlink {
	url: string
	tooltip?: string
}

/** Root `namedRanges` value, keyed by NameId (the old shape, so the upgrade copies it as is) */
export interface NamedRange {
	sheetId: SheetId
	r0: RowId
	c0: ColId
	r1: RowId
	c1: ColId
	name: string
	desc?: string
}

// --- Conditional formatting (`condFormats`, array order = priority) ---

/** What a matching CF rule applies over the resolved style (derived, never written) */
export type CondFormatPatch = Pick<Style, 'fill' | 'color' | 'bold' | 'italic' | 'strike'>

export type CompareOp = 'gt' | 'lt' | 'ge' | 'le' | 'eq' | 'ne' | 'between'

/** Colour-scale / data-bar / icon-set threshold (xlsx cfvo) */
export interface CfThreshold {
	type: 'min' | 'max' | 'num' | 'percent' | 'percentile'
	value?: number
}

/**
 * The real first line that the formulas of a rule on whole lines count from, on each axis where
 * `ranges[0]` begins with a start id. Only in the document: see `crdt/anchor`
 */
export interface RuleAnchor {
	row?: RowId
	col?: ColId
}

interface CfBase {
	id: RuleId
	ranges: IdRange[]
	anchor?: RuleAnchor
	stopIfTrue?: boolean
}

/**
 * Operands `a`, `b` and the formula `f` are formula expressions in token text without the
 * leading `=` (literal text is quoted: `"abc"`); relative refs are relative to the top-left
 * cell of `ranges[0]` (stored: to `anchor`, where there is one).
 */
export type CondFormatRule =
	| (CfBase & { kind: 'value'; op: CompareOp; a: string; b?: string; patch: CondFormatPatch })
	| (CfBase & {
			kind: 'text'
			op: 'contains' | 'begins' | 'ends'
			text: string
			patch: CondFormatPatch
	  })
	| (CfBase & { kind: 'formula'; f: string; patch: CondFormatPatch })
	| (CfBase & {
			kind: 'colorScale'
			stops:
				| [{ at: CfThreshold; color: string }, { at: CfThreshold; color: string }]
				| [
						{ at: CfThreshold; color: string },
						{ at: CfThreshold; color: string },
						{ at: CfThreshold; color: string }
				  ]
	  })
	| (CfBase & { kind: 'dataBar'; color: string; min?: CfThreshold; max?: CfThreshold })
	| (CfBase & {
			kind: 'iconSet'
			icons: '3arrows' | '3trafficLights'
			thresholds: [CfThreshold, CfThreshold] // lower bounds of the 2nd and 3rd icon
			reverse?: boolean
	  })

// --- Data validation (`validations`, keyed by RuleId) ---

/** Mirrors xlsx `dataValidation`; `f1`/`f2` are formula expressions as in CF (list: `"a,b"`) */
export interface ValidationRule {
	ranges: IdRange[]
	anchor?: RuleAnchor
	type: 'whole' | 'decimal' | 'list' | 'date' | 'time' | 'textLength' | 'custom'
	op?: CompareOp | 'notBetween'
	f1?: string
	f2?: string
	allowBlank?: boolean
	hideDropdown?: boolean
	prompt?: { title?: string; text?: string }
	/** Absent: a plain `stop`, as rules of schema 0/1 have none */
	error?: { style: 'stop' | 'warning' | 'information'; title?: string; text?: string }
	/** xlsx `showErrorMessage` off: any input is allowed (a list keeps its dropdown) */
	noAlert?: true
}

/** Keys of a CF or validation rule that hold a formula expression */
export const EXPR_KEYS = ['a', 'b', 'f', 'f1', 'f2'] as const

const RANGE_KEYS = ['sheet', 'r0', 'c0', 'r1', 'c1'] as const

/**
 * Whether a stored CF or validation rule can be read: it has ranges of ids, and its type,
 * expressions and texts are strings. Any peer can write a malformed one; loading drops it (`crdt/repair`), but
 * one that arrives later, or in a read-only session, stays.
 */
export function isReadableRule(rule: unknown): boolean {
	const r = rule as Record<string, unknown> | null | undefined
	const ranges = r?.ranges
	const text = (v: unknown) => v === undefined || typeof v === 'string'
	const anchor = r?.anchor as Record<string, unknown> | null | undefined
	return (
		!!r &&
		Array.isArray(ranges) &&
		ranges.length > 0 &&
		ranges.every((r) => RANGE_KEYS.every((k) => typeof r?.[k] === 'string')) &&
		(anchor === undefined ||
			(typeof anchor === 'object' &&
				anchor !== null &&
				text(anchor.row) &&
				text(anchor.col))) &&
		EXPR_KEYS.every((k) => text(r[k])) &&
		text(r.type) &&
		text(r.text) &&
		text((r.error as { text?: unknown } | null | undefined)?.text)
	)
}
