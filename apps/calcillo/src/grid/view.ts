// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Layout, zoom and scroll of the grid, and the selection changes that move them.
//
// Everything in the grid works in logical px = CSS px / zoom. The boundary is here, in draw.ts and
// in pointer.ts: pointer, scroll and host sizes are divided on the way in; spacer size, scroll
// writes, slot position and viewport px are multiplied on the way out; the canvas transform is
// dpr × zoom.

import { flushSync } from 'react-dom'

import type { Written } from '../io/clipboard'
import { formatCellA1 } from '../model/a1'
import type { RankRange } from '../model/range'
import { loadSheetFonts } from './fonts'
import { bandOf } from './hit-test'
import { canvasMeasure } from './paint'
import type { CellPos, Selection } from './selection'
import { buildLayout, rangeSel, revealAxis, type SheetLayout } from './sheet-layout'
import type { GridState } from './state'
import { COL_TAIL, computeView, type GridView, HEADER_H, HEADER_W, ROW_TAIL } from './viewport'
import { clampZoom, zoomScroll } from './zoom'

/** What is visible now */
export const viewOf = (st: GridState, l: SheetLayout): GridView =>
	computeView(
		l.geom,
		l.frozenRows,
		l.frozenCols,
		st.host.scrollLeft / st.zoom,
		st.host.scrollTop / st.zoom,
		st.width,
		st.height
	)

/** Viewport px → canvas px (logical) */
export function pointOf(st: GridState, e: { clientX: number; clientY: number }) {
	const b = st.host.getBoundingClientRect()
	return [(e.clientX - b.left) / st.zoom, (e.clientY - b.top) / st.zoom] as const
}

export type View = ReturnType<typeof createView>

export function createView(st: GridState, schedule: () => void) {
	const { host, canvas, spacer, live, session, sheetId, t } = st
	const measure = canvasMeasure(st.ctx)
	/** Host CSS px the next zoom change keeps still; null = the viewport centre */
	let zoomAnchor: { x: number; y: number } | null = null

	const rebuild = () => {
		st.layout = buildLayout(session, sheetId, measure)
		if (!st.layout) return
		sizeSpacer(st.layout)
	}
	const sizeSpacer = ({ geom }: SheetLayout) => {
		// Browsers cap element height (~17.9M px in Firefox) → ~850k default rows at 100 %, a
		// quarter of that at 400 %; xlsx allows 1,048,576 rows, so rows past the cap cannot be
		// scrolled to until a scaled scroll mapping (scrollTop × factor) replaces this.
		spacer.style.width = `${(HEADER_W + geom.cols.total(COL_TAIL)) * st.zoom}px`
		spacer.style.height = `${(HEADER_H + geom.rows.total(ROW_TAIL)) * st.zoom}px`
	}
	const measureHost = () => {
		st.width = host.clientWidth / st.zoom
		st.height = host.clientHeight / st.zoom
	}
	/** Scroll so that what was under `was` (host CSS px, at that zoom and scroll) is under `at` */
	const scrollAnchored = (
		was: { x: number; y: number; zoom: number; left: number; top: number },
		at: { x: number; y: number }
	) => {
		if (!st.layout) return
		const { geom, frozenRows, frozenCols } = st.layout
		const fx = geom.cols.offsetOf(frozenCols)
		const fy = geom.rows.offsetOf(frozenRows)
		host.scrollLeft =
			zoomScroll(was.left, was.x, HEADER_W, fx, was.zoom, st.zoom) + was.x - at.x
		host.scrollTop = zoomScroll(was.top, was.y, HEADER_H, fy, was.zoom, st.zoom) + was.y - at.y
	}
	const applyZoom = (to: number) => {
		const at = zoomAnchor ?? { x: host.clientWidth / 2, y: host.clientHeight / 2 }
		const was = { ...at, zoom: st.zoom, left: host.scrollLeft, top: host.scrollTop }
		zoomAnchor = null
		st.zoom = to
		// the spacer first: the browser clamps scroll writes to the current extent
		if (st.layout) sizeSpacer(st.layout)
		scrollAnchored(was, at)
		measureHost()
	}
	/** A gesture's zoom, keeping the sheet point under `at` (host CSS px) still */
	const askZoom = (z: number, at: { x: number; y: number }) => {
		const { onZoom } = st.props()
		const next = clampZoom(z)
		if (!onZoom || next === st.zoom) return
		zoomAnchor = { x: at.x, y: at.y }
		// the prop must be back (applied by `sync`) before the next event builds on `zoom`
		flushSync(() => onZoom(next))
	}
	/** The host's size changed: the canvas backing follows */
	const resize = () => {
		const dpr = window.devicePixelRatio || 1
		const { clientWidth, clientHeight } = host
		measureHost()
		canvas.width = Math.round(clientWidth * dpr)
		canvas.height = Math.round(clientHeight * dpr)
		canvas.style.width = `${clientWidth}px`
		canvas.style.height = `${clientHeight}px`
	}

	const loadFonts = () => {
		void loadSheetFonts(session).then(() => {
			if (st.disposed) return
			rebuild()
			schedule()
		})
	}

	const announce = () => {
		const { r, c } = st.selRef.current.active
		const a1 = formatCellA1({ row: r, col: c })
		const axis = session.axis(sheetId)
		const row = axis?.rows.idAt(r)
		const col = axis?.cols.idAt(c)
		let text = a1
		if (row && col) {
			const shown = session.display(sheetId, row, col).text
			const input = session.input(sheetId, row, col)
			if (input && 'f' in input) {
				text = `${a1}, ${t('formula')} ${session.formulaText(sheetId, row, col)}, ${shown}`
			} else if (shown) text = `${a1}, ${shown}`
		}
		live.textContent = text
	}
	const reveal = (pos: CellPos) => {
		if (!st.layout) return
		const { geom, frozenRows, frozenCols } = st.layout
		const top = revealAxis(
			geom.rows,
			frozenRows,
			pos.r,
			host.scrollTop / st.zoom,
			host.clientHeight / st.zoom - HEADER_H
		)
		const left = revealAxis(
			geom.cols,
			frozenCols,
			pos.c,
			host.scrollLeft / st.zoom,
			host.clientWidth / st.zoom - HEADER_W
		)
		host.scrollTop = top * st.zoom
		host.scrollLeft = left * st.zoom
	}
	const setSel = (next: Selection, pos: CellPos | null, speak = true) => {
		st.selRef.current = next
		if (pos) reveal(pos)
		if (speak) announce()
		schedule()
		st.props().onSelect?.(next)
	}

	/** Select what a paste/fill/move wrote */
	const selectWritten = (g: Written) => {
		if (g && g !== 'past-end') return setSel(rangeSel(sheetId, g), { r: g.r0, c: g.c0 })
		schedule()
		if (g) st.props().onPastEnd?.()
	}
	/** Scroll to the cell or merge `g`; the viewport px of its bottom-left */
	const revealBelow = (g: RankRange): { x: number; y: number } | null => {
		if (!st.layout) return null
		reveal({ r: g.r0, c: g.c0 })
		const v = viewOf(st, st.layout)
		const rb = bandOf(v.rows, g.r1) ?? v.rows[v.rows.length - 1]
		const cb = bandOf(v.cols, g.c0) ?? v.cols[v.cols.length - 1]
		if (!rb || !cb) return null
		const x = v.geom.cols.offsetOf(g.c0) + cb.shift
		const y = v.geom.rows.offsetOf(g.r1 + 1) + rb.shift
		const b = host.getBoundingClientRect()
		return {
			x: b.left + Math.max(x, HEADER_W) * st.zoom,
			y: b.top + Math.min(y, st.height) * st.zoom
		}
	}

	return {
		rebuild,
		loadFonts,
		resize,
		scrollAnchored,
		applyZoom,
		askZoom,
		announce,
		revealBelow,
		setSel,
		selectWritten
	}
}

// vim: ts=4
