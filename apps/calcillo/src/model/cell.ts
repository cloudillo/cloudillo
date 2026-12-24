// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type Style, safeColor } from './style'

/** Semantic type of a literal: number, string, boolean, date (serial number), error */
export type CellType = 'n' | 's' | 'b' | 'd' | 'e'

/** Quill delta insert op (documents hold inserts only) */
export interface DeltaOp {
	insert: string | Record<string, unknown>
	attributes?: Record<string, unknown>
}

/** What a cell stores — never a computed value */
export type CellInput =
	| { v: string | number | boolean; t?: CellType } // literal
	| { f: string } // formula in token text
	| { rt: DeltaOp[] } // rich text

/**
 * Whether a stored cell can be read. Any peer can write a malformed one; loading drops it
 * (`crdt/repair`), readers skip it.
 */
export function isCellInput(v: unknown): v is CellInput {
	if (typeof v !== 'object' || v === null || Array.isArray(v)) return false
	const { f, rt, v: lit } = v as Record<string, unknown>
	// readers tell the kinds apart with `in`, so every key present must be valid
	if ('f' in v && typeof f !== 'string') return false
	if (
		'rt' in v &&
		!(
			Array.isArray(rt) &&
			rt.every((op) => typeof op === 'object' && op !== null && 'insert' in op)
		)
	) {
		return false
	}
	if ('v' in v && !['string', 'number', 'boolean'].includes(typeof lit)) return false
	return 'f' in v || 'rt' in v || 'v' in v
}

const RUN_FLAGS = ['bold', 'italic', 'underline', 'strike'] as const

/**
 * The attributes of a rich-text op that are used, as far as valid (any peer can write one). Unlike
 * in `decodeStyle` a `false` stays: it overrides the cell's style.
 */
export function decodeRunStyle(u: unknown): Pick<Style, (typeof RUN_FLAGS)[number] | 'color'> {
	const out: Style = {}
	if (typeof u !== 'object' || u === null) return out
	const a = u as Record<string, unknown>
	for (const k of RUN_FLAGS) {
		const v = a[k]
		if (typeof v === 'boolean') out[k] = v
	}
	const color = safeColor(a.color, undefined)
	if (color) out.color = color
	return out
}

/** Plain text of a literal or rich-text input; '' for a formula (it needs evaluation) */
export function plainText(input: CellInput): string {
	if ('rt' in input) {
		return input.rt.map((op) => (typeof op.insert === 'string' ? op.insert : '')).join('')
	}
	if ('f' in input) return ''
	if (typeof input.v === 'boolean') return input.v ? 'TRUE' : 'FALSE'
	return String(input.v)
}
