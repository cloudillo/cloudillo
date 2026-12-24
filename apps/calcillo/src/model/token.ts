// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Formula reference tokens. A range is two tokens joined by a literal `:`
// in the text; the second end inherits the first one's sheet — assembling ranges is the engine
// lexer's job, this module handles single tokens.

import type { ColId, NameId, RowId, SheetId } from './ids'
import { isValidColId, isValidNameId, isValidRowId, isValidSheetId } from './ids'

export const TOKEN_OPEN = '⟦'
export const TOKEN_CLOSE = '⟧'

export type RefToken =
	| { kind: 'cell'; sheet?: SheetId; row: RowId; col: ColId; absRow: boolean; absCol: boolean }
	| { kind: 'row'; sheet?: SheetId; row: RowId; abs: boolean } // one end of a whole-row range
	| { kind: 'col'; sheet?: SheetId; col: ColId; abs: boolean } // one end of a whole-col range
	| { kind: 'name'; name: NameId }
	| { kind: 'text'; text: string } // preserved unparseable reference → #REF!

// `⟦x:…⟧` payload escaping: `\` → `\\`, `⟧` → `\⟧`
const escapeText = (s: string) => s.replace(/[\\⟧]/g, '\\$&')
const unescapeText = (s: string) => s.replace(/\\(.)/gsu, '$1')

export function formatRefToken(t: RefToken): string {
	const s = 'sheet' in t && t.sheet ? `s:${t.sheet},` : ''
	let body: string
	switch (t.kind) {
		case 'cell':
			body = `${s}${t.absRow ? 'R' : 'r'}:${t.row},${t.absCol ? 'C' : 'c'}:${t.col}`
			break
		case 'row':
			body = `${s}${t.abs ? 'R' : 'r'}:${t.row}`
			break
		case 'col':
			body = `${s}${t.abs ? 'C' : 'c'}:${t.col}`
			break
		case 'name':
			body = `n:${t.name}`
			break
		case 'text':
			body = `x:${escapeText(t.text)}`
			break
	}
	return TOKEN_OPEN + body + TOKEN_CLOSE
}

/** Parse one complete `⟦…⟧` token; null when malformed */
export function parseRefToken(raw: string): RefToken | null {
	if (!raw.startsWith(TOKEN_OPEN) || !raw.endsWith(TOKEN_CLOSE)) return null
	const body = raw.slice(1, -1)
	if (body.startsWith('x:')) return { kind: 'text', text: unescapeText(body.slice(2)) }
	if (body.startsWith('n:')) {
		const name = body.slice(2)
		return isValidNameId(name) ? { kind: 'name', name } : null
	}

	const parts = body.split(',')
	let sheet: SheetId | undefined
	if (parts[0]?.startsWith('s:')) {
		const id = parts.shift()?.slice(2) ?? ''
		if (!isValidSheetId(id)) return null
		sheet = id
	}
	const withSheet = <T extends object>(t: T) => (sheet ? { ...t, sheet } : t)

	const [a, b] = parts
	if (parts.length === 2 && a && b && /^[rR]:/.test(a) && /^[cC]:/.test(b)) {
		const row = a.slice(2)
		const col = b.slice(2)
		if (!isValidRowId(row) || !isValidColId(col)) return null
		return withSheet({
			kind: 'cell' as const,
			row,
			col,
			absRow: a[0] === 'R',
			absCol: b[0] === 'C'
		})
	}
	if (parts.length === 1 && a) {
		const id = a.slice(2)
		if (/^[rR]:/.test(a) && isValidRowId(id))
			return withSheet({ kind: 'row' as const, row: id, abs: a[0] === 'R' })
		if (/^[cC]:/.test(a) && isValidColId(id))
			return withSheet({ kind: 'col' as const, col: id, abs: a[0] === 'C' })
	}
	return null
}
