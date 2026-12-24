// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { randomId } from '@cloudillo/core'

// Branded ids (same formats as schema 1, so the upgrade keeps them)
export type RowId = string & { readonly __brand: 'RowId' }
export type ColId = string & { readonly __brand: 'ColId' }
export type SheetId = string & { readonly __brand: 'SheetId' }
export type NameId = string & { readonly __brand: 'NameId' }
export type RuleId = string & { readonly __brand: 'RuleId' }
/** `${RowId}_${ColId}` — split by position, never at `_` (a legal id character) */
export type CellKey = string & { readonly __brand: 'CellKey' }

const ROW_ID_LEN = 9
export const COL_ID_LEN = 5
export const SHEET_ID_LEN = 12
const NAME_ID_LEN = 12
const RULE_ID_LEN = 12

// Cast functions (use after validation)
export const toRowId = (s: string): RowId => s as RowId
export const toColId = (s: string): ColId => s as ColId
export const toSheetId = (s: string): SheetId => s as SheetId
export const toNameId = (s: string): NameId => s as NameId
const toRuleId = (s: string): RuleId => s as RuleId

export const isValidRowId = (id: string): id is RowId => /^[A-Za-z0-9_-]{9}$/.test(id)
export const isValidColId = (id: string): id is ColId => /^[A-Za-z0-9_-]{5}$/.test(id)
export const isValidSheetId = (id: string): id is SheetId => /^[A-Za-z0-9_-]{12}$/.test(id)
export const isValidNameId = (id: string): id is NameId => /^[A-Za-z0-9_-]{12}$/.test(id)

/**
 * The last possible row / column (rank `MAX_ROWS - 1` / `MAX_COLS - 1`), on every sheet. Only the
 * second end of a range may hold one: no line, so no cell, has this id.
 */
export const END_ROW = toRowId('_'.repeat(ROW_ID_LEN))
export const END_COL = toColId('_'.repeat(COL_ID_LEN))

/**
 * The first row / column, whichever that is (rank 0), on every sheet. Only the first end of a range
 * of whole lines may hold one, so its second end is `END_ROW` / `END_COL`: a line inserted before all
 * others belongs to it, while `A1:A10` starts at a real row and moves down. No cell has this id.
 */
export const START_ROW = toRowId('-'.repeat(ROW_ID_LEN))
export const START_COL = toColId('-'.repeat(COL_ID_LEN))

export const generateRowId = (): RowId => {
	const id = toRowId(randomId(ROW_ID_LEN))
	return id === END_ROW || id === START_ROW ? generateRowId() : id
}
export const generateColId = (): ColId => {
	const id = toColId(randomId(COL_ID_LEN))
	return id === END_COL || id === START_COL ? generateColId() : id
}
export const generateSheetId = (): SheetId => toSheetId(randomId(SHEET_ID_LEN))
export const generateNameId = (): NameId => toNameId(randomId(NAME_ID_LEN))
export const generateRuleId = (): RuleId => toRuleId(randomId(RULE_ID_LEN))

export function generateRowIds(count: number): RowId[] {
	return Array.from({ length: count }, generateRowId)
}

export function generateColIds(count: number): ColId[] {
	return Array.from({ length: count }, generateColId)
}

export function cellKey(row: RowId, col: ColId): CellKey {
	return `${row}_${col}` as CellKey
}

export function splitCellKey(key: CellKey): { row: RowId; col: ColId } {
	return { row: toRowId(key.slice(0, ROW_ID_LEN)), col: toColId(key.slice(ROW_ID_LEN + 1)) }
}

// vim: ts=4
