// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { RankRange } from './range'

/** A1 cell reference in ranks (0-based) */
export interface CellA1 {
	row: number
	col: number
	absRow?: boolean
	absCol?: boolean
}

/** 0 → 'A', 25 → 'Z', 26 → 'AA' */
export function colToLetters(col: number): string {
	let s = ''
	for (let n = col + 1; n > 0; n = Math.floor((n - 1) / 26)) {
		s = String.fromCharCode(65 + ((n - 1) % 26)) + s
	}
	return s
}

/** 'A' → 0, 'aa' → 26; -1 when not letters */
export function lettersToCol(letters: string): number {
	if (!/^[A-Za-z]+$/.test(letters)) return -1
	let n = 0
	for (const ch of letters.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64
	return n - 1
}

export function formatCellA1(ref: CellA1): string {
	return `${ref.absCol ? '$' : ''}${colToLetters(ref.col)}${ref.absRow ? '$' : ''}${ref.row + 1}`
}

/** '$B$2' → { row: 1, col: 1, absRow: true, absCol: true }; null when not a cell reference */
export function parseCellA1(s: string): Required<CellA1> | null {
	const m = /^(\$?)([A-Za-z]{1,3})(\$?)([1-9][0-9]*)$/.exec(s)
	if (!m) return null
	return { row: Number(m[4]) - 1, col: lettersToCol(m[2]), absRow: !!m[3], absCol: !!m[1] }
}

/** 'A1:B2' ('A1' for a single cell), optionally prefixed with a quoted sheet name */
export function formatRangeA1(range: RankRange, sheetName?: string): string {
	const a = formatCellA1({ row: range.r0, col: range.c0 })
	const b = formatCellA1({ row: range.r1, col: range.c1 })
	const ref = a === b ? a : `${a}:${b}`
	return sheetName === undefined ? ref : `${quoteSheetName(sheetName)}!${ref}`
}

/** Quote a sheet name for a formula when it is not a plain identifier or looks like a reference */
export function quoteSheetName(name: string): string {
	const plain =
		/^[A-Za-z_][A-Za-z0-9_.]*$/.test(name) &&
		!/^[A-Za-z]{1,3}[0-9]+$/.test(name) &&
		!/^[Rr][0-9]*[Cc][0-9]*$/.test(name) &&
		!/^(TRUE|FALSE)$/i.test(name)
	return plain ? name : `'${name.replace(/'/g, "''")}'`
}

/** Inverse of `quoteSheetName` */
export function unquoteSheetName(s: string): string {
	return s.length >= 2 && s.startsWith("'") && s.endsWith("'")
		? s.slice(1, -1).replace(/''/g, "'")
		: s
}

/** Whether one of `items` has `name` already (sheet names ignore case) */
export function nameTaken(name: string, items: readonly { name: string }[]): boolean {
	return items.some((p) => p.name.toLowerCase() === name.toLowerCase())
}

/** `name`, numbered when one of `items` has it already */
export function uniqueName(name: string, items: readonly { name: string }[]): string {
	let out = name || 'Sheet'
	for (let i = 2; nameTaken(out, items); i++) out = `${name || 'Sheet'} (${i})`
	return out
}
