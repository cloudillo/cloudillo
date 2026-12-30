// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Embed `view` mode: the nav's range painted bare (no headers, scrollbars or chrome) at the
// host's scale, and its view reported. Interactive embeds open hyperlinks on click, and with
// `editable` also select cells of the range and edit their values (`edit.ts`); static ones take
// no input.

import { getAppBus } from '@cloudillo/core'
import { useEmbedLayout, useViewReport } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { readCodecCtx, readNames } from '../crdt/doc'
import { findNameId } from '../engine/deps'
import { COMMIT_MOVES, type CommitMove, Editor } from '../grid/Editor'
import { loadSheetFonts } from '../grid/fonts'
import { isTypedKey, keyAction, tabRelease } from '../grid/keyboard'
import { paintOutline } from '../grid/overlay'
import { canvasMeasure, fontOf, paintGrid, readTheme } from '../grid/paint'
import { openLink } from '../grid/pointer'
import type { CellPos, CellRef } from '../grid/selection'
import { type EditBuffer, useEditBuffer } from '../grid/useEditBuffer'
import { type GridView, HEADER_H, HEADER_W } from '../grid/viewport'
import { layoutCell, linkAt, linkTip, type SheetGeometry } from '../layout/cells'
import { sheetGeometry } from '../layout/sheet-geometry'
import { formatCellA1 } from '../model/a1'
import type { IdRange, RankRange } from '../model/range'
import type { SheetSession } from '../session/session'
import {
	cellAt,
	cellText,
	commitCell,
	firstCell,
	keepExtent,
	locate,
	refAt,
	stepCell,
	undoEdit
} from './edit'
import {
	buildEmbedReport,
	type EmbedTarget,
	naturalSize,
	paintedRank,
	rankOf,
	resolveEmbedNav
} from './view'

/**
 * One band per axis covering exactly `r`. `paintGrid` always draws headers into the top/left
 * HEADER_W × HEADER_H strip, so the caller translates the context by (-HEADER_W, -HEADER_H)
 * and they land off-canvas.
 */
function rangeView(geom: SheetGeometry, r: RankRange, w: number, h: number): GridView {
	return {
		geom,
		rows: [
			{
				from: r.r0,
				to: r.r1,
				shift: HEADER_H - geom.rows.offsetOf(r.r0),
				start: HEADER_H,
				end: HEADER_H + h
			}
		],
		cols: [
			{
				from: r.c0,
				to: r.c1,
				shift: HEADER_W - geom.cols.offsetOf(r.c0),
				start: HEADER_W,
				end: HEADER_W + w
			}
		],
		width: HEADER_W + w,
		height: HEADER_H + h
	}
}

/** Two clicks or taps on a cell within this are a double one, ms (iOS fires no `dblclick`) */
const DOUBLE_MS = 500

interface EditState extends EditBuffer {
	cell: CellRef
	/** The range shown when the edit started */
	range: IdRange
}

export function EmbedApp({
	session,
	themeKey,
	editable
}: {
	session: SheetSession
	/** Only a re-read trigger for the theme colours: changes with the theme or dark mode */
	themeKey: string
	/** Cell values in the shown range may be edited while the host keeps the embed interactive */
	editable: boolean
}) {
	const { t } = useTranslation()
	const layout = useEmbedLayout()
	const scale = layout?.scale ?? 1
	const interactive = !!layout?.interactive
	const canEdit = editable && interactive

	const wrapRef = React.useRef<HTMLDivElement>(null)
	const [focused, setFocused] = React.useState(false)
	const [sel, setSel] = React.useState<CellRef | null>(null)
	const buffer = useEditBuffer<EditState>(session)
	const { edit, setEdit, change } = buffer
	/** The host ended the edit (deactivated the embed, changed the nav): keep what is valid */
	const finishRef = React.useRef(() => {})
	finishRef.current = () => {
		const e = buffer.current()
		if (!e) return
		if (e.text !== e.orig) commitCell(session, { editable, range: e.range }, e.cell, e.text)
		setEdit(null)
	}
	React.useEffect(() => {
		if (!canEdit) finishRef.current()
	}, [canEdit])

	const [nav, setNav] = React.useState(() => getAppBus().getState().navState)
	React.useEffect(
		() =>
			getAppBus().onViewSet((next) => {
				finishRef.current()
				setNav(next)
			}),
		[]
	)
	const [rev, setRev] = React.useState(0)
	React.useEffect(() => {
		let disposed = false
		const bump = () => setRev((v) => v + 1)
		const loadFonts = () => {
			void loadSheetFonts(session).then(() => {
				if (!disposed) bump()
			})
		}
		loadFonts()
		const unsub = session.subscribe((dirty) => {
			bump()
			if (dirty.structure) loadFonts() // a new style may bring a new family
			buffer.follow()
		})
		return () => {
			disposed = true
			unsub()
		}
	}, [session])

	// A nav that stops resolving keeps showing the last good range, reported missing
	const last = React.useRef<{ target: EmbedTarget; nav: string | undefined } | null>(null)
	const shown = React.useMemo(() => {
		void rev
		let target = resolveEmbedNav(session, nav)
		if (target && editable && !nav && last.current && !last.current.nav) {
			target = { range: keepExtent(session, target.range, last.current.target.range) }
		}
		if (target) last.current = { target, nav }
		const prev =
			last.current && rankOf(session, last.current.target.range) ? last.current.target : null
		const s = target ?? prev ?? resolveEmbedNav(session, undefined)
		const rank = s && rankOf(session, s.range)
		return s && rank ? { target: s, rank, missing: !target } : null
	}, [session, nav, rev, editable])

	const report = shown && buildEmbedReport(t, session, nav, shown.target, shown.missing)
	useViewReport(report)

	const geom = React.useMemo(
		() => shown && sheetGeometry(session, shown.target.range.sheet),
		[session, shown]
	)
	/** The selected cell; the first one until something is selected in this range */
	const cursor = React.useMemo(() => {
		if (!canEdit || !shown || !geom) return null
		const { target, rank } = shown
		return (
			(sel && locate(session, geom, target.range.sheet, rank, sel)) ?? firstCell(geom, rank)
		)
	}, [session, shown, geom, sel, canEdit])
	const outline = focused ? cursor : null

	const canvasRef = React.useRef<HTMLCanvasElement>(null)
	React.useEffect(() => {
		const canvas = canvasRef.current
		const ctx = canvas?.getContext('2d')
		if (!canvas || !ctx || !shown || !geom) return
		void themeKey // re-read the theme on change
		const theme = readTheme(canvas)
		const measure = canvasMeasure(ctx)
		const { w, h } = naturalSize(geom, shown.rank)
		// One canvas for the whole range; browsers cap canvas size (~16k px a side), so huge
		// ranges at high scale × DPR blank out — tile it if hosts embed such ranges
		const k = scale * (window.devicePixelRatio || 1)
		canvas.style.width = `${w * scale}px`
		canvas.style.height = `${h * scale}px`
		canvas.width = Math.ceil(w * k)
		canvas.height = Math.ceil(h * k)
		ctx.setTransform(k, 0, 0, k, -HEADER_W * k, -HEADER_H * k)
		const view = rangeView({ ...geom, measure }, paintedRank(geom, shown.rank, { w, h }), w, h)
		paintGrid(ctx, session, shown.target.range.sheet, view, theme)
		if (!outline) return
		// not paintGrid's own selection: that one draws a fill handle
		const [rb] = view.rows
		const [cb] = view.cols
		const { r, c } = outline
		const cell = geom.merges.mergeAt(r, c) ?? { r0: r, c0: c, r1: r, c1: c }
		ctx.save()
		ctx.translate(cb.shift, rb.shift)
		paintOutline(ctx, cell, geom, rb, cb, theme.sel, [], 0, 2)
		ctx.restore()
	}, [session, shown, geom, scale, themeKey, outline])

	const select = (pos: CellPos) => {
		if (shown) setSel(refAt(session, shown.target.range.sheet, pos))
	}
	const start = (pos: CellPos, seed?: string) => {
		const range = shown?.target.range
		const cell = range && refAt(session, range.sheet, pos)
		if (!cell) return
		const orig = cellText(session, range.sheet, pos.r, pos.c)
		const text = seed ?? orig
		setSel(cell)
		const ctx = readCodecCtx(session.yDoc, range.sheet)
		setEdit({ cell, range, text, orig, caret: text.length, ctx })
	}
	const focus = () => wrapRef.current?.focus({ preventScroll: true })
	const cancel = () => {
		setEdit(null)
		focus()
	}
	/** false when the input was rejected (the edit stays open with the message) */
	const commit = (move: CommitMove): boolean =>
		buffer.commit(
			(e) => commitCell(session, { editable, range: e.range }, e.cell, e.text),
			() => {
				focus()
				if (cursor && geom && shown)
					select(stepCell(geom, shown.rank, cursor, ...COMMIT_MOVES[move]))
			}
		)

	const editPos =
		edit && geom && shown && canEdit
			? locate(session, geom, shown.target.range.sheet, shown.rank, edit.cell)
			: null
	const editGone = !!edit && !editPos
	React.useEffect(() => {
		// a peer deleted the cell (or the host ended the edit, which `finishRef` handled)
		if (editGone) setEdit(null)
	}, [editGone])
	const editing = !!edit
	const editError = edit?.error
	React.useEffect(() => {
		// the wrapper clips: bring a message below the last row into view, and go back afterwards
		const wrap = wrapRef.current
		if (editError) {
			wrap?.querySelector('[role="alert"]')?.scrollIntoView({
				block: 'nearest',
				inline: 'nearest'
			})
		} else if (!editing) wrap?.scrollTo(0, 0)
	}, [editing, editError])

	const lastClick = React.useRef<(CellPos & { at: number }) | null>(null)
	/** The cell under the pointer */
	const cellUnder = (e: React.MouseEvent<HTMLCanvasElement>, g: SheetGeometry, r0: RankRange) => {
		const box = e.currentTarget.getBoundingClientRect()
		return {
			r: g.rows.rankAt((e.clientY - box.top) / scale + g.rows.offsetOf(r0.r0)),
			c: g.cols.rankAt((e.clientX - box.left) / scale + g.cols.offsetOf(r0.c0))
		}
	}
	const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
		const at = geom && shown && cellUnder(e, geom, shown.rank)
		e.currentTarget.title = at ? linkTip(geom, at.r, at.c) : ''
	}
	const onClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
		if (!geom || !shown) return
		const { r, c } = cellUnder(e, geom, shown.rank)
		if (!commit('none')) return
		const url = linkAt(geom, r, c)
		if (url) {
			openLink(url)
			return
		}
		const pos = canEdit ? cellAt(geom, shown.rank, r, c) : null
		if (!pos) return
		const prev = lastClick.current
		const double = prev?.r === pos.r && prev.c === pos.c && e.timeStamp - prev.at < DOUBLE_MS
		lastClick.current = double ? null : { ...pos, at: e.timeStamp }
		if (double) start(pos)
		else select(pos)
	}

	const [releaseTab] = React.useState(tabRelease)
	const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
		// keys of the open editor bubble up here too
		if (!cursor || !shown || !geom || edit || e.target !== e.currentTarget) return
		if (e.nativeEvent.isComposing) return
		if (releaseTab(e)) return // the browser moves the focus on
		const a = keyAction(e)
		if (!a) {
			const mod = e.ctrlKey || e.metaKey || e.altKey
			if (!isTypedKey(e) && (mod || e.key !== 'F2')) return
			e.preventDefault()
			return start(cursor, e.key === 'F2' ? undefined : e.key)
		}
		switch (a.type) {
			case 'cycle':
			case 'move':
				e.preventDefault()
				if (e.key === 'Enter' && !e.shiftKey) return start(cursor)
				return select(stepCell(geom, shown.rank, cursor, a.dr, a.dc))
			case 'clear': {
				e.preventDefault()
				const { range } = shown.target
				const cell = refAt(session, range.sheet, cursor)
				if (cell) commitCell(session, { editable, range }, cell, '')
				return
			}
			case 'undo':
			case 'redo': {
				e.preventDefault()
				const cell = undoEdit(session, editable, a.type)
				if (cell) setSel(cell)
			}
		}
	}

	/** Editor slot over the cell or merge, in sheet px; the host's scale is a transform */
	const slotStyle = (g: SheetGeometry, r0: RankRange, { r, c }: CellPos): React.CSSProperties => {
		const m = g.merges.mergeAt(r, c)
		const x = g.cols.offsetOf(c)
		const y = g.rows.offsetOf(r)
		const sheet = shown?.target.range.sheet
		return {
			position: 'absolute',
			zIndex: 1,
			left: (x - g.cols.offsetOf(r0.c0)) * scale,
			top: (y - g.rows.offsetOf(r0.r0)) * scale,
			width: g.cols.offsetOf((m ? m.c1 : c) + 1) - x,
			height: g.rows.offsetOf((m ? m.r1 : r) + 1) - y,
			transform: `scale(${scale})`,
			transformOrigin: '0 0',
			font: fontOf((sheet && layoutCell(session, sheet, r, c, g)?.style) || {})
		}
	}
	const spoken = () => {
		const cell = outline && shown && refAt(session, shown.target.range.sheet, outline)
		if (!cell || edit) return ''
		const text = session.display(cell.sheet, cell.row, cell.col).text
		const a1 = formatCellA1({ row: outline.r, col: outline.c })
		return text ? `${a1}, ${text}` : a1
	}

	return (
		<>
			<div
				ref={wrapRef}
				className="calcillo-embed h-100"
				style={{
					overflow: 'hidden',
					position: canEdit ? 'relative' : undefined,
					// focus shows as the outline of the selected cell
					outline: canEdit ? 'none' : undefined
				}}
				{...(canEdit && {
					role: 'application', // as in `Grid.tsx`
					tabIndex: 0,
					'aria-label': report?.a11yLabel ?? t('Spreadsheet'),
					'aria-description': t('Press Escape, then Tab to leave the spreadsheet'),
					onKeyDown,
					// beside the canvas, when the host's frame is larger than the range
					onClick: (e: React.MouseEvent) => {
						if (e.target === e.currentTarget) commit('none')
					}
				})}
				onFocus={() => setFocused(true)}
				onBlur={(e) => {
					if (!e.currentTarget.contains(e.relatedTarget)) setFocused(false)
				}}
			>
				<canvas
					ref={canvasRef}
					style={{
						display: 'block',
						pointerEvents: interactive ? 'auto' : 'none',
						// no double-tap zoom: a double tap edits
						touchAction: canEdit ? 'manipulation' : undefined
					}}
					onClick={interactive ? onClick : undefined}
					onPointerMove={interactive ? onPointerMove : undefined}
				/>
				{edit && editPos && geom && shown && (
					<div style={slotStyle(geom, shown.rank, editPos)}>
						<Editor
							text={edit.text}
							error={edit.error}
							focusAt={edit.focusAt}
							autoFocus
							caret={edit.caret}
							isName={(w) => !!findNameId(readNames(session.yDoc), w)}
							onChange={change}
							onCommit={commit}
							onCancel={cancel}
						/>
					</div>
				)}
			</div>
			{canEdit && (
				<div className="sr-only" aria-live="polite">
					{spoken()}
				</div>
			)}
		</>
	)
}

// vim: ts=4
