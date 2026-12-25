// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// xlsx → document. A worker parses the file (`xlsx-parse.ts`); the result is written here
// as one IMPORT_ORIGIN skeleton transaction (deleting the empty document's existing sheet(s))
// followed by chunked IMPORT_ORIGIN cell transactions, so no update outgrows the WS frame cap.

import type * as Y from 'yjs'

import { buildSheetMap, getSheet, getWorkbook, MAP_FIELDS, type Workbook } from '../crdt/doc'
import { IMPORT_ORIGIN } from '../crdt/origins'
import type { CellInput } from '../model/cell'
import type { ColId, RowId, SheetId } from '../model/ids'
import { N_ } from '../n'
import { TOO_LARGE } from './xlsx-errors'
// types only: ExcelJS belongs in the worker's bundle
import type { ParsedXlsx } from './xlsx-parse'
import type { XlsxRequest, XlsxResponse } from './xlsx-worker'

/** Protects memory: the file is held in full, and unzipped, while it is parsed */
export const MAX_FILE_BYTES = 50 * 1024 * 1024

/**
 * True for a pristine doc (the only state an import may write into, since its delete-all is not
 * undoable): at most one sheet, no names, no cell values, formatting or other per-sheet content.
 * The sheet's name and colour are ignored.
 */
export function isEmptyDoc(yDoc: Y.Doc): boolean {
	const wb = getWorkbook(yDoc)
	if (wb.sheets.size > 1 || wb.names.size > 0) return false
	for (const id of wb.sheets.keys()) {
		const s = getSheet(yDoc, id as SheetId)
		if (!s) return false // unreadable is not empty: an import would delete its data
		if (s.condFormats.length > 0 || MAP_FIELDS.some((f) => s[f].size > 0)) return false
		for (const row of s.cells.values()) if (row.size > 0) return false
	}
	return true
}

/** Cells per follow-up transaction: ~30 B/cell on the wire → ~1.5 MB per message */
const CHUNK_CELLS = 50_000

/** What `writeImport` needs from a sheet plan; other fields go to `buildSheetMap` as-is */
export interface ImportPlan {
	id: SheetId
	name: string
	rows: RowId[]
	cols: ColId[]
	cells: Record<string, Record<string, CellInput>>
}

/**
 * Replace the empty document's sheets with `plans`. Transaction 1 holds everything but cell
 * contents (`prepare` adds the caller's locale, styles and names); cells follow in synchronous
 * transactions of CHUNK_CELLS, since y-websocket sends one message per transaction and the
 * server caps a message. All IMPORT_ORIGIN, which the undo manager does not track.
 * rowOrder + one empty row map per row (~35 B/row) stay in transaction 1 — ~3.4 MB
 * at 100K rows, ~37 MB at MAX_ROWS, under the server's 64 MiB CRDT cap (but past the 4 MiB
 * cap of older servers from ~120K rows); create row maps in the chunks if that ever matters.
 */
export function writeImport(
	yDoc: Y.Doc,
	plans: ImportPlan[],
	prepare: (wb: Workbook) => void
): void {
	const wb = getWorkbook(yDoc)
	yDoc.transact(() => {
		if (!isEmptyDoc(yDoc)) throw new Error(N_('Import needs an empty document'))
		wb.sheetOrder.delete(0, wb.sheetOrder.length)
		for (const id of [...wb.sheets.keys()]) wb.sheets.delete(id)
		prepare(wb)
		for (const p of plans) {
			const src = { ...(p as unknown as Record<string, unknown>), cells: {} }
			wb.sheets.set(p.id, buildSheetMap(p.name, p.rows, p.cols, src))
			wb.sheetOrder.push([p.id])
		}
	}, IMPORT_ORIGIN)
	const pending: [Y.Map<CellInput>, string, CellInput][] = []
	const flush = () => {
		yDoc.transact(() => {
			for (const [row, col, input] of pending) row.set(col, input)
		}, IMPORT_ORIGIN)
		pending.length = 0
	}
	for (const p of plans) {
		const cells = wb.sheets.get(p.id)?.get('cells') as Y.Map<Y.Map<CellInput>>
		for (const [rowId, row] of Object.entries(p.cells)) {
			const rowMap = cells.get(rowId)
			if (!rowMap) continue // not on the axis: buildSheetMap dropped these too
			for (const [col, input] of Object.entries(row)) {
				pending.push([rowMap, col, input])
				if (pending.length >= CHUNK_CELLS) flush()
			}
		}
	}
	if (pending.length) flush()
}

/** The local copy may be behind the server's: only a synced one can tell that a document is empty */
export const NOT_SYNCED = N_('Connect to the server to import')

/**
 * How long the worker may parse; a hostile file can keep ExcelJS busy without end. An honest sheet of
 * 100 000 × 10 cells took up to 7 s on a desktop: the rest is room for slower machines.
 */
const PARSE_TIMEOUT_MS = 60_000

/**
 * An opaque origin (an untrusted app's frame) cannot construct a worker from an `https:` URL: there
 * a `blob:` module imports it, which needs the CORS header the app's files are served with. `blob`
 * is to be revoked
 */
function startWorker(): { worker: Worker; blob?: string } {
	const url = new URL('./xlsx-worker.js', import.meta.url)
	if (globalThis.origin !== 'null') return { worker: new Worker(url, { type: 'module' }) }
	const src = `import ${JSON.stringify(url.href)}`
	const blob = URL.createObjectURL(new Blob([src], { type: 'text/javascript' }))
	return { worker: new Worker(blob, { type: 'module' }), blob }
}

/**
 * Parse in a worker of its own, never on the main thread, terminated on every outcome. `data` is transferred: the caller's
 * buffer is empty afterwards.
 */
async function parseInWorker(data: ArrayBuffer): Promise<ParsedXlsx> {
	const { worker, blob } = startWorker()
	let timer: ReturnType<typeof setTimeout> | undefined
	try {
		const res = await new Promise<XlsxResponse>((resolve, reject) => {
			const fail = () => reject(new Error(TOO_LARGE))
			timer = setTimeout(fail, PARSE_TIMEOUT_MS)
			worker.onmessage = (e: MessageEvent<XlsxResponse>) => resolve(e.data)
			worker.onerror = worker.onmessageerror = fail
			const req: XlsxRequest = { data }
			worker.postMessage(req, [data])
		})
		if (!res.ok) throw new Error(res.error)
		return res.result
	} finally {
		clearTimeout(timer)
		worker.terminate()
		if (blob) URL.revokeObjectURL(blob)
	}
}

/**
 * Import an xlsx file into an empty document. Throws (English message, translatable key) when
 * the document is not empty, `isSynced` or `canWrite` is false or the file exceeds the bounds;
 * nothing is written then. Both are asked after the parsing, right before the write.
 * `data` is transferred to the worker: the caller cannot use it afterwards. `parse` replaces the
 * worker where there is none (tests).
 */
export async function importXlsx(
	yDoc: Y.Doc,
	data: ArrayBuffer,
	opts: {
		locale: string
		isSynced?: () => boolean
		canWrite?: () => boolean
		parse?: typeof parseInWorker
	}
): Promise<{ warnings: string[] }> {
	if (!isEmptyDoc(yDoc)) throw new Error(N_('Import needs an empty document'))
	if (data.byteLength > MAX_FILE_BYTES) throw new Error(TOO_LARGE)
	const { plans, styleReg, names, warnings } = await (opts.parse ?? parseInWorker)(data)
	if (opts.isSynced && !opts.isSynced()) throw new Error(NOT_SYNCED)
	if (opts.canWrite && !opts.canWrite()) throw new Error(N_('Import failed'))
	writeImport(yDoc, plans, (wb) => {
		if (!wb.meta.has('locale')) wb.meta.set('locale', opts.locale)
		for (const [id, s] of Object.entries(styleReg)) {
			if (!wb.styleReg.has(id)) wb.styleReg.set(id, s)
		}
		for (const [id, n] of names) wb.names.set(id, n)
	})
	return { warnings }
}

// vim: ts=4
