/** @jest-environment jsdom */
// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The React UI on a real session: that the controls reach the document and have distinct names.
// `app.tsx` is booted in `app.test.tsx`, with the grid and `EmbedApp.tsx`, which need a canvas, faked

import '../i18n'

import { DialogContainer, Toasts } from '@cloudillo/react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as React from 'react'
import * as Y from 'yjs'

import { ensureWorkbook, getSheet, readNames, readSheetOrder } from '../crdt/doc'
import { addName, addSheet } from '../crdt/mutations'
import { Editor, type EditorProps } from '../grid/Editor'
import type { SheetRange } from '../grid/sheet-range'
import { iconShape, safeLinkUrl } from '../layout/cells'
import { type ColId, generateRuleId, type RowId, type SheetId } from '../model/ids'
import { resolveTabColor } from '../model/palette'
import { idRangeToRank, type RankRange, rankRangeToId } from '../model/range'
import { createSheetSession, type SheetSession } from '../session/session'
import { CondFormatPanel } from '../ui/CondFormatPanel'
import { FindReplace } from '../ui/FindReplace'
import { FormulaBar } from '../ui/FormulaBar'
import { HyperlinkDialog, withScheme } from '../ui/HyperlinkDialog'
import { NamedRangesPanel } from '../ui/NamedRangesPanel'
import { OverflowToolbar } from '../ui/OverflowToolbar'
import { RangeRow } from '../ui/rule-panel'
import { SheetTabs } from '../ui/SheetTabs'
import { SortDialog } from '../ui/SortDialog'
import { ValidationPanel } from '../ui/ValidationPanel'

// ESM has no `jest` global, and `@jest/globals` is not a dependency here
const { jest } = import.meta as unknown as {
	jest: typeof globalThis.jest & {
		/** Missing from @types/jest */
		unstable_mockModule(name: string, factory: () => unknown): void
	}
}

// jest's ESM loader finds no named exports in the UMD build of svg2pdf.js; nothing is exported here
jest.unstable_mockModule('svg2pdf.js', () => ({ svg2pdf: () => {} }))
const { PdfExportDialog } = await import('../ui/PdfExportDialog')
const { DocMenu } = await import('../ui/DocMenu')
const { TAB_COLORS } = await import('../ui/menus')
Object.assign(globalThis, { __APP_VERSION__: '1.2.3' }) // esbuild's define

// what jsdom lacks
Element.prototype.scrollIntoView ??= () => {}
globalThis.CSS ??= { escape: (s: string) => s } as unknown as typeof CSS

const BUTTON_DELAY = 250

let session: SheetSession
let sheet: SheetId

beforeEach(() => {
	const yDoc = new Y.Doc()
	ensureWorkbook(yDoc, 'en')
	sheet = readSheetOrder(yDoc)[0] as SheetId
	session = createSheetSession(yDoc, {
		locale: 'en',
		schedule: (fn) => {
			fn()
			return () => {}
		}
	})
})
afterEach(() => {
	cleanup()
	session.dispose()
})

const button = (name: string | RegExp) => screen.getByRole('button', { name })
/** The library's Button calls `onClick` a moment later, after its click animation */
const press = async (name: string | RegExp) => {
	fireEvent.click(button(name))
	await act(() => new Promise((done) => setTimeout(done, BUTTON_DELAY)))
}
const combo = (name: string) => screen.getByRole<HTMLSelectElement>('combobox', { name })

describe('SheetTabs', () => {
	it('every colour of the tab menu has a value', () => {
		for (const { color } of TAB_COLORS) {
			expect(resolveTabColor(color)).toMatch(/^#[0-9A-F]{6}$/)
		}
		expect(resolveTabColor('var(--palette-constructor)')).toBeUndefined()
		expect(resolveTabColor('#123456')).toBe('#123456')
	})

	function Tabs({ readOnly }: { readOnly?: boolean }) {
		const [active, setActive] = React.useState(sheet)
		const [, rerender] = React.useReducer((n: number) => n + 1, 0)
		React.useEffect(() => session.subscribe(rerender), [])
		return (
			<>
				<SheetTabs
					session={session}
					sheets={readSheetOrder(session.yDoc)}
					sheetId={active}
					readOnly={readOnly}
					onSelect={setActive}
				/>
				<DialogContainer />
			</>
		)
	}
	const names = () => readSheetOrder(session.yDoc).map((id) => getSheet(session.yDoc, id)?.name)
	const rename = (from: string, to: string) => {
		fireEvent.doubleClick(screen.getByRole('tab', { name: from }))
		const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Sheet name' })
		fireEvent.change(input, { target: { value: to } })
		fireEvent.submit(input.form as HTMLFormElement)
	}

	it('adds and renames sheets, and refuses a name in use', async () => {
		render(<Tabs />)
		await press('Add sheet')
		expect(names()).toEqual(['Sheet1', 'Sheet2'])
		expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Sheet2')
		rename('Sheet2', 'Costs')
		expect(names()).toEqual(['Sheet1', 'Costs'])
		rename('Costs', 'sheet1')
		await waitFor(() =>
			expect(screen.getByText('A sheet with this name already exists')).toBeTruthy()
		)
		expect(names()).toEqual(['Sheet1', 'Costs'])
	})

	it('shows the name of a sheet to delete as text, not as Markdown', async () => {
		const name = '![x](https://evil.example/p.png)'
		addSheet(session.yDoc, name)
		render(<Tabs />)
		fireEvent.contextMenu(screen.getByRole('tab', { name }))
		fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
		await waitFor(() => expect(screen.getByText(/^Delete “/)).toBeTruthy())
		expect(screen.getByText(/^Delete “/).textContent).toContain(name)
		expect(document.querySelector('img')).toBeNull()
		fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
		await waitFor(() => expect(names()).toEqual(['Sheet1']))
	})

	it('neither deletes nor renames once the document turned read-only', async () => {
		addSheet(session.yDoc, 'Two')
		const { rerender } = render(<Tabs />)
		fireEvent.contextMenu(screen.getByRole('tab', { name: 'Two' }))
		fireEvent.click(screen.getByRole('menuitem', { name: 'Delete' }))
		await waitFor(() => expect(screen.getByText(/^Delete “/)).toBeTruthy())
		rerender(<Tabs readOnly />)
		fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
		await waitFor(() => expect(screen.queryByText(/^Delete “/)).toBeNull())
		await act(async () => {})
		expect(names()).toEqual(['Sheet1', 'Two'])

		rerender(<Tabs />)
		fireEvent.doubleClick(screen.getByRole('tab', { name: 'Two' }))
		rerender(<Tabs readOnly />)
		const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Sheet name' })
		fireEvent.change(input, { target: { value: 'New' } })
		fireEvent.submit(input.form as HTMLFormElement)
		expect(names()).toEqual(['Sheet1', 'Two'])
	})

	it('has no live region inside the tablist', () => {
		render(<Tabs />)
		expect(screen.getByRole('tablist').querySelector('[role="status"]')).toBeNull()
	})

	it('has no rename for readers', () => {
		render(<Tabs readOnly />)
		fireEvent.doubleClick(screen.getByRole('tab', { name: 'Sheet1' }))
		expect(screen.queryByRole('textbox')).toBeNull()
		expect(screen.queryByRole('button', { name: 'Add sheet' })).toBeNull()
	})

	it('leaves the right-click of readers to the browser', () => {
		render(<Tabs readOnly />)
		// false = `preventDefault` was called
		expect(fireEvent.contextMenu(screen.getByRole('tab', { name: 'Sheet1' }))).toBe(true)
		expect(screen.queryByRole('menu')).toBeNull()
		cleanup()
		render(<Tabs />)
		expect(fireEvent.contextMenu(screen.getByRole('tab', { name: 'Sheet1' }))).toBe(false)
	})
})

describe('OverflowToolbar', () => {
	const { ResizeObserver } = globalThis
	const offsetTop = Object.getOwnPropertyDescriptor(
		HTMLElement.prototype,
		'offsetTop'
	) as PropertyDescriptor
	/** jsdom has no layout: the group with the text "Three" is on line `lastTop` */
	const show = (lastTop: number) => {
		Object.defineProperty(HTMLElement.prototype, 'offsetTop', {
			configurable: true,
			get(this: HTMLElement) {
				return this.textContent === 'Three' ? lastTop : 0
			}
		})
		const groups = ['One', 'Two', 'Three'].map((name) => (
			<button key={name} type="button">
				{name}
			</button>
		))
		render(<OverflowToolbar groups={groups} />)
	}
	beforeEach(() => {
		globalThis.ResizeObserver = class {
			observe() {}
			unobserve() {}
			disconnect() {}
		}
	})
	afterEach(() => {
		globalThis.ResizeObserver = ResizeObserver
		Object.defineProperty(HTMLElement.prototype, 'offsetTop', offsetTop)
	})

	it('moves what does not fit behind a More button', () => {
		show(36)
		const more = button('More')
		const panel = document.getElementById(more.getAttribute('aria-controls') ?? '')
		expect(panel?.textContent).toBe('Three')
		expect(panel?.hidden).toBe(true)
		fireEvent.click(more)
		expect(panel?.hidden).toBe(false)
		expect(more.getAttribute('aria-expanded')).toBe('true')
		fireEvent.keyDown(panel?.querySelector('button') as HTMLElement, { key: 'Escape' })
		expect(panel?.hidden).toBe(true)
		expect(document.activeElement).toBe(more)
	})

	it('has no More button when everything fits', () => {
		show(0)
		expect(screen.queryByRole('button', { name: 'More' })).toBeNull()
	})
})

describe('cell input', () => {
	type Input = Pick<EditorProps, 'text' | 'onChange' | 'onCommit' | 'onCancel'> &
		Pick<EditorProps, 'caret' | 'isName'>
	const inputs: [string, (p: Input) => React.ReactNode][] = [
		['Formula', (p) => <FormulaBar nameBox="A1" onFocus={() => {}} {...p} />],
		['Cell editor', (p) => <Editor {...p} />]
	]

	it.each(inputs)('%s: Enter commits what was typed, Escape cancels', (name, show) => {
		const onCommit = jest.fn()
		const onCancel = jest.fn()
		function Host() {
			const [text, setText] = React.useState('')
			return show({ text, onChange: setText, onCommit: (m) => onCommit(text, m), onCancel })
		}
		render(<Host />)
		const box = screen.getByRole('textbox', { name })
		act(() => box.focus())
		fireEvent.change(box, { target: { value: 'hello' } })
		fireEvent.keyDown(box, { key: 'Enter' })
		expect(onCommit.mock.calls).toEqual([['hello', 'down']])
		expect(onCancel).not.toHaveBeenCalled()
		fireEvent.keyDown(box, { key: 'Escape' })
		expect(onCancel).toHaveBeenCalledTimes(1)
		expect(onCommit).toHaveBeenCalledTimes(1)
	})

	it.each(inputs)(
		'%s: Enter commits a defined name, not the function it starts',
		(name, show) => {
			const onCommit = jest.fn()
			function Host({ isName }: Pick<EditorProps, 'isName'>) {
				const [text, setText] = React.useState('=A1*Count')
				const [caret, setCaret] = React.useState(text.length)
				const onChange = (t: string, c: number) => {
					setText(t)
					setCaret(c)
				}
				return show({ text, caret, isName, onChange, onCommit, onCancel: () => {} })
			}
			const enter = () => {
				const box = screen.getByRole<HTMLTextAreaElement>('textbox', { name })
				act(() => box.focus())
				act(() => box.setSelectionRange(box.value.length, box.value.length))
				fireEvent.keyDown(box, { key: 'Enter' })
				return box.value
			}
			render(<Host isName={(w) => w === 'Count'} />)
			expect(enter()).toBe('=A1*Count')
			expect(onCommit.mock.calls).toEqual([['down']])
			cleanup()
			render(<Host />)
			expect(enter()).toBe('=A1*COUNT(')
			expect(onCommit).toHaveBeenCalledTimes(1)
		}
	)
})

it('the name box says when it finds nothing', () => {
	const noop = () => {}
	render(
		<>
			<FormulaBar
				nameBox="A1"
				text=""
				onFocus={noop}
				onChange={noop}
				onCommit={noop}
				onCancel={noop}
				onNameBox={(text) => text === 'B2'}
			/>
			<Toasts />
		</>
	)
	const box = screen.getByRole<HTMLInputElement>('textbox', { name: 'Name box' })
	const enter = (value: string) => {
		act(() => box.focus())
		fireEvent.change(box, { target: { value } })
		fireEvent.keyDown(box, { key: 'Enter' })
	}
	enter('B2')
	expect(screen.queryByText('No such cell, range or name')).toBeNull()
	enter('nope')
	expect(screen.getByText('No such cell, range or name')).toBeTruthy()
	expect(box.getAttribute('aria-invalid')).toBe('true')
	expect(box.value).toBe('nope')
})

it('SortDialog: sorts by the keys added, each named apart', async () => {
	const onSort = jest.fn()
	const range = { r0: 0, c0: 1, r1: 5, c1: 3 }
	render(<SortDialog range={range} onSort={onSort} onClose={() => {}} />)
	await press('Add sort key')
	fireEvent.change(combo('Sort key 2: Sort by'), { target: { value: '3' } })
	fireEvent.change(combo('Sort key 2: Order'), { target: { value: 'desc' } })
	expect(combo('Sort key 1: Sort by').value).toBe('1')
	expect(combo('Sort key 1: Order').value).toBe('asc')
	expect(button('Sort key 2: Remove').textContent).toBe('Remove')
	await press('Sort')
	expect(onSort.mock.calls).toEqual([[[{ col: 1 }, { col: 3, desc: true }], false]])
})

describe('PdfExportDialog', () => {
	const scope = (range: RankRange) => {
		render(
			<PdfExportDialog
				session={session}
				sheetId={sheet}
				selection={{ sheetId: sheet, range }}
				onClose={() => {}}
			/>
		)
		return combo('Range').selectedOptions[0]?.textContent
	}
	it('offers a selection of several cells first', () => {
		expect(scope({ r0: 0, c0: 0, r1: 3, c1: 1 })).toBe('Current selection')
	})
	it('takes a single cell for no selection', () => {
		expect(scope({ r0: 2, c0: 2, r1: 2, c1: 2 })).toBe('Current sheet')
	})
})

describe('DocMenu', () => {
	const open = (synced: boolean, readOnly = false) => {
		render(<DocMenu session={session} readOnly={readOnly} isSynced={() => synced} />)
		fireEvent.click(document.querySelector('summary') as HTMLElement)
	}
	const item = (name: RegExp) => screen.queryByRole<HTMLButtonElement>('menuitem', { name })

	it('has the version, and an import that needs the server', () => {
		open(false)
		expect(screen.getByText('Calcillo v1.2.3')).toBeTruthy()
		expect(item(/^Import xlsx/)?.disabled).toBe(true)
		expect(screen.getByText('Connect to the server to import')).toBeTruthy()
		cleanup()
		open(true)
		expect(item(/^Import xlsx/)?.disabled).toBe(false)
	})

	it('has no import for readers', () => {
		open(true, true)
		expect(item(/^Download as xlsx/)).toBeTruthy()
		expect(item(/^Import xlsx/)).toBeNull()
	})
})

describe('NamedRangesPanel', () => {
	const panel = (readOnly: boolean, onCopyLink?: (nav: string) => void) => (
		<>
			<NamedRangesPanel
				session={session}
				sheetId={sheet}
				readOnly={readOnly}
				getSelection={() => null}
				onJump={() => {}}
				onCopyLink={onCopyLink}
				onClose={() => {}}
			/>
			<DialogContainer />
		</>
	)
	const show = (onCopyLink?: (nav: string) => void) => render(panel(true, onCopyLink))
	const addCosts = () => {
		const ax = session.axis(sheet)
		const range = ax && rankRangeToId(sheet, { r0: 0, c0: 0, r1: 1, c1: 1 }, ax.rows, ax.cols)
		if (!range) throw new Error('no range')
		return addName(session.yDoc, 'Costs', range)
	}

	it.each([
		[false, 'Sums'],
		[true, 'Costs']
	])('a rename confirmed after access was lost (%s) leaves %s', async (lost, expected) => {
		const id = addCosts()
		const { rerender } = render(panel(false))
		await press('Costs: Rename')
		const input = await screen.findByRole<HTMLInputElement>('textbox')
		fireEvent.change(input, { target: { value: 'Sums' } })
		rerender(panel(lost))
		await press('OK')
		expect(readNames(session.yDoc).get(id)?.name).toBe(expected)
	})

	it('copies an embed link by name, for readers too', async () => {
		const id = addCosts()
		const onCopyLink = jest.fn()
		show(onCopyLink)
		await press('Costs: Copy embed link')
		expect(onCopyLink.mock.calls).toEqual([[`name:${id}`]])
		cleanup()
		show()
		expect(screen.queryByRole('button', { name: /Copy embed link/ })).toBeNull()
	})
})

describe('FindReplace', () => {
	let second: SheetId
	let jumps: string[]
	const NAMES = ['A', 'B', 'C']
	const put = (id: SheetId, r: number, c: number, text: string) => {
		expect(session.commitInput(id, r, c, text)).toEqual({})
	}
	const text = (id: SheetId, r: number, c: number) => {
		const ax = session.axis(id)
		return session.formulaText(id, ax?.rows.idAt(r) as RowId, ax?.cols.idAt(c) as ColId)
	}
	const status = () => screen.getByRole('status').textContent
	const fill = (name: string, value: string) =>
		fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } })

	/** The panel, with a selection that follows its jumps; starts at the end of row 1 */
	const open = (readOnly = false) => {
		let sel: SheetRange = { sheetId: sheet, range: { r0: 0, c0: 25, r1: 0, c1: 25 } }
		jumps = []
		render(
			<FindReplace
				session={session}
				sheetId={sheet}
				readOnly={readOnly}
				getSelection={() => sel}
				onJump={(r) => {
					sel = r
					const { r0, c0 } = r.range
					jumps.push(`${r.sheetId === sheet ? 1 : 2}!${NAMES[c0]}${r0 + 1}`)
				}}
				onClose={() => {}}
			/>
		)
	}
	beforeEach(() => {
		second = addSheet(session.yDoc, 'Sheet2')
		// stored out of order
		put(second, 0, 0, 'cat')
		put(sheet, 2, 0, 'cat')
		put(sheet, 1, 2, 'Cat')
		put(sheet, 1, 0, 'a cat')
		put(sheet, 0, 0, 'cat')
		put(sheet, 0, 1, 'dog')
	})

	it('goes row by row and wraps around, on this sheet only', async () => {
		open()
		fill('Find', 'cat')
		const seen: (string | null)[] = []
		for (let i = 0; i < 4; i++) {
			await press('Find next')
			seen.push(status())
		}
		expect(jumps).toEqual(['1!A2', '1!C2', '1!A3', '1!A1'])
		expect(seen).toEqual(['2 of 4', '3 of 4', '4 of 4', '1 of 4'])
		fill('Find', 'bird')
		await press('Find next')
		expect(status()).toBe('No matches.')
		expect(jumps).toHaveLength(4)
	})

	it('goes on to the next sheet in the whole workbook', async () => {
		open()
		fill('Find', 'cat')
		fireEvent.change(combo('Search in'), { target: { value: 'workbook' } })
		for (let i = 0; i < 5; i++) await press('Find next')
		expect(jumps).toEqual(['1!A2', '1!C2', '1!A3', '2!A1', '1!A1'])
		expect(status()).toBe('1 of 5')
	})

	it('replaces all matches as one undo step', async () => {
		open()
		fill('Find', 'cat')
		fill('Replace with', 'cow')
		await press('Replace all')
		expect(status()).toBe('Replaced 4 cells.')
		const cells = () => [
			text(sheet, 0, 0),
			text(sheet, 1, 0),
			text(sheet, 1, 2),
			text(sheet, 2, 0)
		]
		expect(cells()).toEqual(['cow', 'a cow', 'cow', 'cow'])
		expect(text(second, 0, 0)).toBe('cat')
		session.undo.undo()
		expect(cells()).toEqual(['cat', 'a cat', 'Cat', 'cat'])
		expect(text(sheet, 0, 1)).toBe('dog') // the step before is still there

		fireEvent.change(combo('Search in'), { target: { value: 'workbook' } })
		await press('Replace all')
		expect(status()).toBe('Replaced 5 cells.')
		expect(text(second, 0, 0)).toBe('cow')
	})

	it('skips what would become an invalid formula', async () => {
		put(sheet, 4, 0, '=SUM(1,2)')
		put(sheet, 5, 0, 'x(1,')
		open()
		fill('Find', '(1,')
		fill('Replace with', '((')
		await press('Replace all')
		expect(status()).toBe('Replaced 1 cells; 1 skipped (invalid formula).')
		expect([text(sheet, 4, 0), text(sheet, 5, 0)]).toEqual(['=SUM(1,2)', 'x(('])
	})

	it('has no replace controls for readers', () => {
		open(true)
		expect(screen.getByRole('textbox', { name: 'Find' })).toBeTruthy()
		expect(screen.queryByRole('textbox', { name: 'Replace with' })).toBeNull()
		expect(screen.queryByRole('button', { name: /Replace/ })).toBeNull()
	})
})

describe('RangeRow', () => {
	it('is a button only when there is a range to select', () => {
		const onJump = jest.fn()
		render(<RangeRow title="Costs" sub="A1:B2" onJump={onJump} />)
		fireEvent.click(button(/Costs/))
		expect(onJump).toHaveBeenCalledTimes(1)
		cleanup()
		render(<RangeRow title="Costs" sub="Broken reference" broken />)
		expect(screen.getByText('Costs')).toBeTruthy()
		expect(screen.queryByRole('button')).toBeNull()
	})
})

describe('ValidationPanel', () => {
	const panel = (readOnly = false) => (
		<>
			<ValidationPanel
				session={session}
				sheetId={sheet}
				readOnly={readOnly}
				getSelection={() => ({ sheetId: sheet, range: { r0: 0, c0: 0, r1: 3, c1: 0 } })}
				onJump={() => {}}
				onClose={() => {}}
			/>
			<DialogContainer />
		</>
	)
	const show = (readOnly = false) => render(panel(readOnly))
	const rules = () => [...(getSheet(session.yDoc, sheet)?.validations.values() ?? [])]
	const type = (name: string, value: string) =>
		fireEvent.change(screen.getByRole('textbox', { name }), { target: { value } })
	const commit = (text: string) => {
		let res: { error?: string } = {}
		act(() => {
			res = session.commitInput(sheet, 0, 0, text, { validate: true })
		})
		return res
	}

	it('adds a list for the selection, and edits it', async () => {
		show()
		await press('New rule')
		await press('Add')
		expect(screen.getByRole('alert').textContent).toBe('Enter at least one item')
		type('Items', 'yes\nno')
		await press('Add')
		expect(rules()).toMatchObject([{ type: 'list', f1: '"yes,no"', allowBlank: true }])
		expect(commit('maybe').error).toBeTruthy()
		expect(commit('yes').error).toBeUndefined()

		await press(/, A1:A4: Edit$/)
		fireEvent.change(combo('Rule type'), { target: { value: 'whole' } })
		type('Value', '1')
		type('Upper value', '5')
		type('Alert message', '1 to 5, please')
		await press('Save')
		expect(rules()).toHaveLength(1)
		expect(commit('9')).toMatchObject({ error: '1 to 5, please' })
		expect(commit('3').error).toBeUndefined()
	})

	it('deletes a rule that blocks input', async () => {
		const ax = session.axis(sheet)
		const range = ax && rankRangeToId(sheet, { r0: 0, c0: 0, r1: 9, c1: 0 }, ax.rows, ax.cols)
		if (!range) throw new Error('no range')
		// as the upgrade of an old document writes it
		getSheet(session.yDoc, sheet)?.validations.set(generateRuleId(), {
			ranges: [range],
			type: 'whole',
			op: 'ge',
			f1: '10'
		})
		expect(commit('1').error).toBeTruthy()
		show()
		await press(/, A1:A10: Delete$/)
		await waitFor(() =>
			expect(screen.getByText('Delete this data validation rule?')).toBeTruthy()
		)
		fireEvent.click(screen.getAllByRole('button', { name: 'Delete' }).at(-1) as HTMLElement)
		await waitFor(() => expect(rules()).toEqual([]))
		expect(commit('1').error).toBeUndefined()
	})

	it('deletes nothing once the document turned read-only', async () => {
		const { rerender } = show()
		await press('New rule')
		type('Items', 'yes')
		await press('Add')
		await press(/, A1:A4: Delete$/)
		const question = 'Delete this data validation rule?'
		await waitFor(() => expect(screen.getByText(question)).toBeTruthy())
		rerender(panel(true))
		fireEvent.click(screen.getByRole('button', { name: 'Delete' }))
		await waitFor(() => expect(screen.queryByText(question)).toBeNull())
		await act(async () => {})
		expect(rules()).toHaveLength(1)
	})

	it('lists an unknown rule, and nothing to edit for readers', () => {
		const ax = session.axis(sheet)
		const range = ax && rankRangeToId(sheet, { r0: 0, c0: 0, r1: 0, c1: 0 }, ax.rows, ax.cols)
		const validations = getSheet(session.yDoc, sheet)?.validations
		validations?.set(generateRuleId(), { ranges: [range], type: 'new' } as never)
		validations?.set(generateRuleId(), { ranges: 'x', type: 'list' } as never)
		show()
		expect(screen.getAllByText('Unknown rule')).toHaveLength(1)
		expect(screen.queryByRole('button', { name: /Edit/ })).toBeNull()
		expect(button('Unknown rule, A1: Delete')).toBeTruthy()
		cleanup()
		show(true)
		expect(screen.getAllByText('Unknown rule')).toHaveLength(1)
		expect(screen.queryByRole('button', { name: /Delete/ })).toBeNull()
		expect(screen.queryByRole('button', { name: 'New rule' })).toBeNull()
	})
})

describe('CondFormatPanel', () => {
	const range = { r0: 0, c0: 0, r1: 3, c1: 1 }
	const show = () =>
		render(
			<CondFormatPanel
				session={session}
				sheetId={sheet}
				getSelection={() => ({ sheetId: sheet, range })}
				onJump={() => {}}
				onClose={() => {}}
			/>
		)

	it('stores a new rule for the selection', async () => {
		show()
		await press('New rule')
		fireEvent.change(screen.getByRole('textbox', { name: 'Value' }), {
			target: { value: '12' }
		})
		await press('Add')
		const rules = getSheet(session.yDoc, sheet)?.condFormats.toArray() ?? []
		expect(rules).toHaveLength(1)
		expect(rules[0]).toMatchObject({ kind: 'value', op: 'gt', a: '12' })
		const ax = session.axis(sheet)
		const stored = rules[0]?.ranges.map((r) => ax && idRangeToRank(r, ax.rows, ax.cols))
		expect(stored).toEqual([range])
	})

	it('previews an icon set with the icons of the grid', async () => {
		const { container } = show()
		await press('New rule')
		fireEvent.change(combo('Rule type'), { target: { value: 'iconSet' } })
		const fills = () =>
			Array.from(container.querySelectorAll('svg[data-cf-icon] > *'), (el) =>
				el.getAttribute('fill')
			)
		const box = { x: 0, y: 0, h: 20, style: {} }
		const want = (['arrowDown', 'arrowSide', 'arrowUp'] as const).map(
			(n) => iconShape(box, n)?.fill
		)
		expect(fills()).toEqual(want)
		fireEvent.click(screen.getByRole('checkbox', { name: 'Reverse icon order' }))
		expect(fills()).toEqual(want.reverse())
	})

	it('names the controls of each colour stop apart', async () => {
		show()
		await press('New rule')
		fireEvent.change(combo('Rule type'), { target: { value: 'colorScale' } })
		for (const n of [1, 2]) {
			expect(screen.getByLabelText(`Colour ${n}`)).toBeTruthy()
			fireEvent.change(combo(`Threshold ${n}`), { target: { value: 'num' } })
			expect(screen.getByLabelText(`Threshold ${n}: Value`)).toBeTruthy()
		}
	})
})

it('HyperlinkDialog: describes the address by its warning', () => {
	render(<HyperlinkDialog onSave={() => {}} onClose={() => {}} />)
	const description = 'Only http, https and mailto links can be opened.'
	const status = screen.getByRole('status')
	const type = (value: string) =>
		fireEvent.change(screen.getByRole('textbox', { name: 'Address' }), { target: { value } })
	type('javascript:alert(1)')
	expect(status.textContent).toBe(description)
	expect(screen.getByRole('textbox', { name: 'Address', description })).toBeTruthy()
	type('example.com')
	expect(status.textContent).toBe('')
	expect(screen.getByRole('textbox', { name: 'Address', description: '' })).toBeTruthy()
})

test.each([
	['example.com', 'https://example.com', true],
	['example.com:8080/x', 'https://example.com:8080/x', true],
	['localhost:3000', 'https://localhost:3000', true],
	['mailto:a@b.c', 'mailto:a@b.c', true],
	['tel:123', 'tel:123', false],
	['https://x.y', 'https://x.y', true],
	['javascript:alert(1)', 'javascript:alert(1)', false]
])('the link %s is stored as %s', (typed, stored, safe) => {
	expect(withScheme(typed)).toBe(stored)
	expect(!!safeLinkUrl(stored)).toBe(safe)
})

// vim: ts=4
