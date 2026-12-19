// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** What opening a spreadsheet writes into it. */

import * as Y from 'yjs'

import { generateSheetId } from '../id-generator'
import { mayImport, needsReopen, openSheets } from '../open-document'
import { CALCILLO_SCHEMA } from '../schema'
import { ensureSheetDimensions, getOrCreateSheet, readSheet, setCell } from '../ydoc-helpers'

/** A document with one sheet whose cell has a legacy numeric font, so there is a migration to do */
function legacyDoc(): Y.Doc {
	const yDoc = new Y.Doc()
	const id = generateSheetId()
	const sheet = getOrCreateSheet(yDoc, id)
	ensureSheetDimensions(sheet, 2, 2)
	sheet.name.insert(0, 'Data')
	setCell(sheet, 0, 0, { v: 'x' })
	sheet.rows.forEach((row) => {
		row.forEach((cell, colId) => {
			row.set(colId, { ...cell, ff: 1 })
		})
	})
	yDoc.getArray('sheetOrder').push([id])
	return yDoc
}

/** Opens `yDoc`; the sheets, the schema it has then, and whether it was written to */
function open(yDoc: Y.Doc, { isReadOnly = false, noEdit = false, schema = 0 } = {}) {
	const m = yDoc.getMap('m')
	if (schema) m.set('schema', schema)
	const before = Y.encodeStateAsUpdate(yDoc)
	const sheets = openSheets(yDoc, m, { isReadOnly, noEdit, firstSheetName: 'Sheet 1' })
	const unchanged = String(before) === String(Y.encodeStateAsUpdate(yDoc))
	return { names: sheets.map((s) => s.name), unchanged, schema: m.get('schema') }
}

const NEWER = CALCILLO_SCHEMA + 1

describe('openSheets', () => {
	it('migrates and stamps a legacy document for a writer', () => {
		const yDoc = legacyDoc()
		expect(open(yDoc)).toEqual({ names: ['Data'], unchanged: false, schema: CALCILLO_SCHEMA })
		const fonts: unknown[] = []
		getOrCreateSheet(yDoc, yDoc.getArray<never>('sheetOrder').get(0)).rows.forEach((row) => {
			row.forEach((cell) => void fonts.push(cell.ff))
		})
		expect(fonts).toEqual(['Arial'])
	})

	it('writes nothing into a document above our schema', () => {
		expect(open(legacyDoc(), { schema: NEWER })).toEqual({
			names: ['Data'],
			unchanged: true,
			schema: NEWER
		})
	})

	it.each([{ isReadOnly: true }, { noEdit: true }])('writes nothing with %o', (opts) => {
		expect(open(legacyDoc(), opts)).toEqual({
			names: ['Data'],
			unchanged: true,
			schema: undefined
		})
	})

	it('gives an empty document its first sheet', () => {
		const yDoc = new Y.Doc()
		expect(open(yDoc)).toEqual({
			names: ['Sheet 1'],
			unchanged: false,
			schema: CALCILLO_SCHEMA
		})
		expect(yDoc.getArray('sheetOrder')).toHaveLength(1)
	})

	it('gives none to an empty document above our schema', () => {
		expect(open(new Y.Doc(), { schema: NEWER })).toEqual({
			names: [],
			unchanged: true,
			schema: NEWER
		})
	})
})

describe('needsReopen', () => {
	const writer = { isReadOnly: false, noEdit: false }

	it('is true once a reader of a legacy document may write, until it is opened again', () => {
		const yDoc = legacyDoc()
		const m = yDoc.getMap('m')
		open(yDoc, { isReadOnly: true })
		expect(needsReopen(m, { ...writer, isReadOnly: true })).toBe(false)
		expect(needsReopen(m, { ...writer, noEdit: true })).toBe(false)
		expect(needsReopen(m, writer)).toBe(true)
		open(yDoc)
		expect(needsReopen(m, writer)).toBe(false)
	})

	it('is false above our schema', () => {
		const yDoc = legacyDoc()
		open(yDoc, { isReadOnly: true, schema: NEWER })
		expect(needsReopen(yDoc.getMap('m'), writer)).toBe(false)
	})
})

describe('readSheet', () => {
	it('writes nothing into a sheet that lacks a newer part', () => {
		const yDoc = legacyDoc()
		const id = yDoc.getArray<never>('sheetOrder').get(0)
		;(yDoc.getMap('sheets').get(id) as Y.Map<unknown>).delete('frozen')
		const before = Y.encodeStateAsUpdate(yDoc)
		expect(readSheet(yDoc, id)?.frozen.size).toBe(0)
		expect(Y.encodeStateAsUpdate(yDoc)).toEqual(before)
	})

	it('is null for a missing sheet, and does not create it', () => {
		const yDoc = new Y.Doc()
		expect(readSheet(yDoc, generateSheetId())).toBeNull()
		expect(yDoc.getMap('sheets').size).toBe(0)
	})
})

describe('mayImport', () => {
	const m = (schema?: number) => {
		const map = new Y.Doc().getMap('m')
		if (schema) map.set('schema', schema)
		return map
	}

	it('lets only a writer import, and only into a schema we write', () => {
		expect(mayImport('write', m())).toBe(true)
		expect(mayImport('read', m())).toBe(false)
		expect(mayImport('write', m(NEWER))).toBe(false)
	})
})

// vim: ts=4
