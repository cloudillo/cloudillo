// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Delete-only repair. Repair deletes entries or shrinks merges / moves the
// frozen pane to a surviving id, and is idempotent, so every client may run it. It never rewrites
// formulas or names: the delete itself (`crdt/mutations`) has moved their range ends to
// surviving ids before. What a concurrent edit still leaves dangling is dropped here (rules) or
// reads as broken (`#REF!`) at evaluation time (formulas, names). The one exception: the copies of
// a conditional format that concurrent deletes left behind become one rule again (`joinCopies`).

import * as Y from 'yjs'

import { MergeIndex } from '../layout/merges'
import { edgeRank, RankMap } from '../model/axis'
import { isCellInput } from '../model/cell'
import {
	type CellKey,
	type ColId,
	cellKey,
	type RowId,
	type SheetId,
	splitCellKey
} from '../model/ids'
import { type IdRange, idRangeToRank, type RankRange } from '../model/range'
import {
	type CondFormatRule,
	isReadableRule,
	type MergeInfo,
	type ValidationRule
} from '../model/records'
import {
	eachCell,
	getSheet,
	getWorkbook,
	MAP_FIELDS,
	readMerges,
	readNames,
	type Sheet
} from './doc'
import { REPAIR_ORIGIN } from './origins'

type Axis = 'row' | 'col'

/**
 * `rankOf` for what needs a real line: -1 also for the ids of the first and the last possible one
 * (`START_ROW`, `END_ROW`, …)
 */
export function liveRank<Id extends string>(map: RankMap<Id>, id: Id): number {
	return edgeRank(id) < 0 ? map.rankOf(id) : -1
}

/** Rank rectangle of a merge, or null when a corner is gone or at the end of the sheet */
export function mergeRankRange(
	m: MergeInfo,
	rows: RankMap<string>,
	cols: RankMap<string>
): RankRange | null {
	const r0 = liveRank(rows, m.startRow)
	const r1 = liveRank(rows, m.endRow)
	const c0 = liveRank(cols, m.startCol)
	const c1 = liveRank(cols, m.endCol)
	if (r0 < 0 || r1 < 0 || c0 < 0 || c1 < 0) return null
	return { r0, c0, r1, c1 }
}

/**
 * Repair after `deleted` ids were removed from one axis, inside the mutation's transaction.
 * `prevOrder` is the axis snapshot taken *before* the delete (merges and frozen need it).
 */
export function repairAfterDelete(
	sheet: Sheet,
	axis: Axis,
	deleted: readonly string[],
	prevOrder: readonly string[]
): void {
	const gone = new Set(deleted)
	const prev = new RankMap(prevOrder)
	repairMerges(sheet, axis, gone, prevOrder, prev)

	// frozen: move to the nearest surviving earlier id, or unfreeze
	const fKey = axis === 'row' ? 'rowId' : 'colId'
	const frozen = sheet.frozen.get(fKey)
	if (frozen && gone.has(frozen)) {
		let rank = prev.rankOf(frozen) - 1
		while (rank >= 0 && gone.has(prevOrder[rank])) rank--
		if (rank >= 0) sheet.frozen.set(fKey, prevOrder[rank])
		else sheet.frozen.delete(fKey)
	}

	// Scans the whole sheet on every structural delete (O(entries)). Sweep only the deleted ids'
	// entries if very large sheets make deletes slow.
	sweepSheet(sheet)
}

/**
 * Merges whose start or end on `axis` was deleted shrink to the surviving part of their
 * range (re-keyed when the top-left changes) or are dropped when nothing or 1×1 survives.
 * Interior-only deletions need no write: the span shrinks with the live axis.
 */
function repairMerges(
	sheet: Sheet,
	axis: Axis,
	gone: Set<string>,
	prevOrder: readonly string[],
	prev: RankMap<string>
): void {
	for (const [key, m] of readMerges(sheet)) {
		const startId = axis === 'row' ? m.startRow : m.startCol
		const endId = axis === 'row' ? m.endRow : m.endCol
		if (!gone.has(startId) && !gone.has(endId)) continue

		const s = prev.rankOf(startId)
		const e = prev.rankOf(endId)
		const survivors =
			s < 0 || e < 0 || s > e ? [] : prevOrder.slice(s, e + 1).filter((id) => !gone.has(id))
		const crossOne = axis === 'row' ? m.startCol === m.endCol : m.startRow === m.endRow
		if (survivors.length === 0 || (survivors.length === 1 && crossOne)) {
			sheet.merges.delete(key)
			continue
		}

		const first = survivors[0]
		const last = survivors[survivors.length - 1]
		const repaired = (
			axis === 'row'
				? { ...m, startRow: first, endRow: last }
				: { ...m, startCol: first, endCol: last }
		) as MergeInfo
		const newKey = cellKey(repaired.startRow, repaired.startCol)
		if (newKey === key) {
			// update in place: a delete+add pair widens the window for a concurrent write to be lost
			sheet.merges.set(key, repaired)
			continue
		}
		sheet.merges.delete(key)
		// never swallow an unrelated merge already anchored at newKey (only from corrupt overlaps)
		if (!sheet.merges.has(newKey)) sheet.merges.set(newKey, repaired)
	}
}

function deleteKeys(
	map: { keys(): IterableIterator<string>; delete(key: string): void },
	dead: (key: string) => boolean
): void {
	for (const key of Array.from(map.keys())) {
		if (dead(key)) map.delete(key)
	}
}

/** Delete array entries matching `dead` (evaluated in index order), deleting in reverse */
function deleteItems<T>(arr: Y.Array<T>, dead: (item: T) => boolean): void {
	const flags = arr.toArray().map(dead)
	for (let i = flags.length - 1; i >= 0; i--) {
		if (flags[i]) arr.delete(i, 1)
	}
}

/**
 * The merges to keep, by key: not dangling, inverted, 1×1 or mis-keyed, and of two overlapping
 * ones the one whose top-left key sorts first (`MergeIndex`). Reads only.
 */
export function validMerges(
	sheet: Sheet,
	rows: RankMap<RowId>,
	cols: RankMap<ColId>
): Map<string, RankRange> {
	const found = new Map<string, { m: MergeInfo; r: RankRange }>()
	for (const [key, m] of sheet.merges.entries()) {
		const r = m ? mergeRankRange(m, rows, cols) : null
		const bad =
			!r ||
			r.r0 > r.r1 ||
			r.c0 > r.c1 ||
			(r.r0 === r.r1 && r.c0 === r.c1) ||
			key !== cellKey(m.startRow, m.startCol)
		if (!bad) found.set(key, { m, r })
	}
	const index = new MergeIndex(
		Array.from(found.values(), (x) => x.m),
		rows,
		cols
	)
	const kept = new Map<string, RankRange>()
	for (const [key, { r }] of found) {
		const at = index.mergeAt(r.r0, r.c0)
		// top-left keys are unique here, so a merge with this corner is this one
		if (at?.r0 === r.r0 && at.c0 === r.c0) kept.set(key, r)
	}
	return kept
}

/**
 * One rule out of the `copies` that concurrent deletes made: each delete reinserted the rule with
 * only its own end moved, so after the merge every copy has a dead end, but another copy knows where
 * that end went. Each end comes from the first copy where it is live. Null when no copy has a live
 * start of the first range: the rule expressions count from there, so that copy gives all the rest
 */
function joinCopies(
	copies: readonly CondFormatRule[],
	rows: RankMap<RowId>,
	cols: RankMap<ColId>
): CondFormatRule | null {
	// on a real line, or at the start of the sheet
	const starts = <Id extends string>(map: RankMap<Id>, id: Id) =>
		map.rankOf(id) >= 0 && map.rankOf(id) < map.length
	const liveR0 = (g: IdRange) => starts(rows, g.r0)
	const liveC0 = (g: IdRange) => starts(cols, g.c0)
	const base = copies.find(({ ranges: [g] }) => liveR0(g) && liveC0(g))
	if (!base) return null
	const ranges = base.ranges.map((own, i): IdRange => {
		const from = (live: (g: IdRange) => boolean) =>
			copies.map((c) => c.ranges[i]).find(live) ?? own
		return {
			sheet: own.sheet,
			r0: i ? from(liveR0).r0 : own.r0,
			c0: i ? from(liveC0).c0 : own.c0,
			// the end of the sheet is live here
			r1: from((g) => rows.rankOf(g.r1) >= 0).r1,
			c1: from((g) => cols.rankOf(g.c1) >= 0).c1
		}
	})
	const inverted = (g: IdRange) =>
		rows.rankOf(g.r0) > rows.rankOf(g.r1) || cols.rankOf(g.c0) > cols.rankOf(g.c1)
	return ranges.some(inverted) ? null : { ...base, ranges }
}

/**
 * Delete every entry that points at an id missing from the live axes (concurrent delete +
 * edit), malformed cells and records, merges that are inverted or 1×1, and of two overlapping merges the one whose
 * top-left key sorts later.
 */
export function sweepSheet(sheet: Sheet): void {
	const rows = new RankMap<RowId>(sheet.rowOrder.toArray())
	const cols = new RankMap<ColId>(sheet.colOrder.toArray())
	const deadRow = (id: string) => liveRank(rows, id as RowId) < 0
	const deadCol = (id: string) => liveRank(cols, id as ColId) < 0
	const deadCell = (key: string) => {
		const { row, col } = splitCellKey(key as CellKey)
		return deadRow(row) || deadCol(col)
	}

	for (const [row, rowMap] of Array.from(sheet.cells.entries())) {
		if (deadRow(row) || !(rowMap instanceof Y.Map)) sheet.cells.delete(row)
		else deleteKeys(rowMap, (col) => deadCol(col) || !isCellInput(rowMap.get(col)))
	}
	deleteKeys(sheet.styles, deadCell)
	deleteKeys(sheet.hyperlinks, deadCell)
	for (const map of [sheet.rowStyles, sheet.rowHeights, sheet.hiddenRows]) {
		deleteKeys(map, deadRow)
	}
	for (const map of [sheet.colStyles, sheet.colWidths, sheet.hiddenCols]) {
		deleteKeys(map, deadCol)
	}

	const merges = validMerges(sheet, rows, cols)
	deleteKeys(sheet.merges, (key) => !merges.has(key))

	// rules: drop when malformed, or when any end id of any range is gone, after `joinCopies` has saved
	// what it can. A range may run to the end of the sheet, but must start on a real line. Validations
	// have no copies to join: they live in a Y.Map, where only one of two concurrent writes survives
	const deadRange = (rg: IdRange) => {
		const r = idRangeToRank(rg, rows, cols)
		return !r || r.r0 >= rows.length || r.c0 >= cols.length
	}
	const deadRule = (rule: CondFormatRule | ValidationRule) =>
		!isReadableRule(rule) || rule.ranges.some(deadRange)
	const byId = new Map<string, CondFormatRule[]>()
	for (const rule of sheet.condFormats.toArray()) {
		if (!isReadableRule(rule) || !rule.id) continue
		const copies = byId.get(rule.id)
		if (copies) copies.push(rule)
		else byId.set(rule.id, [rule])
	}
	for (const all of byId.values()) {
		if (!all.every(deadRule)) continue
		// not a plain join: a peer's sheet id may hold the separator
		const sheetsOf = (rule: CondFormatRule) => JSON.stringify(rule.ranges.map((g) => g.sheet))
		const copies = all.filter((rule) => sheetsOf(rule) === sheetsOf(all[0]))
		const joined = copies.length > 1 ? joinCopies(copies, rows, cols) : null
		if (!joined || deadRule(joined)) continue
		const at = sheet.condFormats.toArray().indexOf(copies[0])
		deleteItems(sheet.condFormats, (rule) => copies.includes(rule))
		sheet.condFormats.insert(at, [joined])
	}
	// two concurrent deletes that both shrank a rule each reinserted it, and so do two concurrent
	// repairs that join its copies: the first copy stays
	const seen = new Set<string>()
	deleteItems(sheet.condFormats, (rule) => {
		if (deadRule(rule) || seen.has(rule.id)) return true
		if (rule.id) seen.add(rule.id)
		return false
	})
	for (const [key, rule] of Array.from(sheet.validations.entries())) {
		if (deadRule(rule)) sheet.validations.delete(key)
	}

	const fr = sheet.frozen.get('rowId')
	if (fr && deadRow(fr)) sheet.frozen.delete('rowId')
	const fc = sheet.frozen.get('colId')
	if (fc && deadCol(fc)) sheet.frozen.delete('colId')
}

/** Nothing but a name, a colour and its rows and columns */
const isBlankSheet = (sh: Sheet): boolean =>
	eachCell(sh).next().done === true &&
	sh.condFormats.length === 0 &&
	MAP_FIELDS.every((f) => sh[f].size === 0)

/** Per name: blank sheets go, but the first stays when all of them are blank */
function dropBlankSheets(yDoc: Y.Doc): void {
	const { sheetOrder, sheets } = getWorkbook(yDoc)
	const named = new Set(Array.from(readNames(yDoc).values(), (n) => n.sheetId))
	const groups = new Map<string, Array<{ id: SheetId; blank: boolean }>>()
	for (const id of sheetOrder.toArray()) {
		const sh = getSheet(yDoc, id)
		if (!sh) continue
		const name = sh.name.toLowerCase()
		const g = groups.get(name) ?? []
		g.push({ id, blank: !named.has(id) && isBlankSheet(sh) })
		groups.set(name, g)
	}
	const dupes = new Set<SheetId>()
	for (const g of groups.values()) {
		if (g.length < 2) continue
		const keep = g.some((x) => !x.blank) ? undefined : g[0].id
		for (const x of g) if (x.blank && x.id !== keep) dupes.add(x.id)
	}
	if (!dupes.size) return
	deleteItems(sheetOrder, (id) => dupes.has(id))
	for (const id of dupes) sheets.delete(id)
}

/**
 * Load-time sweep (writable, non-embedded documents only — the caller checks): duplicate and
 * dangling `sheetIds` entries, with `dropBlank` the blank sheets that share a name with another
 * sheet (two writers filling a new document at once each add a "Sheet1"; the first is kept when all
 * are blank), then `sweepSheet` on every sheet. The order is the same on every peer, so peers drop
 * the same one. Runs with REPAIR_ORIGIN.
 *
 * `dropBlank` only when the server's state is in: a sheet that is blank in a stale local copy may
 * have been filled by others since.
 */
export function healOnLoad(yDoc: Y.Doc, opts: { dropBlank?: boolean } = {}): void {
	yDoc.transact(() => {
		const { sheetOrder, sheets } = getWorkbook(yDoc)
		const seen = new Set<string>()
		deleteItems(sheetOrder, (id) => {
			const dead = seen.has(id) || !sheets.has(id)
			seen.add(id)
			return dead
		})
		if (opts.dropBlank) dropBlankSheets(yDoc)
		for (const id of Array.from(sheets.keys())) {
			const sheet = getSheet(yDoc, id as SheetId)
			if (sheet) sweepSheet(sheet)
		}
	}, REPAIR_ORIGIN)
}

// vim: ts=4
