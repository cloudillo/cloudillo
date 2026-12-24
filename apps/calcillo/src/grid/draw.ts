// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Paints the grid on the next frame: cells, then the overlays, then the editor's place.

import { currentClip } from '../io/clipboard'
import { layoutCell } from '../layout/cells'
import { bandOf } from './hit-test'
import { paintDropdown, paintHandles, paintMarks, paintOutline } from './overlay'
import { fontOf, paintGrid, type readTheme } from './paint'
import { currentRange } from './selection'
import { canDragRange, dropCell, type GridState, showHandles } from './state'
import { viewOf } from './view'
import type { AxisBand, GridView } from './viewport'

/** Marching-ants frame interval, ms */
const ANTS_MS = 120

export type Draw = ReturnType<typeof createDraw>

export function createDraw(st: GridState, theme: ReturnType<typeof readTheme>) {
	const { host, slot, ctx, session, sheetId } = st
	let frame = 0
	let antsTimer: ReturnType<typeof setInterval> | undefined

	const draw = () => {
		frame = 0
		const scale = (window.devicePixelRatio || 1) * st.zoom
		ctx.setTransform(scale, 0, 0, scale, 0, 0)
		if (!st.layout) {
			ctx.clearRect(0, 0, st.width, st.height)
			return
		}
		const v = viewOf(st, st.layout)
		paintGrid(ctx, session, sheetId, v, theme, st.selRef.current)
		const { marks, editing } = st.props()
		const clip = currentClip()
		if (!clip && antsTimer) {
			clearInterval(antsTimer)
			antsTimer = undefined
		}
		const ants = clip?.sheetId === sheetId ? clip.range : null
		const antsOffset = -Math.floor(performance.now() / ANTS_MS) % 8
		const { drag } = st
		const filled = drag?.kind === 'fill' ? drag.to : null
		const drop = drag?.kind === 'move' && {
			r0: drag.to.r,
			c0: drag.to.c,
			r1: drag.to.r + drag.from.r1 - drag.from.r0,
			c1: drag.to.c + drag.from.c1 - drag.from.c0
		}
		// overlay pass; same per-quadrant clip as paint.ts (whose clip is private)
		const quad = (rb: AxisBand, cb: AxisBand) => {
			if (marks?.length) paintMarks(ctx, marks, v.geom, rb, cb)
			if (ants) paintOutline(ctx, ants, v.geom, rb, cb, theme.sel, [4, 4], antsOffset, 2)
			if (filled) paintOutline(ctx, filled, v.geom, rb, cb, theme.fg, [3, 3])
			if (drop) paintOutline(ctx, drop, v.geom, rb, cb, theme.sel, [], 0, 2)
			if (dropdown) paintDropdown(ctx, dropdown, v.geom, rb, cb, theme.fg, theme.bg)
			if (handles) {
				const cur = currentRange(st.selRef.current)
				const fill = canDragRange(st, st.selRef.current)
				paintHandles(ctx, cur, v.geom, rb, cb, theme.sel, theme.bg, fill)
			}
		}
		const handles = showHandles(st)
		const dropdown = dropCell(st)
		if (marks?.length || ants || filled || drop || handles || dropdown) {
			for (const rb of v.rows) {
				for (const cb of v.cols) {
					if (rb.from > rb.to || cb.from > cb.to) continue
					ctx.save()
					ctx.beginPath()
					ctx.rect(cb.start, rb.start, cb.end - cb.start, rb.end - rb.start)
					ctx.clip()
					ctx.translate(cb.shift, rb.shift)
					quad(rb, cb)
					ctx.restore()
				}
			}
		}
		if (drag?.kind === 'resize') {
			// resize guide at the dragged edge
			const at = Math.round(drag.from + drag.size - drag.start)
			ctx.fillStyle = theme.sel
			if (drag.axis === 'col') ctx.fillRect(at, 0, 1, st.height)
			else ctx.fillRect(0, at, st.width, 1)
		}
		if (editing) placeSlot(v)
	}
	/**
	 * Editor slot over the active cell or merge, in scroll-content px (it lives in the host); its
	 * size and font stay logical and a transform scales them
	 */
	const placeSlot = (v: GridView) => {
		const { r, c } = st.selRef.current.active
		const g = v.geom.merges.mergeAt(r, c) ?? { r0: r, c0: c, r1: r, c1: c }
		const rb = bandOf(v.rows, g.r0) ?? v.rows[v.rows.length - 1]
		const cb = bandOf(v.cols, g.c0) ?? v.cols[v.cols.length - 1]
		if (!rb || !cb) return
		const { rows, cols } = v.geom
		const x = cols.offsetOf(g.c0)
		const y = rows.offsetOf(g.r0)
		slot.style.left = `${(x + cb.shift) * st.zoom + host.scrollLeft}px`
		slot.style.top = `${(y + rb.shift) * st.zoom + host.scrollTop}px`
		slot.style.transform = st.zoom === 1 ? '' : `scale(${st.zoom})`
		slot.style.width = `${cols.offsetOf(g.c1 + 1) - x}px`
		slot.style.height = `${rows.offsetOf(g.r1 + 1) - y}px`
		const box = layoutCell(session, sheetId, g.r0, g.c0, v.geom)
		slot.style.font = fontOf(box?.style ?? {})
	}
	const schedule = () => {
		if (!frame) frame = requestAnimationFrame(draw)
	}

	/** Marching ants around the copied range, until `draw` finds the clip gone */
	const startAnts = () => {
		if (!antsTimer) antsTimer = setInterval(schedule, ANTS_MS)
		schedule()
	}
	const stop = () => {
		if (antsTimer) clearInterval(antsTimer)
		if (frame) cancelAnimationFrame(frame)
	}

	return { schedule, placeSlot, startAnts, stop }
}

// vim: ts=4
