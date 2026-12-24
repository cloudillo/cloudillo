// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Canvas px → grid zone, frozen aware: the band whose [start, end) holds the px decides the
// scroll shift, then the axis layout gives the rank.

import type { AxisLayout } from '../layout/geometry'
import { type RankRange, rangeContains } from '../model/range'
import { type AxisBand, type GridView, HEADER_H, HEADER_W } from './viewport'

export type HitZone =
	| 'corner'
	| 'col-header'
	| 'row-header'
	| 'col-resize'
	| 'row-resize'
	| 'cell'
	| 'fill-handle'
	| 'sel-start'
	| 'sel-end'
	| 'dropdown'
	| 'none'

/** `r`/`c` are ranks (-1 where the zone has none); a resize zone names the rank whose far
 * edge is grabbed */
export interface Hit {
	zone: HitZone
	r: number
	c: number
}

/** `coarse`: larger grab tolerances (finger); `handles`: the touch handles are live (the
 * selection-corner circles and the fill tab below the range, painted by overlay `paintHandles`) */
export interface HitOpts {
	coarse?: boolean
	handles?: boolean
	/** The cell (or merge) showing a validation list's arrow (overlay `paintDropdown`) */
	dropdown?: RankRange
	/** Logical px per screen px (1 / zoom): keeps the grab tolerances constant on screen */
	scale?: number
}

/** Grab tolerance around resize edges and the fill handle, screen px (fine / coarse pointer) */
const EDGE = 3
const HANDLE = 4
const COARSE_EDGE = 8
const COARSE_HANDLE = 10
/** Touch handle grab radius, screen px */
const TOUCH_HANDLE = 16
/** The touch fill tab hangs this far below the range's bottom edge, centred, px */
export const FILL_TAB_DY = 14
/** Dropdown arrow button at a cell's bottom-right inner edge, px square */
export const DROP_SIZE = 16
/** Gap below the button, px: the fill handle shows there */
export const DROP_GAP = 4
/** Extra dropdown grab width and height for a finger, screen px */
const COARSE_DROP = 8

/**
 * Edge tolerance `base` (screen px) in logical px. Zoomed out, its growth stops at a third of the
 * `size` it sits on, or a small row or range would be all edge and could not be clicked
 */
export const edgeTol = (base: number, scale: number, size: number): number =>
	Math.min(base * scale, Math.max(base, size / 3))

function bandAt(bands: AxisBand[], px: number): AxisBand | undefined {
	return bands.find((b) => px >= b.start && px < b.end)
}

/** Band showing `rank`, if any */
export function bandOf(bands: AxisBand[], rank: number): AxisBand | undefined {
	return bands.find((b) => rank >= b.from && rank <= b.to)
}

/** Rank under `px` and whether px sits on its far (or the previous rank's) edge */
function rankHit(
	axis: AxisLayout,
	bands: AxisBand[],
	px: number,
	base: number,
	scale: number
): { rank: number; edge: number } {
	// past the last band (drag outside the canvas): extrapolate with the scrolled band
	const b =
		bandAt(bands, px) ?? (px < (bands[0]?.start ?? 0) ? bands[0] : bands[bands.length - 1])
	if (!b) return { rank: -1, edge: -1 }
	const sheet = px - b.shift
	const rank = axis.rankAt(sheet)
	const local = sheet - axis.offsetOf(rank)
	const tol = edgeTol(base, scale, axis.sizeOf(rank))
	let edge = -1
	if (axis.sizeOf(rank) - local <= tol) edge = rank
	else if (local < tol && rank > 0) edge = axis.rankAt(sheet - tol)
	return { rank, edge }
}

/** Canvas px of a range's edges; undefined where that edge's rank is scrolled away */
function edges(view: GridView, g: RankRange) {
	const { rows, cols } = view.geom
	const at = (bands: AxisBand[], axis: AxisLayout, rank: number, off: number) => {
		const b = bandOf(bands, rank)
		return b && axis.offsetOf(rank + off) + b.shift
	}
	return {
		x0: at(view.cols, cols, g.c0, 0),
		y0: at(view.rows, rows, g.r0, 0),
		x1: at(view.cols, cols, g.c1, 1),
		y1: at(view.rows, rows, g.r1, 1)
	}
}

const near = (x: number, y: number, hx: number | undefined, hy: number | undefined, tol: number) =>
	hx !== undefined && hy !== undefined && Math.abs(x - hx) <= tol && Math.abs(y - hy) <= tol

/** `current` = the selection's current range, for the fill handle at its bottom-right */
export function hitTest(
	view: GridView,
	x: number,
	y: number,
	current?: RankRange,
	opts: HitOpts = {}
): Hit {
	const { rows, cols } = view.geom
	const edge = opts.coarse ? COARSE_EDGE : EDGE
	const scale = opts.scale ?? 1
	// zoomed in, the handles are painted larger too: never grab less than what is painted
	const grow = Math.max(1, scale)
	const inColHeader = y < HEADER_H
	const inRowHeader = x < HEADER_W
	if (inColHeader && inRowHeader) return { zone: 'corner', r: -1, c: -1 }
	const ch = rankHit(cols, view.cols, Math.max(x, HEADER_W), edge, scale)
	const rh = rankHit(rows, view.rows, Math.max(y, HEADER_H), edge, scale)
	if (inColHeader) {
		return ch.edge >= 0
			? { zone: 'col-resize', r: -1, c: ch.edge }
			: { zone: 'col-header', r: -1, c: ch.rank }
	}
	if (inRowHeader) {
		return rh.edge >= 0
			? { zone: 'row-resize', r: rh.edge, c: -1 }
			: { zone: 'row-header', r: rh.rank, c: -1 }
	}
	const e = current && edges(view, current)
	const hx = e?.x1 === undefined ? undefined : e.x1 - 1
	const hy = e?.y1 === undefined ? undefined : e.y1 - 1
	const drop = opts.dropdown
	// inside its cell the arrow wins over the touch handles, whose grab circles would cover it; a
	// mouse still gets the fill handle's corner
	if (
		drop &&
		rangeContains(drop, rh.rank, ch.rank) &&
		(opts.coarse || opts.handles || !near(x, y, hx, hy, HANDLE * grow))
	) {
		const { x1, y1 } = edges(view, drop)
		const pad = opts.coarse ? COARSE_DROP * scale : 0
		if (
			x1 !== undefined &&
			y1 !== undefined &&
			x >= x1 - DROP_SIZE - pad &&
			y >= y1 - DROP_SIZE - DROP_GAP - pad
		) {
			return { zone: 'dropdown', r: drop.r0, c: drop.c0 }
		}
	}
	if (current && e) {
		if (opts.handles) {
			const grab = TOUCH_HANDLE * grow
			// the end circle sits on the fill handle's corner, so the fill moves to a tab
			if (near(x, y, e.x1, e.y1, grab)) {
				return { zone: 'sel-end', r: current.r1, c: current.c1 }
			}
			if (near(x, y, e.x0, e.y0, grab)) {
				return { zone: 'sel-start', r: current.r0, c: current.c0 }
			}
			const mid = e.x0 !== undefined && e.x1 !== undefined ? (e.x0 + e.x1) / 2 : undefined
			const tab = e.y1 === undefined ? undefined : e.y1 + FILL_TAB_DY
			if (near(x, y, mid, tab, grab)) {
				return { zone: 'fill-handle', r: current.r1, c: current.c1 }
			}
		} else {
			const tol = (opts.coarse ? COARSE_HANDLE : HANDLE) * grow
			if (near(x, y, hx, hy, tol)) {
				return { zone: 'fill-handle', r: current.r1, c: current.c1 }
			}
		}
	}
	if (ch.rank < 0 || rh.rank < 0) return { zone: 'none', r: -1, c: -1 }
	return { zone: 'cell', r: rh.rank, c: ch.rank }
}

// vim: ts=4
