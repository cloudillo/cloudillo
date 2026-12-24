// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Embed nav grammar, identical to the old app's: `range:<sheetId>!<r0>:<c0>:<r1>:<c1>` (ids) or
// `name:<NameId>`.

import {
	isValidColId,
	isValidNameId,
	isValidRowId,
	isValidSheetId,
	type NameId,
	type SheetId
} from '../model/ids'
import type { IdRange } from '../model/range'

export type EmbedNav = { sheetId: SheetId; range: IdRange } | { nameId: NameId }

/** Null for anything that is not a well-formed `range:` or `name:` nav */
export function parseNav(nav: string): EmbedNav | null {
	const colon = nav.indexOf(':')
	const kind = nav.slice(0, colon)
	const value = nav.slice(colon + 1)
	if (colon < 0) return null
	if (kind === 'name') return isValidNameId(value) ? { nameId: value } : null
	if (kind !== 'range') return null
	const bang = value.indexOf('!')
	const sheetId = value.slice(0, bang)
	const [r0 = '', c0 = '', r1 = '', c1 = '', ...rest] = value.slice(bang + 1).split(':')
	if (
		bang < 0 ||
		rest.length > 0 ||
		!isValidSheetId(sheetId) ||
		!isValidRowId(r0) ||
		!isValidColId(c0) ||
		!isValidRowId(r1) ||
		!isValidColId(c1)
	)
		return null
	return { sheetId, range: { sheet: sheetId, r0, c0, r1, c1 } }
}

export function formatNav(nav: EmbedNav): string {
	if ('nameId' in nav) return `name:${nav.nameId}`
	const { range: r } = nav
	return `range:${nav.sheetId}!${r.r0}:${r.c0}:${r.r1}:${r.c1}`
}

// vim: ts=4
