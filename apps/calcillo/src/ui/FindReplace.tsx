// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Find & replace side panel: scope sheet or workbook,
// search display values or formulas, match case, whole cell; replace one / all. Replacing
// always edits the cell's input text (formulas as `=…`, as in Excel) and commits it through
// `session.commitInput`, which re-parses formulas; replace-all is one transaction = one undo step.

import { Button, Checkbox, Input, NativeSelect } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { getSheet } from '../crdt/doc'
import { setCells } from '../crdt/mutations'
import type { SheetRange } from '../grid/sheet-range'
import { type DeltaOp, plainText } from '../model/cell'
import type { ColId, RowId, SheetId } from '../model/ids'
import type { SheetSession } from '../session/session'
import { userStep } from '../session/user-step'
import { SidePanel } from './SidePanel'

export interface FindReplaceProps {
	session: SheetSession
	sheetId: SheetId
	readOnly?: boolean
	getSelection(): SheetRange | null
	onJump(r: SheetRange): void
	onClose(): void
}

interface FindOpts {
	query: string
	workbook: boolean
	formulas: boolean
	matchCase: boolean
	wholeCell: boolean
}

interface Match {
	sheetId: SheetId
	/** index in the searched sheet list, then ranks: the match order */
	s: number
	r: number
	c: number
	row: RowId
	col: ColId
}

/**
 * The text an edit of the cell starts from (`=…` for formulas). A stored string is taken as it is;
 * `quoted` tells that an edit puts a `'` before it, to keep it text
 */
function inputText(
	session: SheetSession,
	sheetId: SheetId,
	row: RowId,
	col: ColId
): { text: string; quoted: boolean } {
	const text = session.formulaText(sheetId, row, col)
	const inp = session.input(sheetId, row, col)
	if (inp && 'v' in inp && typeof inp.v === 'string') {
		return { text: inp.v, quoted: text !== inp.v }
	}
	return { text, quoted: false }
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

function matches(text: string, o: FindOpts): boolean {
	const a = o.matchCase ? text : text.toLowerCase()
	const q = o.matchCase ? o.query : o.query.toLowerCase()
	return o.wholeCell ? a === q : a.includes(q)
}

/** Matches of a part of the text */
const queryRe = (o: FindOpts) => new RegExp(escapeRe(o.query), o.matchCase ? 'g' : 'gi')

/** Replacement text, or null when the input text holds no match */
function replaced(text: string, o: FindOpts, by: string): string | null {
	if (!matches(text, o)) return null
	if (o.wholeCell) return by
	return text.replace(queryRe(o), () => by)
}

/**
 * `ops` with every match in their text replaced, or null when there is none. The replacement gets
 * the attributes of the match's first character; the rest of the text keeps its own
 */
function replacedOps(ops: DeltaOp[], o: FindOpts, by: string): DeltaOp[] | null {
	const text = plainText({ rt: ops })
	if (!matches(text, o)) return null
	const found = o.wholeCell
		? [{ at: 0, end: text.length }]
		: Array.from(text.matchAll(queryRe(o)), (m) => ({
				at: m.index,
				end: m.index + m[0].length
			}))
	const out: DeltaOp[] = []
	let start = 0 // of the op, in `text`
	for (const op of ops) {
		if (typeof op.insert !== 'string') {
			out.push(op)
			continue
		}
		const end = start + op.insert.length
		let insert = ''
		let pos = start
		for (const m of found) {
			if (m.end <= pos || m.at >= end) continue
			insert += text.slice(pos, Math.max(pos, m.at))
			if (m.at >= start) insert += by
			pos = Math.min(m.end, end)
		}
		insert += text.slice(pos, end)
		if (insert) out.push({ ...op, insert })
		start = end
	}
	return out
}

/** Replace in the cell's input; null when it holds no match */
export function replaceInCell(
	session: SheetSession,
	at: Pick<Match, 'sheetId' | 'row' | 'col'>,
	o: FindOpts,
	by: string
): { error?: string } | null {
	const inp = session.input(at.sheetId, at.row, at.col)
	if (inp && 'rt' in inp) {
		const rt = replacedOps(inp.rt, o, by)
		if (!rt) return null
		if (!rt.length) return session.commitInput(at.sheetId, at.row, at.col, '')
		// not `commitInput`: typed text would lose the formatting, and could become a formula
		setCells(session.yDoc, at.sheetId, [{ row: at.row, col: at.col, input: { rt } }])
		return {}
	}
	const { text, quoted } = inputText(session, at.sheetId, at.row, at.col)
	const out = replaced(text, o, by)
	if (out === null) return null
	return session.commitInput(at.sheetId, at.row, at.col, quoted && out ? `'${out}` : out)
}

/** Every matching stored cell in sheet → row → column order */
// scans all stored cells per search; index by text if workbooks get huge
function findAll(session: SheetSession, sheetId: SheetId, o: FindOpts): Match[] {
	if (!o.query) return []
	const sheets = o.workbook ? session.sheetIds() : [sheetId]
	const out: Match[] = []
	sheets.forEach((sid, s) => {
		const sheet = getSheet(session.yDoc, sid)
		const axis = session.axis(sid)
		if (!sheet || !axis) return
		for (const [rowKey, cells] of sheet.cells) {
			const row = rowKey as RowId
			const r = axis.rows.rankOf(row)
			if (r < 0) continue
			for (const colKey of cells.keys()) {
				const col = colKey as ColId
				const c = axis.cols.rankOf(col)
				if (c < 0) continue
				const text = o.formulas
					? inputText(session, sid, row, col).text
					: session.display(sid, row, col).text
				if (matches(text, o)) out.push({ sheetId: sid, s, r, c, row, col })
			}
		}
	})
	return out.sort((a, b) => a.s - b.s || a.r - b.r || a.c - b.c)
}

export function FindReplace({
	session,
	sheetId,
	readOnly,
	getSelection,
	onJump,
	onClose
}: FindReplaceProps) {
	const { t } = useTranslation()
	const [query, setQuery] = React.useState('')
	const [by, setBy] = React.useState('')
	const [workbook, setWorkbook] = React.useState(false)
	const [formulas, setFormulas] = React.useState(false)
	const [matchCase, setMatchCase] = React.useState(false)
	const [wholeCell, setWholeCell] = React.useState(false)
	const [msg, setMsg] = React.useState('')
	const findRef = React.useRef<HTMLInputElement>(null)
	React.useEffect(() => findRef.current?.focus(), [])

	const opts: FindOpts = { query, workbook, formulas, matchCase, wholeCell }
	// replacing edits input text, so it searches that whatever "Look in" says
	const replaceOpts: FindOpts = { ...opts, formulas: true }

	/** Index of the selection's cell in `list` when it is a match, else -1 */
	const current = (list: Match[]) => {
		const sel = getSelection()
		if (!sel) return -1
		return list.findIndex(
			(m) => m.sheetId === sel.sheetId && m.r === sel.range.r0 && m.c === sel.range.c0
		)
	}

	const next = (list = findAll(session, sheetId, opts)) => {
		if (!list.length) return setMsg(query ? t('No matches.') : '')
		const sel = getSelection()
		const order = workbook ? session.sheetIds() : [sheetId]
		const s = sel ? order.indexOf(sel.sheetId) : -1
		const r = sel?.range.r0 ?? -1
		const c = sel?.range.c0 ?? -1
		const at = list.find((m) => m.s > s || (m.s === s && (m.r > r || (m.r === r && m.c > c))))
		const m = at ?? (list[0] as Match) // wrap around
		setMsg(t('{{n}} of {{total}}', { n: list.indexOf(m) + 1, total: list.length }))
		onJump({ sheetId: m.sheetId, range: { r0: m.r, c0: m.c, r1: m.r, c1: m.c } })
	}

	const commit = (list: Match[]) => {
		let done = 0
		let failed = 0
		userStep(session, sheetId, null, () => {
			for (const m of list) {
				const res = replaceInCell(session, m, replaceOpts, by)
				if (!res) continue
				if (res.error) failed++
				else done++
			}
		})
		return { done, failed }
	}

	const replaceOne = () => {
		const list = findAll(session, sheetId, replaceOpts)
		const i = current(list)
		if (i >= 0) {
			const { failed } = commit([list[i] as Match])
			if (failed) return setMsg(t('The replacement is not a valid formula.'))
		}
		next(findAll(session, sheetId, opts))
	}

	const replaceAll = () => {
		const { done, failed } = commit(findAll(session, sheetId, replaceOpts))
		setMsg(
			failed
				? t('Replaced {{n}} cells; {{failed}} skipped (invalid formula).', {
						n: done,
						failed
					})
				: t('Replaced {{n}} cells.', { n: done })
		)
	}

	return (
		<SidePanel title={readOnly ? t('Find') : t('Find and replace')} onClose={onClose}>
			<Input
				ref={findRef}
				size="sm"
				aria-label={t('Find')}
				placeholder={t('Find')}
				value={query}
				onChange={(e) => {
					setQuery(e.target.value)
					setMsg('')
				}}
				onKeyDown={(e) => {
					if (e.key === 'Enter') next()
					if (e.key === 'Escape') onClose()
				}}
			/>
			{!readOnly && (
				<Input
					size="sm"
					aria-label={t('Replace with')}
					placeholder={t('Replace with')}
					value={by}
					onChange={(e) => setBy(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === 'Enter') replaceOne()
						if (e.key === 'Escape') onClose()
					}}
				/>
			)}
			<NativeSelect
				size="sm"
				aria-label={t('Search in')}
				value={workbook ? 'workbook' : 'sheet'}
				onChange={(e) => setWorkbook(e.target.value === 'workbook')}
			>
				<option value="sheet">{t('This sheet')}</option>
				<option value="workbook">{t('Whole workbook')}</option>
			</NativeSelect>
			<NativeSelect
				size="sm"
				aria-label={t('Look in')}
				value={formulas ? 'formulas' : 'values'}
				onChange={(e) => setFormulas(e.target.value === 'formulas')}
			>
				<option value="values">{t('Values')}</option>
				<option value="formulas">{t('Formulas')}</option>
			</NativeSelect>
			<Checkbox
				label={t('Match case')}
				checked={matchCase}
				onChange={(e) => setMatchCase(e.target.checked)}
			/>
			<Checkbox
				label={t('Match entire cell')}
				checked={wholeCell}
				onChange={(e) => setWholeCell(e.target.checked)}
			/>
			<div className="c-hbox g-1">
				<Button color="primary" disabled={!query} onClick={() => next()}>
					{t('Find next')}
				</Button>
			</div>
			{!readOnly && (
				<div className="c-hbox g-1">
					<Button disabled={!query} onClick={replaceOne}>
						{t('Replace')}
					</Button>
					<Button disabled={!query} onClick={replaceAll}>
						{t('Replace all')}
					</Button>
				</div>
			)}
			{/* always there: a live region must exist before its text changes */}
			<small className="text-muted" role="status">
				{msg}
			</small>
		</SidePanel>
	)
}

// vim: ts=4
