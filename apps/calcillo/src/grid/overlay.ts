// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Overlay pass, painted per quadrant in sheet px (the caller has clipped and translated):
// selection tint with the active cell left clear, current-range outline, fill handle.

import type { SheetGeometry } from '../layout/cells'
import type { RankRange } from '../model/range'
import { DROP_GAP, DROP_SIZE, FILL_TAB_DY } from './hit-test'
import { currentRange, type Selection } from './selection'
import type { AxisBand } from './viewport'

function rect(geom: SheetGeometry, g: RankRange) {
	const x = geom.cols.offsetOf(g.c0)
	const y = geom.rows.offsetOf(g.r0)
	return { x, y, w: geom.cols.offsetOf(g.c1 + 1) - x, h: geom.rows.offsetOf(g.r1 + 1) - y }
}

export function paintSelection(
	ctx: CanvasRenderingContext2D,
	sel: Selection,
	geom: SheetGeometry,
	rb: AxisBand,
	cb: AxisBand,
	color: string
): void {
	const visible = (g: RankRange) =>
		g.r1 >= rb.from && g.r0 <= rb.to && g.c1 >= cb.from && g.c0 <= cb.to
	const m = geom.merges.mergeAt(sel.active.r, sel.active.c)
	const act = rect(
		geom,
		m ?? { r0: sel.active.r, c0: sel.active.c, r1: sel.active.r, c1: sel.active.c }
	)

	// tint every range except the active cell (even-odd hole)
	ctx.save()
	ctx.fillStyle = color
	ctx.globalAlpha = 0.12
	for (const g of sel.ranges) {
		if (!visible(g)) continue
		const r = rect(geom, g)
		ctx.beginPath()
		ctx.rect(r.x, r.y, r.w, r.h)
		ctx.rect(act.x, act.y, act.w, act.h)
		ctx.fill('evenodd')
	}
	ctx.restore()

	ctx.strokeStyle = color
	ctx.setLineDash([])
	const cur = currentRange(sel)
	if (sel.ranges.length === 1 && visible(cur)) {
		const r = rect(geom, cur)
		ctx.lineWidth = 2
		ctx.strokeRect(r.x - 0.5, r.y - 0.5, r.w, r.h)
		// fill handle (dragged in grid/pointer.ts via grid/fill.ts)
		ctx.fillStyle = color
		ctx.fillRect(r.x + r.w - 4, r.y + r.h - 4, 6, 6)
	}
	ctx.lineWidth = sel.ranges.length === 1 ? 2 : 1
	ctx.strokeRect(act.x - 0.5, act.y - 0.5, act.w, act.h)
}

/**
 * One range outline, same quadrant contract: marching ants (`dash` + animated `offset`), the
 * fill-handle preview and the drag-move drop target
 */
export function paintOutline(
	ctx: CanvasRenderingContext2D,
	range: RankRange,
	geom: SheetGeometry,
	rb: AxisBand,
	cb: AxisBand,
	color: string,
	dash: number[] = [],
	offset = 0,
	width = 1
): void {
	const g = range
	if (g.r1 < rb.from || g.r0 > rb.to || g.c1 < cb.from || g.c0 > cb.to) return
	const r = rect(geom, g)
	ctx.save()
	ctx.strokeStyle = color
	ctx.lineWidth = width
	ctx.setLineDash(dash)
	ctx.lineDashOffset = offset
	ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1)
	ctx.restore()
}

/** Touch handle radius, px (the grab zone is larger, hit-test `TOUCH_HANDLE`) */
const HANDLE_R = 6

/**
 * Touch handles of `range`, same quadrant contract: circles on the top-left and bottom-right
 * corners (drag to resize the selection) and the fill tab centred below the bottom edge
 * (hit-test zones `sel-start`, `sel-end`, `fill-handle` with `handles`). `fill` false = no tab.
 */
export function paintHandles(
	ctx: CanvasRenderingContext2D,
	range: RankRange,
	geom: SheetGeometry,
	rb: AxisBand,
	cb: AxisBand,
	color: string,
	ring: string,
	fill: boolean
): void {
	const inR = (rank: number) => rank >= rb.from && rank <= rb.to
	const inC = (rank: number) => rank >= cb.from && rank <= cb.to
	const r = rect(geom, range)
	ctx.save()
	ctx.fillStyle = color
	ctx.strokeStyle = ring
	ctx.lineWidth = 2
	ctx.setLineDash([])
	const dots: [number, number, boolean][] = [
		[r.x, r.y, inR(range.r0) && inC(range.c0)],
		[r.x + r.w, r.y + r.h, inR(range.r1) && inC(range.c1)]
	]
	for (const [x, y, shown] of dots) {
		if (!shown) continue
		ctx.beginPath()
		ctx.arc(x, y, HANDLE_R, 0, 2 * Math.PI)
		ctx.fill()
		ctx.stroke()
	}
	if (fill && inR(range.r1) && (inC(range.c0) || inC(range.c1))) {
		const s = HANDLE_R * 2
		ctx.beginPath()
		ctx.rect(r.x + r.w / 2 - s / 2, r.y + r.h + FILL_TAB_DY - s / 2, s, s)
		ctx.fill()
		ctx.stroke()
	}
	ctx.restore()
}

/**
 * Arrow button of a validation list at the right inner edge of `cell` (one cell or merge), same
 * quadrant contract (hit-test zone `dropdown`)
 */
export function paintDropdown(
	ctx: CanvasRenderingContext2D,
	cell: RankRange,
	geom: SheetGeometry,
	rb: AxisBand,
	cb: AxisBand,
	color: string,
	bg: string
): void {
	if (cell.r1 < rb.from || cell.r1 > rb.to || cell.c1 < cb.from || cell.c1 > cb.to) return
	const r = rect(geom, cell)
	const w = Math.min(DROP_SIZE, r.w)
	const h = Math.min(DROP_SIZE, r.h - DROP_GAP)
	if (w <= 0 || h <= 0) return
	const x = r.x + r.w - w
	const y = r.y + r.h - DROP_GAP - h
	const mx = x + w / 2
	const my = y + h / 2
	ctx.save()
	ctx.fillStyle = bg
	ctx.fillRect(x, y, w - 1, h)
	ctx.strokeStyle = color
	ctx.lineWidth = 1
	ctx.setLineDash([])
	ctx.strokeRect(x + 0.5, y + 0.5, w - 2, h - 1)
	ctx.fillStyle = color
	ctx.beginPath()
	ctx.moveTo(mx - 4, my - 2)
	ctx.lineTo(mx + 4, my - 2)
	ctx.lineTo(mx, my + 3)
	ctx.fill()
	ctx.restore()
}

/** A coloured range on top of the grid: a formula reference or a remote user's selection */
export interface Mark {
	range: RankRange
	color: string
	/** Remote active cell, outlined thicker inside `range` */
	cell?: { r: number; c: number }
	/** Dashed outline (the remote user is editing that cell) */
	dashed?: boolean
}

/** Formula-reference colours and remote presence ranges, same quadrant contract as above */
export function paintMarks(
	ctx: CanvasRenderingContext2D,
	marks: readonly Mark[],
	geom: SheetGeometry,
	rb: AxisBand,
	cb: AxisBand
): void {
	ctx.save()
	for (const m of marks) {
		const g = m.range
		if (g.r1 < rb.from || g.r0 > rb.to || g.c1 < cb.from || g.c0 > cb.to) continue
		const r = rect(geom, g)
		ctx.fillStyle = m.color
		ctx.globalAlpha = 0.1
		ctx.fillRect(r.x, r.y, r.w, r.h)
		ctx.globalAlpha = 1
		ctx.strokeStyle = m.color
		ctx.lineWidth = 1
		ctx.setLineDash(m.dashed ? [4, 2] : [])
		ctx.strokeRect(r.x + 0.5, r.y + 0.5, r.w - 1, r.h - 1)
		if (m.cell) {
			const a = rect(
				geom,
				geom.merges.mergeAt(m.cell.r, m.cell.c) ?? {
					r0: m.cell.r,
					c0: m.cell.c,
					r1: m.cell.r,
					c1: m.cell.c
				}
			)
			ctx.lineWidth = 2
			ctx.strokeRect(a.x, a.y, a.w - 1, a.h - 1)
		}
	}
	ctx.restore()
}

// vim: ts=4
