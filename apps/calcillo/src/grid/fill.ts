// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Fill handle: drag extends the selection along one axis; each line
// continues a linear series when it has 2+ numeric seeds, else repeats its seeds with
// formulas re-anchored by `offsetRefs`. Double-click fills down to the end of the adjacent
// data column.

import { getSheet, getWorkbook, readLink, resolveStyle } from '../crdt/doc'
import { pasteBlock } from '../crdt/mutations'
import { tailCtx } from '../io/clipboard'
import type { CellInput } from '../model/cell'
import { cellKey, type SheetId } from '../model/ids'
import type { RankRange } from '../model/range'
import type { Hyperlink } from '../model/records'
import type { Style } from '../model/style'
import type { SheetSession } from '../session/session'
import { userStep } from '../session/user-step'
import type { Selection } from './selection'

/** `src` extended toward (r, c) along the axis the pointer left it furthest; `src` inside */
export function fillTarget(src: RankRange, r: number, c: number): RankRange {
	const down = r - src.r1
	const up = src.r0 - r
	const right = c - src.c1
	const left = src.c0 - c
	const v = Math.max(down, up)
	const h = Math.max(right, left)
	if (v <= 0 && h <= 0) return src
	if (v >= h) return down > 0 ? { ...src, r1: r } : { ...src, r0: r }
	return right > 0 ? { ...src, c1: c } : { ...src, c0: c }
}

export interface FillSeed {
	input?: CellInput
	style?: Style | null
	link?: Hyperlink
}

/** A filled cell; a formula still has to be shifted by (dr, dc) from its seed */
export interface FillOut {
	input: CellInput | null
	style: Style | null
	link: Hyperlink | null
	dr: number
	dc: number
}

const mod = (a: number, n: number) => ((a % n) + n) % n

/**
 * A linear series' value at offset `k`, rounded to 15 significant digits of its largest number, so
 * 0.2, 0.3 → 0.4 rather than 0.4000000000000001
 */
function seriesValue(s: { first: number; last: number; step: number }, k: number): number {
	const v = s.first + s.step * k
	const max = Math.max(Math.abs(s.first), Math.abs(s.last), Math.abs(v)) || 1
	const digits = Math.min(100, Math.max(0, 14 - Math.floor(Math.log10(max))))
	return Number(v.toFixed(digits)) + 0 // no -0
}

/** The cells `target \ src` gets (`target` from `fillTarget`), row-major from `at` */
export function planFill(
	src: RankRange,
	target: RankRange,
	seed: (r: number, c: number) => FillSeed
): { at: { r: number; c: number }; cells: FillOut[][] } | null {
	const vertical = target.r0 !== src.r0 || target.r1 !== src.r1
	if (!vertical && target.c0 === src.c0 && target.c1 === src.c1) return null
	const ext: RankRange = vertical
		? target.r1 > src.r1
			? { ...src, r0: src.r1 + 1, r1: target.r1 }
			: { ...src, r0: target.r0, r1: src.r0 - 1 }
		: target.c1 > src.c1
			? { ...src, c0: src.c1 + 1, c1: target.c1 }
			: { ...src, c0: target.c0, c1: src.c0 - 1 }
	const n = vertical ? src.r1 - src.r0 + 1 : src.c1 - src.c0 + 1
	// per line (a column when filling vertically): series step, or null to repeat
	const steps = new Map<number, { first: number; last: number; step: number } | null>()
	const lineStep = (line: number) => {
		if (steps.has(line)) return steps.get(line) ?? null
		const nums: number[] = []
		for (let k = 0; k < n; k++) {
			const s = vertical ? seed(src.r0 + k, line) : seed(line, src.c0 + k)
			const v = s.input && 'v' in s.input && s.input.t !== 'b' ? s.input.v : undefined
			if (typeof v !== 'number') break
			nums.push(v)
		}
		const first = nums[0] ?? 0
		const last = nums[n - 1] ?? 0
		const out =
			n >= 2 && nums.length === n ? { first, last, step: (last - first) / (n - 1) } : null
		steps.set(line, out)
		return out
	}
	const cells: FillOut[][] = []
	for (let r = ext.r0; r <= ext.r1; r++) {
		const row: FillOut[] = []
		for (let c = ext.c0; c <= ext.c1; c++) {
			const line = vertical ? c : r
			const k = vertical ? r - src.r0 : c - src.c0 // offset along the fill from the src start
			const idx = mod(k, n)
			const sr = vertical ? src.r0 + idx : r
			const sc = vertical ? c : src.c0 + idx
			const s = seed(sr, sc)
			const series = lineStep(line)
			const input: CellInput | null = series
				? {
						v: seriesValue(series, k),
						...(s.input && 't' in s.input && s.input.t === 'd'
							? { t: 'd' as const }
							: {})
					}
				: (s.input ?? null)
			row.push({
				input,
				style: s.style ?? null,
				link: s.link ?? null,
				dr: r - sr,
				dc: c - sc
			})
		}
		cells.push(row)
	}
	return { at: { r: ext.r0, c: ext.c0 }, cells }
}

/** Last row a double-click fill reaches: the adjacent (left, else right) column's data run */
export function fillDownEnd(
	src: RankRange,
	isEmpty: (r: number, c: number) => boolean,
	rows: number
): number | null {
	for (const col of [src.c0 - 1, src.c1 + 1]) {
		if (col < 0 || isEmpty(src.r1 + 1, col)) continue
		let r = src.r1 + 1
		while (r + 1 < rows && !isEmpty(r + 1, col)) r++
		return r
	}
	return null
}

/** Write the fill of `src` into `target` (one undo step) */
export function applyFill(
	session: SheetSession,
	sheetId: SheetId,
	sel: Selection,
	src: RankRange,
	target: RankRange
): void {
	const axis = session.axis(sheetId)
	const sheet = getSheet(session.yDoc, sheetId)
	if (!axis || !sheet) return
	// a whole line reaches into the virtual tail: only its real part is filled
	const across = (g: RankRange): RankRange =>
		target.r0 !== src.r0 || target.r1 !== src.r1
			? { ...g, c1: Math.min(g.c1, axis.cols.length - 1) }
			: { ...g, r1: Math.min(g.r1, axis.rows.length - 1) }
	const [from, to] = [across(src), across(target)]
	if (from.r1 < from.r0 || from.c1 < from.c0) return
	const reg = getWorkbook(session.yDoc).styleReg
	const plan = planFill(from, to, (r, c) => {
		const row = axis.rows.idAt(r)
		const col = axis.cols.idAt(c)
		if (!row || !col) return {}
		const style = resolveStyle(reg, sheet, row, col)
		return {
			input: session.input(sheetId, row, col),
			style: Object.keys(style).length ? style : null,
			link: readLink(sheet, cellKey(row, col))
		}
	})
	if (!plan) return
	const tc = tailCtx(session.yDoc, sheetId)
	// a blank fill only clears, and past the last line there is nothing to clear
	if (plan.cells.some((line) => line.some((o) => o.input || o.style || o.link))) {
		tc.idAt('rows', to.r1)
		tc.idAt('cols', to.c1)
	}
	const block = plan.cells.map((line) =>
		line.map((o) => ({
			input: o.input && 'f' in o.input ? { f: tc.shift(o.input.f, o.dr, o.dc) } : o.input,
			style: o.style ?? {},
			link: o.link
		}))
	)
	userStep(session, sheetId, sel, () => {
		pasteBlock(session.yDoc, sheetId, plan.at, block, {
			extend: tc.commit(),
			replaceMerges: true,
			// whole columns: spare rows would leave their end unfilled
			noSpares: plan.at.r === 0 && plan.cells.length >= axis.rows.length
		})
	})
}

// vim: ts=4
