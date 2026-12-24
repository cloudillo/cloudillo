// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// What opening a document writes (`openWorkbook`), and what is shown of one in the old layout
// (`createViewDoc`)

import * as Y from 'yjs'

import { buildSheetMap, ensureWorkbook, getSheet, getWorkbook, readSheetOrder } from '../crdt/doc'
import { isLegacy, mayImport, openWorkbook } from '../crdt/open'
import { convertLegacy } from '../io/legacy-v1'
import { isEmptyDoc } from '../io/xlsx-import'
import { DEFAULT_COLS, DEFAULT_ROWS } from '../model/axis'
import { cellKey, generateSheetId, type SheetId } from '../model/ids'
import { createSheetSession } from '../session/session'
import { createViewDoc, type ViewDoc } from '../session/view-doc'
import fixture from './fixtures/v1/unstamped.json' with { type: 'json' }

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as { jest: typeof globalThis.jest }

const [first] = fixture.expected.sheets
const IDS = fixture.expected.sheets.map((s) => s.id)

/** An old-layout document; D1 of its first sheet is `plain` */
function legacyDoc(): Y.Doc {
	const doc = new Y.Doc()
	Y.applyUpdate(
		doc,
		Uint8Array.from(atob(fixture.update), (ch) => ch.charCodeAt(0))
	)
	return doc
}

function upgradedDoc(): Y.Doc {
	const doc = new Y.Doc()
	convertLegacy(legacyDoc(), doc, 'en')
	return doc
}

const meta = (doc: Y.Doc) => doc.getMap('m')
const open = (doc: Y.Doc) => openWorkbook(doc, meta(doc), 'en')

const oldSheet = (doc: Y.Doc) => doc.getMap('sheets').get(first.id) as Y.Map<unknown>

/** Edit D1 as the old app does */
function editOld(doc: Y.Doc, v: string) {
	const rows = oldSheet(doc).get('rows') as Y.Map<Y.Map<unknown>>
	rows.get(first.rowOrder[0])?.set(first.colOrder[3], { v })
}

/** D1 of the first sheet in the new layout */
function d1(doc: Y.Doc | undefined) {
	const sh = doc && getSheet(doc, first.id as SheetId)
	return sh?.cells.get(sh.rowOrder.get(0))?.get(sh.colOrder.get(3))
}

/** Counts the updates of `doc` from here on */
function countUpdates(doc: Y.Doc) {
	const count = { n: 0 }
	doc.on('update', () => {
		count.n++
	})
	return count
}

beforeEach(() => {
	jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
	jest.restoreAllMocks()
})

describe('openWorkbook', () => {
	it('gives a new document its first sheet', () => {
		const doc = new Y.Doc()
		open(doc)
		const [id, ...rest] = readSheetOrder(doc)
		expect(rest).toEqual([])
		const sh = getSheet(doc, id)
		expect(sh?.name.toString()).toBe('Sheet1')
		expect(sh?.rowOrder.length).toBe(DEFAULT_ROWS)
		expect(sh?.colOrder.length).toBe(DEFAULT_COLS)
		expect(getWorkbook(doc).meta.get('locale')).toBe('en')
		expect(meta(doc).get('schema')).toBe(2)
	})

	it('leaves a legacy document alone', () => {
		const doc = legacyDoc()
		const updates = countUpdates(doc)
		open(doc)
		expect(updates.n).toBe(0)
		expect(isLegacy(doc, meta(doc))).toBe(true)
		expect(meta(doc).has('schema')).toBe(false)
	})

	it('writes nothing into a sound document of schema 2', () => {
		const doc = new Y.Doc()
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(upgradedDoc()))
		const updates = countUpdates(doc)
		open(doc)
		expect(updates.n).toBe(0)
		expect(readSheetOrder(doc)).toEqual(IDS)
	})

	it.each([
		['an empty', () => new Y.Doc()],
		['an old-layout', legacyDoc],
		['an upgraded', upgradedDoc]
	])('leaves %s document of a newer schema alone', (_, make) => {
		const doc = make()
		meta(doc).set('schema', 3)
		const updates = countUpdates(doc)
		open(doc)
		expect(updates.n).toBe(0)
		expect(meta(doc).get('schema')).toBe(3)
	})

	it('hides a sheet it cannot read, and keeps its data', () => {
		const doc = new Y.Doc()
		open(doc)
		const [good] = readSheetOrder(doc)
		const bad = generateSheetId()
		const sheet = buildSheetMap('Bad', [], [])
		doc.transact(() => {
			const wb = getWorkbook(doc)
			wb.sheets.set(bad, sheet)
			sheet.delete('colOrder')
			wb.sheetOrder.push([bad])
		})
		open(doc)
		expect(readSheetOrder(doc)).toEqual([good])
		const session = createSheetSession(doc, { locale: 'en', schedule: () => () => {} })
		expect(session.sheetIds()).toEqual([good])
		session.dispose()
		expect(getWorkbook(doc).sheets.get(bad)?.get('name')?.toString()).toBe('Bad')
		expect(getWorkbook(doc).sheetOrder.toArray()).toEqual([good, bad])
		// an import replaces the sheets of an empty document
		getWorkbook(doc).sheets.delete(good)
		expect(isEmptyDoc(doc)).toBe(false)
	})

	it('an old and a new client filling a document at once do not lock it', () => {
		const doc = legacyDoc()
		ensureWorkbook(doc, 'en') // the new client's first sheet
		meta(doc).set('schema', 1) // the old client's stamp won
		expect(isLegacy(doc, meta(doc))).toBe(false)
		expect(() => open(doc)).not.toThrow()
		expect(meta(doc).get('schema')).toBe(2)
		expect(readSheetOrder(doc)).toHaveLength(1)
	})

	it('drops a blank duplicate sheet only when told that the copy is current', () => {
		const doc = new Y.Doc()
		const other = new Y.Doc()
		open(doc)
		open(other)
		Y.applyUpdate(doc, Y.encodeStateAsUpdate(other))
		open(doc)
		expect(readSheetOrder(doc)).toHaveLength(2)
		openWorkbook(doc, meta(doc), 'en', { dropBlank: true })
		expect(readSheetOrder(doc)).toHaveLength(1)
	})

	it('opens a document with only dangling old sheet ids as an empty workbook', () => {
		const doc = new Y.Doc()
		const dangling = [generateSheetId(), generateSheetId()]
		doc.getArray('sheetOrder').push(dangling)
		open(doc)
		expect(readSheetOrder(doc)).toHaveLength(1)
		expect(dangling).not.toContain(readSheetOrder(doc)[0])
		expect(meta(doc).get('schema')).toBe(2)
		expect(doc.getArray('sheetOrder').toJSON()).toEqual(dangling)
		expect(doc.getMap('sheets').size).toBe(0)
	})
})

describe('mayImport', () => {
	const may = (yDoc: Y.Doc, writer = true) => mayImport({ writer, yDoc, m: meta(yDoc) })

	it('allows a writer, on a new and on a current document', () => {
		expect(may(new Y.Doc())).toBe(true)
		expect(may(upgradedDoc())).toBe(true)
	})

	it('refuses a reader, a newer schema and a legacy document', () => {
		expect(may(upgradedDoc(), false)).toBe(false)
		const newer = upgradedDoc()
		meta(newer).set('schema', 3)
		expect(may(newer)).toBe(false)
		expect(may(legacyDoc())).toBe(false)
	})
})

describe('createViewDoc', () => {
	let view: ViewDoc | undefined
	beforeEach(() => {
		jest.useFakeTimers()
	})
	afterEach(() => {
		view?.dispose()
		view = undefined
		jest.useRealTimers()
	})

	const opts = { locale: 'en' }

	it('shows a copy that follows the source, and never writes to the source', () => {
		const src = legacyDoc()
		const updates = countUpdates(src)
		const onChange = jest.fn()
		view = createViewDoc(src, meta(src), opts, onChange)
		const copy = view.current().doc
		expect(view.current().legacy).toBe(true)
		expect(copy).toBeDefined()
		expect(copy).not.toBe(src)
		expect(d1(copy)).toEqual({ v: 'plain' })

		// One rebuild, 500 ms after the last change
		editOld(src, 'one')
		jest.advanceTimersByTime(400)
		editOld(src, 'two')
		jest.advanceTimersByTime(499)
		expect(view.current().doc).toBe(copy)
		expect(onChange).not.toHaveBeenCalled()
		jest.advanceTimersByTime(1)
		expect(onChange).toHaveBeenCalledTimes(1)
		expect(d1(view.current().doc)).toEqual({ v: 'two' })
		expect(view.current().legacy).toBe(true)
		expect(copy?.isDestroyed).toBe(true)

		expect(updates.n).toBe(2) // the two edits
		expect(getWorkbook(src).sheetOrder.length).toBe(0)
		expect(meta(src).has('schema')).toBe(false)
	})

	it('switches to the source as soon as that has the new layout', () => {
		const src = legacyDoc()
		const other = upgradedDoc()
		const onChange = jest.fn()
		view = createViewDoc(src, meta(src), opts, onChange)
		const copy = view.current().doc
		editOld(src, 'late') // a rebuild is pending
		Y.applyUpdate(src, Y.encodeStateAsUpdate(other))

		expect(view.current()).toEqual({ doc: src, legacy: false })
		expect(view.current().doc).toBe(src)
		expect(onChange).toHaveBeenCalledTimes(1)
		expect(copy?.isDestroyed).toBe(true)
		jest.advanceTimersByTime(1000)
		expect(onChange).toHaveBeenCalledTimes(1)
	})

	it('shows a current document itself, whatever an old client writes into it', () => {
		const src = upgradedDoc()
		const onChange = jest.fn()
		view = createViewDoc(src, meta(src), opts, onChange)
		expect(view.current().doc).toBe(src)
		expect(view.current().legacy).toBe(false)

		const id = generateSheetId()
		src.transact(() => {
			const sheet = new Y.Map<unknown>()
			sheet.set('rowOrder', new Y.Array())
			sheet.set('colOrder', new Y.Array())
			src.getMap('sheets').set(id, sheet)
			src.getArray('sheetOrder').push([id])
		})
		jest.advanceTimersByTime(1000)
		expect(view.current().doc).toBe(src)
		expect(onChange).not.toHaveBeenCalled()
	})

	it('reports a failed conversion', () => {
		const error = jest.spyOn(console, 'error').mockImplementation(() => {})
		const src = legacyDoc()
		oldSheet(src).set('conditionalFormats', new Y.Map()) // not an array
		view = createViewDoc(src, meta(src), opts, () => {})
		expect(view.current().legacy).toBe(true)
		expect(view.current().doc).toBeUndefined()
		expect(view.current().error).toBeInstanceOf(Error)
		expect(error).toHaveBeenCalled()
	})

	it('stops on dispose', () => {
		const src = legacyDoc()
		const onChange = jest.fn()
		view = createViewDoc(src, meta(src), opts, onChange)
		const copy = view.current().doc
		editOld(src, 'one')
		view.dispose()
		editOld(src, 'two')
		jest.advanceTimersByTime(1000)
		expect(onChange).not.toHaveBeenCalled()
		expect(copy?.isDestroyed).toBe(true)
	})
})

it('removes malformed records instead of failing to open', () => {
	const doc = new Y.Doc()
	open(doc)
	const sid = readSheetOrder(doc)[0]
	const sh = getSheet(doc, sid)
	if (!sh) throw new Error('no sheet')
	const [r0, r1] = [sh.rowOrder.get(0), sh.rowOrder.get(1)]
	const [c0, c1] = [sh.colOrder.get(0), sh.colOrder.get(1)]
	const ranges = [{ sheet: sid, r0, c0, r1, c1 }]
	const rule = { id: 'ok', kind: 'formula', f: 'TRUE', patch: {}, ranges }
	// a range whose ids are no strings: turning this one into text throws
	const gone = { r0: 'gone', c0: 'gone', r1: 'gone', c1: 'gone' }
	const hostile = { ...rule, id: 'x', ranges: [{ sheet: { toString: 0 }, ...gone }] }
	const merge = { startRow: r0, startCol: c0, endRow: r1, endCol: c1 }
	const deadRow = sh.rowOrder.get(5)
	doc.transact(() => {
		const cf = sh.condFormats as Y.Array<unknown>
		cf.push([{ id: 'x' }, null, 5, { ranges: [] }, { ranges: [null] }, { ranges: 'x' }])
		cf.push([hostile, rule])
		const val = sh.validations as Y.Map<unknown>
		val.set('bad', { type: 'list' })
		val.set('null', null)
		val.set('ok', { type: 'list', f1: '"a"', ranges })
		const merges = sh.merges as Y.Map<unknown>
		merges.set(cellKey(r1, c1), null)
		merges.set(cellKey(r0, c0), merge)
		;(sh.cells as Y.Map<unknown>).set(deadRow, 'x')
	})
	expect(() => open(doc)).not.toThrow()
	expect(sh.condFormats.toArray()).toEqual([rule])
	expect([...sh.validations.keys()]).toEqual(['ok'])
	expect([...sh.merges.values()]).toEqual([merge])
	expect(sh.cells.has(deadRow)).toBe(false)
})

// vim: ts=4
