// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Scroll offset + frozen panes → the visible ranks of each quadrant, in canvas px.

import type { SheetGeometry } from '../layout/cells'
import type { AxisLayout } from '../layout/geometry'

/** Row-number column width and column-letter row height, canvas px */
export const HEADER_W = 46
export const HEADER_H = 21

/** Virtual-tail ranks past the materialized axis that the spacer makes scrollable */
// fixed tail; grow it when the user scrolls to the end if a longer sheet is wanted
export const ROW_TAIL = 1000
export const COL_TAIL = 26

/** Columns laid out beyond each side of the scrolled band, so text overflowing in from an
 * off-screen cell is painted */
// overflow from further than 3 columns away pops in; widen or scan if that shows
const OVERFLOW_MARGIN = 3

/** A run of ranks on one axis: canvas = sheet px + `shift`, clipped to [start, end) */
export interface AxisBand {
	from: number
	to: number
	shift: number
	start: number
	end: number
}

export interface GridView {
	geom: SheetGeometry
	rows: AxisBand[]
	cols: AxisBand[]
	width: number
	height: number
}

function axisBands(
	axis: AxisLayout,
	frozen: number,
	scroll: number,
	header: number,
	size: number,
	margin: number
): AxisBand[] {
	const out: AxisBand[] = []
	const fz = axis.offsetOf(frozen)
	if (frozen > 0) {
		out.push({ from: 0, to: frozen - 1, shift: header, start: header, end: header + fz })
	}
	const start = header + fz
	if (start < size) {
		const first = axis.rankAt(fz + scroll)
		const last = axis.rankAt(fz + scroll + size - start - 1)
		out.push({
			from: Math.max(frozen, first - margin),
			to: last + margin,
			shift: header - scroll,
			start,
			end: size
		})
	}
	return out
}

/** Per axis: the frozen band (when any), then the scrolled band */
export function computeView(
	geom: SheetGeometry,
	frozenRows: number,
	frozenCols: number,
	scrollX: number,
	scrollY: number,
	width: number,
	height: number
): GridView {
	return {
		geom,
		rows: axisBands(geom.rows, frozenRows, scrollY, HEADER_H, height, 0),
		cols: axisBands(geom.cols, frozenCols, scrollX, HEADER_W, width, OVERFLOW_MARGIN),
		width,
		height
	}
}

// vim: ts=4
