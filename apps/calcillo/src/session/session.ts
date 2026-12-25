// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The one place that binds a Y.Doc to the engine: Yjs changes → engine.update
// → one scheduled recalc → subscriber notification. Writes go only through crdt/mutations.

import { isDateFormat, isPercentFormat } from 'numfmt'
import * as Y from 'yjs'

import {
	eachCell,
	getSheet,
	getWorkbook,
	numFmtAt,
	readCell,
	readCodecCtx,
	readNames,
	readSheetAxis,
	readSheetOrder,
	resolveStyle
} from '../crdt/doc'
import { applyStyle, extendAxis, setCells } from '../crdt/mutations'
import { observeWorkbook } from '../crdt/observe'
import { USER_ORIGIN } from '../crdt/origins'
import { createUndo, type Undo } from '../crdt/undo'
import type { AstNode } from '../engine/ast'
import {
	type Extend,
	formulaFromInput,
	formulaToDisplay,
	idAtRank,
	type SheetAxes
} from '../engine/codec'
import { engineKey, splitEngineKey } from '../engine/deps'
import {
	type AxisChange,
	type CellChange,
	Engine,
	type EngineOptions,
	type WorkbookInput
} from '../engine/engine'
import { FUNCS } from '../engine/funcs/index'
import { isErr, type Matrix, type Scalar, topLeft, type Value } from '../engine/value'
import type { CfResult } from '../format/condfmt'
import { parseInput, quoteText } from '../format/input'
import {
	defaultFormatFor,
	editDate,
	editNumber,
	editPercent,
	formatColor,
	formatValue,
	replacesFormat
} from '../format/numfmt'
import { type CellInput, plainText } from '../model/cell'
import { type ColId, cellKey, type RowId, type SheetId, splitCellKey } from '../model/ids'
import type { ValidationRule } from '../model/records'
import type { Style } from '../model/style'
import { createRules } from './rules'
import { checkInput } from './validate'

/** What changed since the last notification; `cells` holds engine keys (SheetId + CellKey) */
export interface SessionDirty {
	sheets: Set<SheetId>
	cells: Set<string>
	/** axis, sheet order/meta, ranges, names or the style registry changed: repaint everything */
	structure: boolean
}

export interface CellDisplay {
	text: string
	value: Scalar
	style: Style
	color?: string
}

/** Runs `fn` later; returns a cancel function */
export type Scheduler = (fn: () => void) => () => void

export interface SheetSessionOptions {
	/** Fallback when the document has no `meta.locale` */
	locale: string
	/** Default: once per animation frame */
	schedule?: Scheduler
	engine?: EngineOptions
	/** Asked before every user write, undo and redo. Default: always allowed */
	canWrite?: () => boolean
}

/** What a commit came to; `error`: nothing was written */
export interface CommitResult {
	error?: string
	verbatim?: true
	/** The value was written, but breaks a rule that only warns or informs (`message` as in `Violation`) */
	notice?: { style: 'warning' | 'information'; message: string; verbatim?: true }
}

export interface SheetSession {
	yDoc: Y.Doc
	/** When false, `userStep`, `commitInput` and `undo` write nothing */
	canWrite(): boolean
	engine: Engine
	locale(): string
	sheetIds(): SheetId[]
	axis(sheetId: SheetId): SheetAxes | undefined
	input(sheetId: SheetId, row: RowId, col: ColId): CellInput | undefined
	value(sheetId: SheetId, row: RowId, col: ColId): Value
	display(sheetId: SheetId, row: RowId, col: ColId): CellDisplay
	/** Derived conditional formatting of a cell (never written); undefined when no rule applies */
	condFormat(sheetId: SheetId, row: RowId, col: ColId): CfResult | undefined
	/** The text an edit starts from, as `commitInput` reads it */
	formulaText(sheetId: SheetId, row: RowId, col: ColId): string
	/**
	 * A validation operand or list source, its relative refs shifted to the cell. A range gives its
	 * whole matrix; a cell in the virtual tail gives #REF!
	 */
	evalRule(
		expr: string,
		rule: ValidationRule,
		sheetId: SheetId,
		row: RowId | number,
		col: ColId | number
	): Value
	/** Display texts of a matrix `evalRule` read straight from a range; undefined when computed */
	rangeTexts(m: Matrix): string[][] | undefined
	/**
	 * A number is a rank (a virtual-tail cell has no id yet); '' clears the cell. `validate`
	 * checks a literal against the cell's validation rule. `error` is an i18n key, or with
	 * `verbatim` text of the document, which is shown as it is. `noSpares`: content near the last
	 * row adds no spare rows
	 */
	commitInput(
		sheetId: SheetId,
		row: RowId | number,
		col: ColId | number,
		text: string,
		opts?: { validate?: boolean; noSpares?: boolean }
	): CommitResult
	subscribe(cb: (dirty: SessionDirty) => void): () => void
	/**
	 * The date or time format a formula's result shows in while its cell sets none (`=TODAY()`,
	 * `=A1+30`); undefined for any other cell. Derived, never written
	 */
	impliedFormat(sheetId: SheetId, row: RowId, col: ColId): string | undefined
	/**
	 * A synchronous static render starts: give its conditional formats one large budget, since it
	 * cannot wait for the passes that finish an interactive paint
	 */
	beginRender(): void
	/** Some values are not up to date yet: a recalculation is due or has more slices to go */
	calculating(): boolean
	/** Resolves when nothing is left to calculate, or on `dispose` (`calculating` may stay true then) */
	settled(): Promise<void>
	undo: Undo
	dispose(): void
}

/** Milliseconds one recalculation may hold the main thread; the rest goes on in the next frame */
const SLICE_MS = 16
/** References `impliedFormat` follows from one formula to the next */
const MAX_FORMAT_HOPS = 4
/** Expression nodes one `impliedFormat` call visits: a sum of sums grows with every hop */
const MAX_FORMAT_STEPS = 1000

/**
 * Whether a peer-supplied locale is safe to use: `Intl` throws on a malformed tag, and `numfmt`
 * reads names like `constructor` off a prototype
 */
function validLocale(v: unknown): v is string {
	if (typeof v !== 'string' || !/^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(v)) return false
	try {
		return Intl.getCanonicalLocales(v).length > 0
	} catch {
		return false
	}
}

const frame: Scheduler = (fn) => {
	if (typeof requestAnimationFrame === 'function') {
		const h = requestAnimationFrame(fn)
		return () => cancelAnimationFrame(h)
	}
	const h = setTimeout(fn, 0)
	return () => clearTimeout(h)
}

export function createSheetSession(yDoc: Y.Doc, opts: SheetSessionOptions): SheetSession {
	const wb = getWorkbook(yDoc)
	const schedule = opts.schedule ?? frame
	const canWrite = opts.canWrite ?? (() => true)
	// checked once per value: every displayed cell asks
	let rawLocale: unknown
	let docLocale = opts.locale
	const locale = () => {
		const raw = wb.meta.get('locale')
		if (raw !== rawLocale) {
			rawLocale = raw
			docLocale = validLocale(raw) ? raw : opts.locale
		}
		return docLocale
	}

	const input = (sheetId: SheetId, row: RowId, col: ColId) => {
		const sh = getSheet(yDoc, sheetId)
		return sh ? readCell(sh, row, col) : undefined
	}

	const src: WorkbookInput = {
		sheetIds: () => readSheetOrder(yDoc),
		sheetName: (s) => getSheet(yDoc, s)?.name,
		axes: (s) => {
			const sh = getSheet(yDoc, s)
			return sh ? readSheetAxis(sh) : undefined
		},
		*cells(s, rows) {
			const sh = getSheet(yDoc, s)
			if (!sh) return
			if (!rows) {
				for (const [row, col, inp] of eachCell(sh)) yield [cellKey(row, col), inp]
				return
			}
			for (const row of rows) {
				const rowMap: unknown = sh.cells.get(row)
				if (!(rowMap instanceof Y.Map)) continue
				for (const col of rowMap.keys() as Iterable<ColId>) {
					const inp = readCell(sh, row, col)
					if (inp) yield [cellKey(row, col), inp]
				}
			}
		},
		input: (s, key) => {
			const { row, col } = splitCellKey(key)
			return input(s, row, col)
		},
		names: () => readNames(yDoc),
		rowHidden: (s, row) => getSheet(yDoc, s)?.hiddenRows.has(row) ?? false
	}

	const engine = new Engine({ sliceMs: SLICE_MS, ...opts.engine })
	engine.load(src)
	engine.recalc()

	const subs = new Set<(dirty: SessionDirty) => void>()
	const rules = createRules({
		yDoc,
		src,
		engine,
		schedule,
		repaint: () => {
			for (const cb of subs) cb({ sheets: new Set(), cells: new Set(), structure: false })
		}
	})

	const rangeTexts = (m: Matrix): string[][] | undefined => {
		const from = rules.rangeOf(m)
		const ax = from && src.axes(from.sheet)
		if (!from || !ax) return undefined
		return m.map((line, i) => {
			const row = ax.rows.idAt(from.range.r0 + i)
			return line.map((_, j) => {
				const col = ax.cols.idAt(from.range.c0 + j)
				return row && col ? display(from.sheet, row, col).text : ''
			})
		})
	}

	let known = new Set(readSheetOrder(yDoc))
	let pend: SessionDirty = { sheets: new Set(), cells: new Set(), structure: false }
	let cancel: (() => void) | null = null
	let scheduled = false // separate from `cancel`: a synchronous scheduler runs `tick` before returning
	let disposed = false
	let waiters: (() => void)[] = []

	const wake = () => {
		const list = waiters
		waiters = []
		for (const resolve of list) resolve()
	}

	const settled = async () => {
		// again after waking: an edit may have come in between
		while (engine.hasPending() && !disposed) {
			await new Promise<void>((resolve) => {
				waiters.push(resolve)
			})
		}
	}

	const addCell = (ek: string) => {
		pend.cells.add(ek)
		pend.sheets.add(splitEngineKey(ek).sheet)
	}

	const tick = () => {
		scheduled = false
		cancel = null
		try {
			for (const ek of engine.recalc()) addCell(ek)
			const out = pend
			pend = { sheets: new Set(), cells: new Set(), structure: false }
			rules.invalidate(out)
			for (const cb of subs) cb(out)
		} finally {
			// also when it threw: whoever waits for `settled` must not wait forever
			if (!engine.hasPending()) wake()
			else if (!scheduled && !disposed) {
				scheduled = true
				cancel = schedule(tick)
			}
		}
	}
	// the initial `recalc` is only one slice: nothing else would resume it until an edit
	if (engine.hasPending()) {
		scheduled = true
		cancel = schedule(tick)
	}

	const unobserve = observeWorkbook(yDoc, (cs) => {
		rules.resetEvals()
		const now = new Set(readSheetOrder(yDoc))
		const sheetsAdded = [...now].filter((s) => !known.has(s))
		const sheetsRemoved = [...known].filter((s) => !now.has(s))
		known = now
		const cells: CellChange[] = []
		const axisChanged: AxisChange[] = []
		const hiddenChanged: SheetId[] = []
		for (const [sheet, sc] of cs.sheets) {
			pend.sheets.add(sheet)
			const axis = sc.axis.rows || sc.axis.cols
			if (axis || sc.hidden || sc.sizes || sc.ranges || sc.meta) pend.structure = true
			if (!now.has(sheet) || sheetsAdded.includes(sheet)) continue
			for (const key of sc.cells) {
				cells.push({ sheet, key })
				pend.cells.add(engineKey(sheet, key))
			}
			for (const key of sc.styles) pend.cells.add(engineKey(sheet, key))
			if (axis) axisChanged.push({ sheet, rows: sc.rows })
			if (sc.hidden) hiddenChanged.push(sheet)
		}
		const w = cs.workbook
		if (w.order || w.names || w.styles || sheetsAdded.length || sheetsRemoved.length) {
			pend.structure = true
		}
		for (const ek of engine.update({
			cells,
			axisChanged,
			hiddenChanged,
			sheetsAdded,
			sheetsRemoved,
			...(w.names && { names: src.names() })
		})) {
			addCell(ek)
		}
		if (!scheduled) {
			scheduled = true
			cancel = schedule(tick)
		}
	})

	const impliedFormat: SheetSession['impliedFormat'] = (sheetId, row, col) => {
		let steps = MAX_FORMAT_STEPS
		/** The format an expression on `sheet` gives its result */
		const ofNode = (n: AstNode, sheet: SheetId, hops: number): string | undefined => {
			if (steps <= 0) return undefined
			steps--
			switch (n.kind) {
				case 'call': {
					const kind = Object.hasOwn(FUNCS, n.name) ? FUNCS[n.name].shows : undefined
					if (!kind) return undefined
					if (kind === 't') return 'h:mm'
					const date = defaultFormatFor('d', locale())
					return kind === 'd' ? date : `${date} h:mm`
				}
				case 'bin': {
					if (n.op !== '+' && n.op !== '-') return undefined
					const a = ofNode(n.left, sheet, hops)
					const b = ofNode(n.right, sheet, hops)
					return a && b ? undefined : (a ?? b) // date − date is a number of days
				}
				case 'unary':
					return n.op === '+' ? ofNode(n.arg, sheet, hops) : undefined
				case 'ref': {
					const at = n.sheet ?? sheet
					const numFmt = numFmtAt(yDoc, at, n.row, n.col)
					if (numFmt) return isDateFormat(numFmt) ? numFmt : undefined
					const inp = input(at, n.row, n.col)
					if (inp && 'v' in inp && inp.t === 'd') return defaultFormatFor('d', locale())
					return ofCell(inp, at, hops + 1)
				}
				default:
					return undefined
			}
		}
		const ofCell = (inp: CellInput | undefined, sheet: SheetId, hops: number) => {
			const ast = inp && 'f' in inp && hops <= MAX_FORMAT_HOPS ? rules.astOf(inp.f) : null
			return ast ? ofNode(ast, sheet, hops) : undefined
		}
		const inp = input(sheetId, row, col)
		if (!inp || !('f' in inp) || numFmtAt(yDoc, sheetId, row, col)) return undefined
		if (typeof topLeft(engine.value(sheetId, row, col)) !== 'number') return undefined
		const format = ofCell(inp, sheetId, 0)
		return steps > 0 ? format : undefined // a half-read formula could give a wrong one
	}

	const display = (sheetId: SheetId, row: RowId, col: ColId): CellDisplay => {
		const sh = getSheet(yDoc, sheetId)
		const style = sh ? resolveStyle(wb.styleReg, sh, row, col) : {}
		const value = topLeft(engine.value(sheetId, row, col))
		if (value === null) return { text: '', value, style }
		if (isErr(value)) return { text: value.err, value, style }
		const loc = locale()
		const inp = input(sheetId, row, col)
		const pattern =
			style.numFmt ??
			impliedFormat(sheetId, row, col) ??
			defaultFormatFor((inp && 'v' in inp && inp.t) || 'n', loc)
		try {
			const out: CellDisplay = { text: formatValue(pattern, value, loc), value, style }
			const color = formatColor(pattern, value)
			if (color) out.color = color
			return out
		} catch {
			return { text: formatValue('General', value, loc), value, style } // invalid stored pattern
		}
	}

	const commitInput = (
		sheetId: SheetId,
		row: RowId | number,
		col: ColId | number,
		text: string,
		opts: { validate?: boolean; noSpares?: boolean } = {}
	): CommitResult => {
		if (!canWrite()) return {}
		const ctx = readCodecCtx(yDoc, sheetId)
		const axes = ctx.axes.get(sheetId)
		if (!axes) return { error: '#REF!' }
		let cell: CellInput | null = null
		let numFmt: string | undefined
		let extend: Extend = new Map()
		let notice: CommitResult['notice']
		if (text !== '') {
			const rowAt = typeof row === 'number' ? axes.rows.idAt(row) : row
			const colAt = typeof col === 'number' ? axes.cols.idAt(col) : col
			const current = numFmtAt(yDoc, sheetId, rowAt, colAt)
			const p = parseInput(text, locale(), current)
			if ('formula' in p) {
				const r = formulaFromInput(p.formula, ctx)
				if ('error' in r) return { error: r.error }
				cell = { f: r.f }
				extend = r.extend
			} else {
				const bad = opts.validate && checkInput(session, sheetId, row, col, text, p)
				if (bad) {
					const { style, ...msg } = bad
					if (style === 'stop') {
						return { error: msg.message, ...(msg.verbatim && { verbatim: true }) }
					}
					notice = { style, ...msg }
				}
				cell = p.t ? { v: p.v, t: p.t } : { v: p.v }
				if (p.numFmt && replacesFormat(p.numFmt, current)) numFmt = p.numFmt
			}
		}
		// the cell's own tail ids join the formula's extend, so both agree on the new ids
		const rank = (axis: 'rows' | 'cols', at: string | number) =>
			typeof at === 'number' ? at : axes[axis].rankOf(at as RowId & ColId)
		const r0 = rank('rows', row)
		const c0 = rank('cols', col)
		if (!cell && (r0 >= axes.rows.length || c0 >= axes.cols.length)) return {} // tail is blank
		const rowId = r0 < 0 ? null : (idAtRank(ctx, extend, sheetId, 'rows', r0) as RowId | null)
		const colId = c0 < 0 ? null : (idAtRank(ctx, extend, sheetId, 'cols', c0) as ColId | null)
		if (!rowId || !colId) return { error: '#REF!' }
		yDoc.transact(() => {
			for (const [sid, ids] of extend) if (sid !== sheetId) extendAxis(yDoc, sid, ids)
			setCells(yDoc, sheetId, [{ row: rowId, col: colId, input: cell }], {
				extend: extend.get(sheetId),
				noSpares: opts.noSpares
			})
			if (numFmt) applyStyle(yDoc, sheetId, { r0, c0, r1: r0, c1: c0 }, { numFmt })
		}, USER_ORIGIN)
		return notice ? { notice } : {}
	}

	const undo = createUndo(yDoc, canWrite)

	const session: SheetSession = {
		yDoc,
		canWrite,
		engine,
		locale,
		sheetIds: () => readSheetOrder(yDoc),
		axis: (sheetId) => src.axes(sheetId),
		input,
		value: (sheetId, row, col) => engine.value(sheetId, row, col),
		display,
		condFormat: rules.condFormat,
		formulaText: (sheetId, row, col) => {
			const inp = input(sheetId, row, col)
			if (!inp) return ''
			if ('f' in inp) {
				const text = formulaToDisplay(inp.f, readCodecCtx(yDoc, sheetId))
				return text.startsWith('=') ? text : `=${text}`
			}
			if (!('v' in inp) || typeof inp.v === 'boolean') return plainText(inp)
			if (inp.t === 'd' && typeof inp.v === 'number') return editDate(inp.v, locale())
			const numFmt = numFmtAt(yDoc, sheetId, row, col)
			if (typeof inp.v === 'string') return quoteText(inp.v, locale(), numFmt)
			const edit = numFmt && isPercentFormat(numFmt) ? editPercent : editNumber
			return edit(inp.v, locale())
		},
		evalRule: rules.evalRule,
		rangeTexts,
		commitInput,
		subscribe: (cb) => {
			subs.add(cb)
			return () => {
				subs.delete(cb)
			}
		},
		impliedFormat,
		beginRender: rules.beginRender,
		calculating: () => engine.hasPending(),
		settled,
		undo,
		dispose: () => {
			disposed = true
			unobserve()
			cancel?.()
			cancel = null
			wake()
			rules.dispose()
			subs.clear()
			undo.destroy()
		}
	}
	return session
}

// vim: ts=4
