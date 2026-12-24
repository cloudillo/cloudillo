// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Embed modes: resolve the host's nav to a range, measure it, build the view report.
// Read-only against the document: never creates sheets or materializes ids.

import { type EmbedViewReportPayload, MAX_NATURAL } from '@cloudillo/core'
import type { TFunction } from 'i18next'

import { eachCell, getSheet, readNames } from '../crdt/doc'
import { openEnds, type SheetRange, toIdRange } from '../grid/sheet-range'
import type { SheetGeometry } from '../layout/cells'
import { sheetGeometry } from '../layout/sheet-geometry'
import { formatRangeA1 } from '../model/a1'
import { END_COL, END_ROW, type NameId, type SheetId } from '../model/ids'
import { type IdRange, normalizeRange, type RankRange, rankIn, rankRangeToId } from '../model/range'
import type { SheetSession } from '../session/session'
import { formatNav, parseNav } from './nav'

export interface EmbedTarget {
	range: IdRange
	/** Named range id, for `name:` navs */
	nameId?: NameId
	name?: string
}

/** Current rank range of an id range; null when its sheet or an end id is gone */
export function rankOf(session: SheetSession, r: IdRange): RankRange | null {
	return rankIn(session.axis(r.sheet), r)
}

/** Bounding box of a sheet's non-empty cells (A1 when empty); null when nothing is materialized */
export function usedRange(session: SheetSession, sheetId: SheetId): IdRange | null {
	const ax = session.axis(sheetId)
	const sheet = getSheet(session.yDoc, sheetId)
	if (!ax || !sheet) return null
	let r1 = 0
	let c1 = 0
	for (const [rowId, colId] of eachCell(sheet)) {
		const r = ax.rows.rankOf(rowId)
		const c = ax.cols.rankOf(colId)
		if (r < 0 || c < 0) continue
		r1 = Math.max(r1, r)
		c1 = Math.max(c1, c)
	}
	return rankRangeToId(sheetId, { r0: 0, c0: 0, r1, c1 }, ax.rows, ax.cols)
}

/** What to render of a range: one that runs to the end of the sheet stops at the last used cell */
export function shownRange(session: SheetSession, range: IdRange): IdRange {
	const openRows = range.r1 === END_ROW
	const openCols = range.c1 === END_COL
	if (!openRows && !openCols) return range
	const ax = session.axis(range.sheet)
	const rank = rankOf(session, range)
	const usedIds = usedRange(session, range.sheet)
	const used = usedIds && rankOf(session, usedIds)
	if (!ax || !rank || !used) return range
	if (openRows) rank.r1 = Math.max(rank.r0, used.r1)
	if (openCols) rank.c1 = Math.max(rank.c0, used.c1)
	return rankRangeToId(range.sheet, rank, ax.rows, ax.cols) ?? range
}

/** `navTarget` with the range to render (`shownRange`) */
export function resolveEmbedNav(
	session: SheetSession,
	nav: string | undefined
): EmbedTarget | null {
	const target = navTarget(session, nav)
	return target && { ...target, range: shownRange(session, target.range) }
}

/**
 * Resolve an embed nav (`name:<id>`, `range:…`, or none ⇒ used range of the first sheet).
 * Null when the nav is unparsable or its name / sheet / boundary rows or columns are gone.
 */
export function navTarget(session: SheetSession, nav: string | undefined): EmbedTarget | null {
	if (!nav) {
		const first = session.sheetIds()[0]
		const range = first ? usedRange(session, first) : null
		return range && { range }
	}
	const p = parseNav(nav)
	if (!p) return null
	if ('nameId' in p) {
		const nr = readNames(session.yDoc).get(p.nameId)
		if (!nr) return null
		const range: IdRange = { sheet: nr.sheetId, r0: nr.r0, c0: nr.c0, r1: nr.r1, c1: nr.c1 }
		return rankOf(session, range) ? { range, nameId: p.nameId, name: nr.name } : null
	}
	return rankOf(session, p.range) ? { range: p.range } : null
}

/** Pixel size of a range at 100% zoom (hidden rows/columns are 0) */
export function naturalSize(geom: SheetGeometry, r: RankRange): { w: number; h: number } {
	return {
		w: Math.min(geom.cols.offsetOf(r.c1 + 1) - geom.cols.offsetOf(r.c0), MAX_NATURAL),
		h: Math.min(geom.rows.offsetOf(r.r1 + 1) - geom.rows.offsetOf(r.r0), MAX_NATURAL)
	}
}

/**
 * The part of `rank` inside its `naturalSize` box, to paint: a sheet can have far more rows than
 * the capped canvas shows
 */
export function paintedRank(
	geom: SheetGeometry,
	rank: RankRange,
	{ w, h }: { w: number; h: number }
): RankRange {
	return {
		...rank,
		r1: Math.min(rank.r1, geom.rows.rankAt(geom.rows.offsetOf(rank.r0) + h)),
		c1: Math.min(rank.c1, geom.cols.rankAt(geom.cols.offsetOf(rank.c0) + w))
	}
}

export function buildEmbedReport(
	t: TFunction,
	session: SheetSession,
	nav: string | undefined,
	target: EmbedTarget,
	missing: boolean
): EmbedViewReportPayload | null {
	const rank = rankOf(session, shownRange(session, target.range))
	const geom = rank && sheetGeometry(session, target.range.sheet)
	if (!rank || !geom) return null
	const a1 = formatRangeA1(rank)
	return {
		kind: 'fixed',
		nav,
		viewId: target.nameId,
		named: !!target.nameId,
		natural: naturalSize(geom, rank),
		title: target.name ?? a1,
		a11yLabel: target.name
			? t('Spreadsheet range "{{name}}" ({{range}})', { name: target.name, range: a1 })
			: t('Spreadsheet range {{range}}', { range: a1 }),
		...(missing ? { missing: true } : {})
	}
}

const sameRange = (a: RankRange, b: RankRange) =>
	a.r0 === b.r0 && a.c0 === b.c0 && a.r1 === b.r1 && a.c1 === b.c1

/** The first name whose range is exactly `sel`, or null */
export function nameAt(session: SheetSession, sel: SheetRange): NameId | null {
	const g = normalizeRange(sel.range)
	for (const [id, nr] of readNames(session.yDoc)) {
		if (nr.sheetId !== sel.sheetId) continue
		const r = rankOf(session, { sheet: nr.sheetId, r0: nr.r0, c0: nr.c0, r1: nr.r1, c1: nr.c1 })
		if (r && sameRange(r, g)) return id
	}
	return null
}

/**
 * Pick-view report of the live selection: by name while it sits exactly on `picked`'s range,
 * else by id range. Null when the selection starts in the virtual tail (no ids to anchor to).
 */
export function buildPickReport(
	t: TFunction,
	session: SheetSession,
	sel: SheetRange,
	picked: NameId | null
): EmbedViewReportPayload | null {
	const open = openEnds(session, sel)
	const range = toIdRange(session, open)
	if (!range) return null
	const named = picked ? navTarget(session, formatNav({ nameId: picked })) : null
	const namedRank = named?.range.sheet === sel.sheetId ? rankOf(session, named.range) : null
	const target =
		named && namedRank && sameRange(namedRank, normalizeRange(open.range)) ? named : { range }
	const nav = target.nameId
		? formatNav({ nameId: target.nameId })
		: formatNav({ sheetId: sel.sheetId, range })
	return buildEmbedReport(t, session, nav, target, false)
}

// vim: ts=4
