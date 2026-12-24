// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Drag-move: grabbing the current range's outline drags it; the drop writes `moveCells`
// (io/clipboard.ts). hit-test.ts has no border zone, so the outline is tested here.

import type { RankRange } from '../model/range'
import { bandOf, edgeTol } from './hit-test'
import type { CellPos } from './selection'
import { type GridView, HEADER_H, HEADER_W } from './viewport'

/** Grab tolerance around the outline, screen px (same as hit-test's resize edge) */
const EDGE = 3

/**
 * Whether canvas px (x, y) sits on the outline of `range`; edges scrolled away never match.
 * `scale`: logical px per screen px, as in hit-test's `HitOpts`
 */
export function onBorder(
	view: GridView,
	x: number,
	y: number,
	range: RankRange,
	scale = 1
): boolean {
	if (x < HEADER_W || y < HEADER_H) return false
	const { rows, cols } = view.geom
	const edge = (
		bands: GridView['rows'],
		axis: { offsetOf(rank: number): number },
		rank: number,
		far: boolean
	) => {
		const b = bandOf(bands, rank)
		if (!b) return far ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY
		return axis.offsetOf(far ? rank + 1 : rank) + b.shift
	}
	const x0 = edge(view.cols, cols, range.c0, false)
	const x1 = edge(view.cols, cols, range.c1, true)
	const y0 = edge(view.rows, rows, range.r0, false)
	const y1 = edge(view.rows, rows, range.r1, true)
	const tx = edgeTol(EDGE, scale, x1 - x0)
	const ty = edgeTol(EDGE, scale, y1 - y0)
	const inX = x >= x0 - tx && x <= x1 + tx
	const inY = y >= y0 - ty && y <= y1 + ty
	const nearX = Math.abs(x - x0) <= tx || Math.abs(x - x1) <= tx
	const nearY = Math.abs(y - y0) <= ty || Math.abs(y - y1) <= ty
	return (nearX && inY) || (nearY && inX)
}

/** Top-left the dragged range lands on: the hovered cell minus where it was grabbed */
export function moveTarget(grab: CellPos, r: number, c: number): CellPos {
	return { r: Math.max(0, r - grab.r), c: Math.max(0, c - grab.c) }
}

// vim: ts=4
