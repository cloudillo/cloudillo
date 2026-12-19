// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Reading the sheets of a synced document, and what opening one may write into it. */

import { checkDocSchema, docSchemaAtLeast, stampDocSchema } from '@cloudillo/crdt'
import type { Sheet as FortuneSheet } from '@fortune-sheet/core'
import type * as Y from 'yjs'

import { DEFAULT_COLS, DEFAULT_ROWS } from './constants'
import { legacyFontName } from './fonts'
import { generateSheetId } from './id-generator'
import { CALCILLO_MIN_SCHEMA, CALCILLO_SCHEMA } from './schema'
import { DEV } from './utils'
import {
	ensureSheetDimensions,
	getOrCreateSheet,
	readSheet,
	transformSheetToCelldata
} from './ydoc-helpers'
import type { SheetId } from './yjs-types'

// Snapshot all sheets in sheetOrder for FortuneSheet's `data` prop.
// `readOnly` (an embed) never writes: a sheet with missing structures renders empty.
export function readSheets(yDoc: Y.Doc, readOnly: boolean): FortuneSheet[] {
	const data: FortuneSheet[] = []
	const seenIds = new Set<string>()
	// Wrap in transaction to prevent triggering ops
	yDoc.transact(() => {
		for (const sheetId of yDoc.getArray<SheetId>('sheetOrder').toArray()) {
			// Dedupe by sheet ID (safety check for development StrictMode)
			if (seenIds.has(sheetId)) {
				if (DEV) console.warn('[Load] Duplicate sheet detected:', sheetId)
				continue
			}
			seenIds.add(sheetId)
			const sheet = readOnly ? readSheet(yDoc, sheetId) : getOrCreateSheet(yDoc, sheetId)
			if (!sheet) {
				data.push({ id: sheetId, name: '', celldata: [] })
				continue
			}
			const { celldata, config } = transformSheetToCelldata(sheet)
			data.push({ id: sheetId, name: sheet.name.toString(), celldata, config })
		}
	}, 'load')
	return data
}

/** Rewrite numeric legacy `ff`s (1–3) to their font names, so the editor's font list can't misread them */
function normalizeLegacyFonts(yDoc: Y.Doc): void {
	yDoc.transact(() => {
		for (const sheetId of yDoc.getArray<SheetId>('sheetOrder').toArray()) {
			const sheet = readSheet(yDoc, sheetId)
			sheet?.rows.forEach((rowMap) => {
				rowMap.forEach((cell, colId) => {
					const name = legacyFontName(cell?.ff)
					if (name) rowMap.set(colId, { ...cell, ff: name })
				})
			})
		}
	}, 'load')
}

/** Schema gate, read live from the document; only meaningful after sync */
export const schemaOk = (m: Y.Map<unknown>) =>
	checkDocSchema(m, CALCILLO_SCHEMA, CALCILLO_MIN_SCHEMA) === 'rw'

/** Whether an import may write; the server drops a reader's writes without an error */
export const mayImport = (access: string, m: Y.Map<unknown>): boolean =>
	access === 'write' && schemaOk(m)

export interface OpenSheetsOptions {
	isReadOnly: boolean
	/** An embed or a view picker: shows the document, never writes it */
	noEdit: boolean
	/** Name of the sheet an empty document gets */
	firstSheetName: string
}

/**
 * The sheets of a synced document, for FortuneSheet's `data` prop. On the way it migrates the
 * document, stamps our schema, and gives an empty one its first sheet.
 */
export function openSheets(
	yDoc: Y.Doc,
	m: Y.Map<unknown>,
	{ isReadOnly, noEdit, firstSheetName }: OpenSheetsOptions
): FortuneSheet[] {
	// Use sheetOrder array for consistent ordering across clients
	const sheetOrder = yDoc.getArray<SheetId>('sheetOrder')
	// No first sheet from an embed, nor from a client whose schema range excludes the document
	const noWrite = noEdit || !schemaOk(m)
	let data: FortuneSheet[]
	if (sheetOrder.length > 0 || noWrite) {
		if (!isReadOnly && !noWrite) normalizeLegacyFonts(yDoc)
		data = readSheets(yDoc, noWrite)
	} else {
		const sheetId = generateSheetId()
		// No sheets - create first sheet - MUST be in transaction!
		yDoc.transact(() => {
			const sheet = getOrCreateSheet(yDoc, sheetId)
			ensureSheetDimensions(sheet, DEFAULT_ROWS, DEFAULT_COLS)
			sheet.name.insert(0, firstSheetName)
			sheetOrder.push([sheetId])
		})
		data = [{ id: sheetId, name: firstSheetName }]
	}
	if (!isReadOnly && !noWrite) stampDocSchema(m, CALCILLO_SCHEMA)
	return data
}

/**
 * Whether a document opened by a reader must be opened again: write access came later, and
 * `openSheets` has not migrated it. False after `openSheets` ran as a writer: that stamps it.
 */
export const needsReopen = (
	m: Y.Map<unknown>,
	{ isReadOnly, noEdit }: Pick<OpenSheetsOptions, 'isReadOnly' | 'noEdit'>
): boolean => !isReadOnly && !noEdit && schemaOk(m) && !docSchemaAtLeast(m, CALCILLO_SCHEMA)

// vim: ts=4
