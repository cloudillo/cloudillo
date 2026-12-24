// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Reference pointing while a formula is edited: is the caret at an operand position, splice a
// pointed A1 into the text, colour the references already in it for the overlay, and rewrite them
// when rows or columns move under the open edit.
// A small position-aware scan of its own: `engine/lexer.ts` tokens carry no source offsets and
// throw on the incomplete input an editor holds mid-typing.

import { type CodecCtx, findSheet } from '../engine/codec'
import { A1_REF } from '../engine/lexer'
import {
	colToLetters,
	formatCellA1,
	formatRangeA1,
	lettersToCol,
	parseCellA1,
	unquoteSheetName
} from '../model/a1'
import { MAX_COLS, MAX_ROWS, movedRank, type RankMap } from '../model/axis'
import type { RankRange } from '../model/range'

/** Text span of the reference pointing last inserted (replaced by the next click or drag) */
export interface Span {
	start: number
	end: number
}

/** A reference found in the formula text, with its overlay colour */
export interface RefMark {
	range: RankRange
	color: string
	start: number
	end: number
}

export const REF_COLORS = [
	'#1a73e8',
	'#e8453c',
	'#8e24aa',
	'#0b8043',
	'#f09300',
	'#00838f',
	'#c2185b'
]

// After one of these (or at the start of the body) the next token is an operand
export const OPERAND_BEFORE = '=(,;+-*/^&<>:{'

/** Text before `caret` is outside every string literal */
export function outsideString(text: string, caret: number): boolean {
	let quotes = 0
	for (let i = 0; i < caret; i++) if (text[i] === '"') quotes++
	return quotes % 2 === 0
}

/** True when clicking a cell should insert a reference at `caret` */
export function canPoint(text: string, caret: number): boolean {
	if (!text.startsWith('=') || caret < 1 || !outsideString(text, caret)) return false
	let i = caret - 1
	while (i > 0 && /\s/.test(text[i] ?? '')) i--
	return OPERAND_BEFORE.includes(text[i] ?? '')
}

/** Insert (no span) or replace (`span`) the pointed range; returns the new text and span */
export function pointRef(text: string, at: Span, range: RankRange): { text: string; span: Span } {
	const ref = formatRangeA1(range)
	return {
		text: text.slice(0, at.start) + ref + text.slice(at.end),
		span: { start: at.start, end: at.start + ref.length }
	}
}

// cell[:cell] with optional `$`, not part of a longer identifier, a call or a sheet-qualified ref
const REF =
	/(\$?)([A-Za-z]{1,3})(\$?)(\d+)(?::(\$?)([A-Za-z]{1,3})(\$?)(\d+))?(?![\p{L}\p{N}_.(!])/uy

/**
 * Same-sheet cell references in a formula, coloured in order of first appearance.
 * Sheet-qualified refs (`Sheet2!A1`) and whole-row/column refs are not coloured; add them when
 * the overlay learns to point across sheets.
 */
export function formulaRefs(text: string): RefMark[] {
	if (!text.startsWith('=')) return []
	const out: RefMark[] = []
	const colors = new Map<string, string>()
	/** The quote that ends the string or sheet name we are in; a doubled one closes and reopens it */
	let quote = ''
	for (let i = 1; i < text.length; i++) {
		const ch = text[i] ?? ''
		if (quote) {
			if (ch === quote) quote = ''
			continue
		}
		if (ch === '"' || ch === "'") quote = ch
		if (!/[$A-Za-z]/.test(ch)) continue
		// a ref starts a token: not after an identifier char, a sheet `!` or a quote
		if (/[\p{L}\p{N}_.!'$]/u.test(text[i - 1] ?? '')) continue
		REF.lastIndex = i
		const m = REF.exec(text)
		if (!m) {
			while (/[\p{L}\p{N}_.]/u.test(text[i + 1] ?? '')) i++ // skip the identifier
			continue
		}
		const start = i
		i += m[0].length - 1
		const c0 = lettersToCol(m[2] ?? '')
		const r0 = Number(m[4]) - 1
		const c1 = m[6] ? lettersToCol(m[6]) : c0
		const r1 = m[8] ? Number(m[8]) - 1 : r0
		if (r0 < 0 || r1 < 0) continue
		const range = {
			r0: Math.min(r0, r1),
			c0: Math.min(c0, c1),
			r1: Math.max(r0, r1),
			c1: Math.max(c0, c1)
		}
		const key = `${range.r0},${range.c0},${range.r1},${range.c1}`
		let color = colors.get(key)
		if (!color) {
			color = REF_COLORS[colors.size % REF_COLORS.length] ?? '#1a73e8'
			colors.set(key, color)
		}
		out.push({ range, color, start, end: start + m[0].length })
	}
	return out
}

/** An axis at two revisions */
interface AxisMove {
	before: RankMap<string>
	after: RankMap<string>
	/** Size of the axis with every possible line */
	max: number
}

/** New ranks of a range's ends; a deleted end shrinks to the nearest line left. Null: none is */
function movedEnds(m: AxisMove, a: number, b: number): [number, number] | null {
	const moved = (rank: number) => movedRank(m.before, m.after, rank, m.max)
	const step = a <= b ? 1 : -1
	let from = a
	while (from !== b && moved(from) < 0) from += step
	let to = b
	while (to !== from && moved(to) < 0) to -= step
	const ends: [number, number] = [moved(from), moved(to)]
	return ends[0] < 0 || ends[1] < 0 ? null : ends
}

/** The reference `m` matched, rewritten; null when it stays as it was typed */
function rebaseRef(m: RegExpExecArray, before: CodecCtx, after: CodecCtx): string | null {
	const sheet = m[1] === undefined ? before.sheetId : findSheet(before, unquoteSheetName(m[1]))
	const old = sheet && before.axes.get(sheet)
	if (!old) return null
	const now = after.axes.get(sheet)
	if (!now) return '#REF!'
	const rows: AxisMove = { before: old.rows, after: now.rows, max: MAX_ROWS }
	const cols: AxisMove = { before: old.cols, after: now.cols, max: MAX_COLS }
	const pre = m[1] === undefined ? '' : `${m[1]}!`
	const abs = (s: string) => (s.startsWith('$') ? '$' : '')

	if (m[2] !== undefined) {
		const a = parseCellA1(m[2])
		const b = m[3] === undefined ? a : parseCellA1(m[3])
		if (!a || !b) return null
		const r = movedEnds(rows, a.row, b.row)
		const c = movedEnds(cols, a.col, b.col)
		if (!r || !c) return '#REF!'
		if (r[0] === a.row && r[1] === b.row && c[0] === a.col && c[1] === b.col) return null
		const from = formatCellA1({ ...a, row: r[0], col: c[0] })
		const to = formatCellA1({ ...b, row: r[1], col: c[1] })
		return pre + (m[3] === undefined ? from : `${from}:${to}`)
	}
	const whole = m[4] !== undefined
	const [x, y] = (whole ? [m[4], m[5]] : [m[6], m[7]]) as [string, string]
	const rank = (s: string) =>
		whole ? lettersToCol(s.replace('$', '')) : Number(s.replace('$', '')) - 1
	const [a, b] = [rank(x), rank(y)]
	if (a < 0 || b < 0) return null
	const ends = movedEnds(whole ? cols : rows, a, b)
	if (!ends) return '#REF!'
	if (ends[0] === a && ends[1] === b) return null
	const line = (n: number) => (whole ? colToLetters(n) : String(n + 1))
	return `${pre}${abs(x)}${line(ends[0])}:${abs(y)}${line(ends[1])}`
}

// What no reference can start inside of: a quoted sheet name, an identifier or a number
const WORD = /'(?:[^']|'')*(?:'|$)|[\p{L}\p{N}_.\\$!]+/uy

/**
 * A formula text whose references keep pointing at the same rows and columns when the axes change
 * from `before` to `after`; `at` maps an offset in the old text to one in the new. The text may be
 * incomplete. A deleted range end moves to the nearest line left in the range; a reference with
 * nothing left is `#REF!`. A rank past the old end follows `movedRank`: rows appended at the end
 * change nothing, and the last possible rank stays as it is.
 * A sheet renamed while its name is in the open text is not followed; rewrite the prefix from
 * `after.sheets` if that turns up.
 */
export function rebaseRefs(
	text: string,
	before: CodecCtx,
	after: CodecCtx
): { text: string; at(offset: number): number } {
	const edits: (Span & { ref: string })[] = []
	for (let i = 1; text.startsWith('=') && i < text.length; ) {
		if (text[i] === '"') {
			const close = text.indexOf('"', i + 1)
			if (close < 0) break
			i = close + 1
			continue
		}
		A1_REF.lastIndex = i
		const m = A1_REF.exec(text)
		if (m) {
			const ref = rebaseRef(m, before, after)
			if (ref !== null) edits.push({ start: i, end: i + m[0].length, ref })
			i += m[0].length
			continue
		}
		WORD.lastIndex = i
		i += WORD.exec(text)?.[0].length ?? 1
	}
	let out = ''
	let done = 0
	for (const e of edits) {
		out += text.slice(done, e.start) + e.ref
		done = e.end
	}
	return {
		text: out + text.slice(done),
		at: (offset) => {
			let shift = 0
			for (const e of edits) {
				if (offset <= e.start) break
				if (offset < e.end) return shift + Math.min(offset, e.start + e.ref.length)
				shift += e.ref.length - (e.end - e.start)
			}
			return offset + shift
		}
	}
}

/** The part of an open edit that names cells by rank */
export interface EditText {
	text: string
	/** Text the edit started from: unchanged → no write */
	orig: string
	caret: number
	span?: Span
	/** What the ranks in `text` and `orig` refer to */
	ctx: CodecCtx
}

/** No sheet, row or column was added, removed or moved between the two */
export const sameAxes = (a: CodecCtx, b: CodecCtx): boolean =>
	a.axes.size === b.axes.size &&
	[...a.axes].every(([id, ax]) => {
		const n = b.axes.get(id)
		return n?.rows === ax.rows && n.cols === ax.cols
	})

/** `e` brought up to date with the workbook (`now`); `e` itself when no axis or sheet changed */
export function syncEdit<E extends EditText>(e: E, now: CodecCtx): E {
	if (sameAxes(e.ctx, now)) return e
	const { text, at } = rebaseRefs(e.text, e.ctx, now)
	return {
		...e,
		text,
		// rebased too, or an edit nobody touched would count as changed
		orig: rebaseRefs(e.orig, e.ctx, now).text,
		caret: at(e.caret),
		span: e.span && { start: at(e.span.start), end: at(e.span.end) },
		ctx: now
	}
}

// vim: ts=4
