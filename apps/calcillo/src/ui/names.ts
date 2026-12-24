// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Named-range helpers for the UI: Excel-compatible name validation, A1 range text ⇄ ids, and
// name-box resolution. The crdt mutations take what these return (already validated).

import type { TFunction } from 'i18next'
import type * as Y from 'yjs'

import { getSheet, getWorkbook, readNames } from '../crdt/doc'
import { findNameId as findNameIn } from '../engine/deps'
import type { SheetRange } from '../grid/sheet-range'
import { formatRangeA1, parseCellA1, unquoteSheetName } from '../model/a1'
import type { NameId, SheetId } from '../model/ids'
import { rankIn } from '../model/range'
import type { NamedRange } from '../model/records'
import type { SheetSession } from '../session/session'

export type NameError = 'empty' | 'syntax' | 'reference' | 'taken'

// Same identifier the formula lexer reads as a name (engine/lexer.ts IDENT)
const IDENT = /^[\p{L}_\\][\p{L}\p{N}_.]*$/u
// R1C1-looking: R, C, R1, C1, RC, R1C1 (Excel rejects these as names)
const R1C1 = /^(?:[Rr]\d*[Cc]?\d*|[Cc]\d*)$/

/** Null when `name` (trimmed) is a valid, unused name; `exceptId` is the name being renamed */
export function checkName(yDoc: Y.Doc, name: string, exceptId?: NameId): NameError | null {
	const n = name.trim()
	if (!n) return 'empty'
	if (!IDENT.test(n) || /^(TRUE|FALSE)$/i.test(n)) return 'syntax'
	if (parseCellA1(n) || R1C1.test(n)) return 'reference'
	return findNameId(yDoc, n, exceptId) ? 'taken' : null
}

export function nameErrorText(t: TFunction, err: NameError): string {
	switch (err) {
		case 'empty':
			return t('Name must not be empty')
		case 'syntax':
			return t('A name starts with a letter or underscore and has no spaces or symbols')
		case 'reference':
			return t('A name must not look like a cell reference')
		case 'taken':
			return t('A named range with this name already exists')
	}
}

/** `findNameId` of the engine on typed text (trimmed) */
export function findNameId(yDoc: Y.Doc, name: string, exceptId?: NameId): NameId | undefined {
	return findNameIn(readNames(yDoc), name.trim(), exceptId)
}

/** `A1`, `A1:B2`, `Sheet2!A1:B2`, `'My sheet'!A1`; sheet-less text is on `sheetId` */
export function parseRangeText(
	session: SheetSession,
	text: string,
	sheetId: SheetId
): SheetRange | null {
	const s = text.trim()
	const bang = s.lastIndexOf('!')
	let sheet: SheetId | undefined = sheetId
	if (bang >= 0) {
		const want = unquoteSheetName(s.slice(0, bang)).toLowerCase()
		sheet = session
			.sheetIds()
			.find((id) => getSheet(session.yDoc, id)?.name.toLowerCase() === want)
	}
	const [a, b, extra] = s.slice(bang + 1).split(':')
	const p = parseCellA1(a)
	const q = b === undefined ? p : parseCellA1(b)
	if (!sheet || !p || !q || extra !== undefined) return null
	return {
		sheetId: sheet,
		range: {
			r0: Math.min(p.row, q.row),
			c0: Math.min(p.col, q.col),
			r1: Math.max(p.row, q.row),
			c1: Math.max(p.col, q.col)
		}
	}
}

/** Current rank range of a name; null when its sheet or an end id is gone */
export function nameRange(session: SheetSession, nr: NamedRange): SheetRange | null {
	const range = rankIn(session.axis(nr.sheetId), { sheet: nr.sheetId, ...nr })
	return range ? { sheetId: nr.sheetId, range } : null
}

/** `Sheet1!A1:B2`; null when broken */
export function nameRangeText(session: SheetSession, nr: NamedRange): string | null {
	const r = nameRange(session, nr)
	const sheet = r && getSheet(session.yDoc, r.sheetId)
	return r && sheet ? formatRangeA1(r.range, sheet.name) : null
}

/** Name-box text: a defined name, else A1 range text */
export function resolveNameBox(
	session: SheetSession,
	text: string,
	sheetId: SheetId
): SheetRange | null {
	const id = findNameId(session.yDoc, text)
	const nr = id && getWorkbook(session.yDoc).names.get(id)
	return nr ? nameRange(session, nr) : parseRangeText(session, text, sheetId)
}

// vim: ts=4
