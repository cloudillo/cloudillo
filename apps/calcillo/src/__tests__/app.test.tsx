/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// What `CalcilloApp` writes while a document opens, is upgraded or imported into, and what its
// `Workbook` does with what the grid reports. The editor hook, the bus fields, the upgrade by swap
// and the canvas parts are fakes; the rest is real

import '../i18n'

import { type DocInfo, getAppBus } from '@cloudillo/core'
import * as cloudilloReact from '@cloudillo/react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as React from 'react'
import * as Y from 'yjs'

import { getSheet, readSheetOrder } from '../crdt/doc'
import { deleteRows, insertCols, insertRows, setValidation } from '../crdt/mutations'
import type { GridHandle, GridProps } from '../grid/Grid'
import type { Selection } from '../grid/selection'
import type { ParsedXlsx } from '../io/xlsx-parse'
import type { XlsxResponse } from '../io/xlsx-worker'
import { generateColIds, generateRowIds, generateSheetId } from '../model/ids'
import { CALCILLO_SCHEMA } from '../schema'
import * as upgrade from '../upgrade'
import fixture from './fixtures/v1/unstamped.json' with { type: 'json' }
import { openSheet } from './helpers'

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as {
	jest: typeof globalThis.jest & {
		/** Missing from @types/jest */
		unstable_mockModule(name: string, factory: () => unknown): void
	}
}

/** What the mocked `useCloudilloEditor` returns */
let editor: Record<string, unknown>
const upgradeDocument = jest.fn(async () => ({ warnings: [] as string[] }))

jest.unstable_mockModule('svg2pdf.js', () => ({ svg2pdf: () => {} }))
jest.unstable_mockModule('@cloudillo/react', () => ({
	...cloudilloReact,
	useCloudilloEditor: () => editor
}))
jest.unstable_mockModule('../upgrade', () => ({ ...upgrade, upgradeDocument }))
/** Of the last render of the fake grid */
let grid: GridProps
const gridHandle = {
	focus: jest.fn(),
	commitMove: jest.fn(),
	cut: jest.fn(),
	copy: jest.fn(),
	paste: jest.fn(),
	undo: jest.fn(),
	redo: jest.fn(),
	select: jest.fn()
} satisfies GridHandle
jest.unstable_mockModule('../grid/Grid', () => ({
	Grid: (props: GridProps) => {
		grid = props
		React.useImperativeHandle(props.ref, () => gridHandle, [])
		return props.children
	}
}))
jest.unstable_mockModule('../embed/EmbedApp', () => ({ EmbedApp: () => null }))
const { CalcilloApp } = await import('../app')
Object.assign(globalThis, { __APP_VERSION__: '1.2.3' }) // esbuild's define

// what jsdom lacks
Element.prototype.scrollIntoView ??= () => {}
globalThis.CSS ??= { escape: (s: string) => s } as unknown as typeof CSS
globalThis.ResizeObserver ??= class {
	observe() {}
	unobserve() {}
	disconnect() {}
}
window.matchMedia ??= () =>
	({
		matches: false,
		addEventListener() {},
		removeEventListener() {}
	}) as unknown as MediaQueryList

function fakeProvider(doc: Y.Doc, synced: boolean) {
	const listeners = new Set<(isSynced: boolean) => void>()
	let state: Record<string, unknown> | null = {}
	const provider = {
		doc,
		synced,
		wsconnected: true,
		on: (type: string, cb: (isSynced: boolean) => void) => {
			if (type === 'sync') listeners.add(cb)
		},
		off: (_type: string, cb: (isSynced: boolean) => void) => {
			listeners.delete(cb)
		},
		awareness: {
			clientID: 1,
			on: () => {},
			off: () => {},
			getStates: () => new Map(),
			getLocalState: () => state,
			setLocalState: (s: typeof state) => {
				state = s
			},
			setLocalStateField: () => {}
		},
		/** The server's state arrives */
		sync: () =>
			act(async () => {
				provider.synced = true
				for (const cb of [...listeners]) cb(true)
			})
	}
	return provider
}

type ImportHandler = Parameters<ReturnType<typeof getAppBus>['onImportData']>[0]
let pushImport: ImportHandler
const notifyImportComplete = jest.fn()
const answerMigrate = jest.fn()

/** The fields of the bus that the app reads */
function setBus(access: 'read' | 'write', embedMode?: 'migrate', docInfo?: Partial<DocInfo>) {
	const bus = getAppBus()
	const values = {
		access,
		embedMode,
		embedded: !!embedMode,
		headless: !!embedMode,
		pickView: false,
		notifyImportComplete,
		answerMigrate,
		onDocInfo: (cb: (info: DocInfo) => void) => {
			if (docInfo) cb(docInfo as DocInfo)
			return () => {}
		},
		onImportData: (handler: ImportHandler) => {
			pushImport = handler
			return () => {}
		}
	}
	for (const [key, value] of Object.entries(values)) {
		Object.defineProperty(bus, key, { value, configurable: true })
	}
}

interface Opened {
	doc?: Y.Doc
	/** `synced` of the hook: also true for an offline open */
	synced?: boolean
	/** The provider has the server's state */
	online?: boolean
	access?: 'read' | 'write'
	provider?: ReturnType<typeof fakeProvider>
	embedMode?: 'migrate'
	/** What the shell has pushed */
	docInfo?: Partial<DocInfo>
}

/** Mounts the app; `untouched()`: nothing was written to the document since */
async function open({
	doc = new Y.Doc(),
	synced = true,
	online = synced,
	access = 'write',
	provider = fakeProvider(doc, online),
	embedMode,
	docInfo
}: Opened = {}) {
	setBus(access, embedMode, docInfo)
	editor = { yDoc: doc, provider, synced, access, error: null, converting: false }
	const before = Y.encodeStateAsUpdate(doc)
	const { rerender } = render(<CalcilloApp />)
	await act(async () => {})
	return {
		doc,
		provider,
		untouched: () => Buffer.compare(before, Y.encodeStateAsUpdate(doc)) === 0,
		/** The hook reports the sync too */
		sync: async () => {
			editor = { ...editor, synced: true }
			await provider.sync()
			await act(async () => rerender(<CalcilloApp />))
		}
	}
}

function legacyDoc(): Y.Doc {
	const doc = new Y.Doc()
	Y.applyUpdate(
		doc,
		Uint8Array.from(atob(fixture.update), (ch) => ch.charCodeAt(0))
	)
	return doc
}

const schemaOf = (doc: Y.Doc) => doc.getMap('m').get('schema')
const names = (doc: Y.Doc) => readSheetOrder(doc).map((id) => getSheet(doc, id)?.name)

beforeEach(() => {
	jest.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => {
	cleanup()
	jest.restoreAllMocks()
	for (const f of [upgradeDocument, notifyImportComplete, answerMigrate]) f.mockClear()
	for (const f of Object.values(gridHandle)) f.mockClear()
})

describe('opening', () => {
	it('writes nothing before the sync, or for a reader', async () => {
		const unsynced = await open({ synced: false })
		expect(unsynced.untouched()).toBe(true)
		cleanup()
		expect((await open({ access: 'read' })).untouched()).toBe(true)
	})

	it('gives a new document its first sheet and the stamp', async () => {
		const { doc, untouched, sync } = await open({ synced: false })
		expect(untouched()).toBe(true)
		await sync()
		expect(names(doc)).toHaveLength(1)
		expect(schemaOf(doc)).toBe(CALCILLO_SCHEMA)
	})

	it('writes nothing while the provider is still that of the previous document', async () => {
		const { untouched } = await open({ provider: fakeProvider(new Y.Doc(), true) })
		expect(untouched()).toBe(true)
	})

	it('leaves an old document as it is, and offers the upgrade', async () => {
		const { untouched } = await open({ doc: legacyDoc() })
		expect(await screen.findByText(/uses an older format/)).toBeTruthy()
		expect(untouched()).toBe(true)
		expect(upgradeDocument).not.toHaveBeenCalled()
	})

	it.each<[string, Partial<DocInfo>, boolean, RegExp]>([
		['shown when the shell cannot tell', { state: 'ready' }, true, /until you upgrade it/],
		['shown to those who may', { state: 'ready', canConvert: true }, true, /until you/],
		['not shown to others', { state: 'ready', canConvert: false }, false, /until its owner/],
		['not shown while loading', { state: 'loading' }, false, /uses an older format/]
	])('the upgrade button is %s', async (_name, docInfo, shown, text) => {
		await open({ doc: legacyDoc(), docInfo })
		expect(await screen.findByText(text)).toBeTruthy()
		expect(!!screen.queryByRole('button', { name: 'Upgrade' })).toBe(shown)
	})
})

describe('migrate mode', () => {
	it('upgrades an old document once, after the server sync', async () => {
		const doc = legacyDoc()
		const { sync, untouched } = await open({ doc, online: false, embedMode: 'migrate' })
		expect(upgradeDocument).not.toHaveBeenCalled() // an offline open
		await sync()
		await sync()
		expect(upgradeDocument).toHaveBeenCalledTimes(1)
		expect(answerMigrate.mock.calls).toEqual([
			[{ ok: true, schema: CALCILLO_SCHEMA, warnings: [] }]
		])
		expect(untouched()).toBe(true)
	})
})

describe('Workbook', () => {
	/** The app on a sheet with `rows`, and a second session on it to read and write cells */
	async function workbook(rows: string[][], access: 'read' | 'write' = 'write') {
		const { doc } = await open()
		const t = openSheet({ yDoc: doc })
		await act(async () => {
			for (const [r, line] of rows.entries()) {
				for (const [c, text] of line.entries()) t.put(r, c, text)
			}
		})
		if (access === 'read') {
			cleanup()
			await open({ doc, access })
		}
		const select = (r0: number, c0: number, r1 = r0, c1 = c0): Selection => {
			const sel: Selection = {
				sheet: t.sheet,
				active: { r: r0, c: c0 },
				ranges: [{ r0, c0, r1, c1 }],
				anchor: { r: r0, c: c0 }
			}
			act(() => grid.onSelect?.(sel))
			return sel
		}
		return {
			...t,
			select,
			column: (c: number, n: number) => Array.from({ length: n }, (_, r) => t.show(r, c)),
			/** `fn` runs on another replica, and its changes arrive */
			peer: (fn: (peerDoc: Y.Doc) => void) =>
				act(async () => {
					const other = new Y.Doc()
					Y.applyUpdate(other, Y.encodeStateAsUpdate(doc))
					fn(other)
					const update = Y.encodeStateAsUpdate(other, Y.encodeStateVector(doc))
					Y.applyUpdate(doc, update, 'peer')
				})
		}
	}
	const editor = () => screen.queryByLabelText<HTMLTextAreaElement>('Cell editor')
	const edit = (r: number, c: number, text: string) => {
		act(() => grid.onEdit?.({ r, c }))
		fireEvent.change(editor() as HTMLElement, { target: { value: text } })
	}
	const enter = () => fireEvent.keyDown(editor() as HTMLElement, { key: 'Enter' })

	it('commits an edit to its cell after a peer inserts a row above it', async () => {
		const t = await workbook([['a'], ['b'], ['c']])
		t.select(1, 0)
		edit(1, 0, 'new')
		await t.peer((doc) => insertRows(doc, t.sheet, 0, 1))
		enter()
		expect(editor()).toBeNull()
		expect(t.column(0, 4)).toEqual(['', 'a', 'new', 'c'])
		expect(gridHandle.commitMove.mock.calls).toEqual([['down']])
	})

	it('drops an edit whose cell a peer deleted', async () => {
		const t = await workbook([['a'], ['b'], ['c']])
		t.select(1, 0)
		edit(1, 0, 'new')
		await t.peer((doc) => deleteRows(doc, t.sheet, 1, 1))
		enter()
		expect(editor()).toBeNull()
		expect(t.column(0, 3)).toEqual(['a', 'c', ''])
		expect(gridHandle.commitMove).not.toHaveBeenCalled()
	})

	const jump = (text: string) => {
		const box = screen.getByRole('textbox', { name: 'Name box' })
		fireEvent.change(box, { target: { value: text } })
		fireEvent.keyDown(box, { key: 'Enter' })
	}

	it('commits an open edit to its own cell before a jump', async () => {
		const t = await workbook([['a']])
		t.select(1, 1)
		edit(1, 1, 'new')
		jump('D10')
		expect(editor()).toBeNull()
		expect(t.show(1, 1)).toBe('new')
		const at = { r0: 9, c0: 3, r1: 9, c1: 3 }
		expect(gridHandle.select.mock.calls).toEqual([[t.sheet, at]])
	})

	it('stays at an edit that is rejected, on a jump and on a sheet switch', async () => {
		const t = await workbook([['a']])
		t.select(1, 1)
		edit(1, 1, '=1+')
		jump('D10')
		expect(editor()?.value).toBe('=1+')
		expect(gridHandle.select).not.toHaveBeenCalled()
		let switched: unknown
		act(() => {
			switched = grid.onSheetChange?.(generateSheetId())
		})
		expect(switched).toBe(false)
		expect(editor()?.value).toBe('=1+')
	})

	it('undo and redo in the toolbar mind an open edit', async () => {
		const t = await workbook([['a']])
		/** The library's Button calls `onClick` after its click animation */
		const press = async (name: string) => {
			fireEvent.click(screen.getByRole('button', { name }))
			await act(() => new Promise((done) => setTimeout(done, 250)))
		}
		// something to undo and to redo, in the app's own session
		t.select(2, 0)
		for (const text of ['x', 'y']) {
			edit(2, 0, text)
			enter()
		}
		act(() => {
			grid.session.undo.undo()
		})

		edit(0, 0, 'typed')
		await press('Redo')
		expect(editor()?.value).toBe('typed')
		await press('Undo') // undoes the typing only
		expect(editor()).toBeNull()
		expect(t.show(0, 0)).toBe('a')
		expect(gridHandle.undo).not.toHaveBeenCalled()
		expect(gridHandle.redo).not.toHaveBeenCalled()

		for (const name of ['Undo', 'Redo']) {
			act(() => grid.onEdit?.({ r: 0, c: 0 })) // nothing typed
			await press(name)
			expect(editor()).toBeNull()
		}
		expect(gridHandle.undo).toHaveBeenCalledTimes(1)
		expect(gridHandle.redo).toHaveBeenCalledTimes(1)
	})

	it('sorts by the picked column after a peer inserts one before it', async () => {
		const t = await workbook([
			['a', '3'],
			['b', '1'],
			['c', '2']
		])
		const sel = t.select(0, 0, 2, 1)
		act(() => grid.onContextMenu?.('cell', { x: 0, y: 0 }, sel))
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Sort range…' }))
		const by = await screen.findByRole('combobox', { name: 'Sort key 1: Sort by' })
		fireEvent.change(by, { target: { value: '1' } })
		await t.peer((doc) => insertCols(doc, t.sheet, 0, 1))
		t.select(0, 1, 2, 2) // the grid moves the selection along
		fireEvent.submit(by.closest('form') as HTMLElement)
		await waitFor(() => expect(t.column(2, 3)).toEqual(['1', '2', '3']))
		expect(t.column(1, 3)).toEqual(['b', 'c', 'a'])
		expect(screen.queryByRole('dialog')).toBeNull()
	})

	it('writes the picked item of a validation list', async () => {
		const t = await workbook([['a']])
		const { row, col } = t.ids(0, 1)
		const ranges = [{ sheet: t.sheet, r0: row, c0: col, r1: row, c1: col }]
		await act(async () => {
			setValidation(t.yDoc, t.sheet, undefined, { ranges, type: 'list', f1: '"yes,no"' })
		})
		t.select(0, 1)
		act(() => grid.onDropdown?.({ r: 0, c: 1 }, { x: 0, y: 0 }))
		await t.peer((doc) => insertRows(doc, t.sheet, 0, 1))
		fireEvent.click(await screen.findByRole('menuitem', { name: 'no' }))
		await waitFor(() => expect(t.column(1, 2)).toEqual(['', 'no']))
	})

	it('gives a reader no way to edit', async () => {
		const t = await workbook([['a']], 'read')
		t.select(0, 0)
		expect([grid.readOnly, grid.onEdit, grid.onDropdown]).toEqual([true, undefined, undefined])
	})
})

describe('import pushed by the shell', () => {
	const parsed = (): ParsedXlsx => ({
		plans: [
			{
				id: generateSheetId(),
				name: 'Imported',
				rows: generateRowIds(100),
				cols: generateColIds(26),
				cells: {},
				styles: {},
				rowStyles: {},
				colStyles: {},
				rowHeights: {},
				colWidths: {},
				hiddenRows: {},
				hiddenCols: {},
				merges: {},
				hyperlinks: {},
				validations: {},
				frozen: {},
				condFormats: []
			}
		],
		styleReg: {},
		names: new Map(),
		warnings: []
	})
	class FakeWorker {
		onmessage?: (e: { data: XlsxResponse }) => void
		postMessage() {
			setTimeout(() => this.onmessage?.({ data: { ok: true, result: parsed() } }))
		}
		terminate() {}
	}
	const push = () =>
		act(async () => {
			const payload = { data: btoa('xlsx') } as Parameters<ImportHandler>[0]
			// not awaited: a failure waits for its dialog
			void pushImport(payload)
		})

	beforeEach(() => {
		jest.spyOn(console, 'error').mockImplementation(() => {})
		Object.assign(globalThis, { Worker: FakeWorker })
	})
	afterEach(() => {
		Reflect.deleteProperty(globalThis, 'Worker')
	})

	it('waits for the sync', async () => {
		const { doc, untouched, sync } = await open({ synced: false })
		await push()
		// past a few polls
		await act(() => new Promise((done) => setTimeout(done, 250)))
		expect(untouched()).toBe(true)
		expect(notifyImportComplete).not.toHaveBeenCalled()
		await sync()
		await waitFor(() => expect(notifyImportComplete.mock.calls).toEqual([[true]]))
		expect(names(doc)).toEqual(['Imported'])
	})

	it('is refused for a reader and for an old document', async () => {
		for (const o of [{ access: 'read' as const }, { doc: legacyDoc() }]) {
			const { untouched } = await open(o)
			await push()
			await waitFor(() => expect(notifyImportComplete).toHaveBeenCalledTimes(1))
			expect(notifyImportComplete.mock.calls[0]?.[0]).toBe(false)
			expect(untouched()).toBe(true)
			notifyImportComplete.mockClear()
			cleanup()
		}
	})
})

// vim: ts=4
