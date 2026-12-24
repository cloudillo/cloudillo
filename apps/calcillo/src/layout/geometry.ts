// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Renderer-neutral axis geometry: no React, no DOM, no Yjs. The caller
// passes plain data read from the sheet and rebuilds the layout per axis/size revision.

import type { RankMap } from '../model/axis'

export const DEFAULT_ROW_HEIGHT = 21
export const DEFAULT_COL_WIDTH = 100
/** Largest stored row height or column width that is used, px */
const MAX_SIZE = 10_000

/** A stored row height or column width as used: bounded, `dflt` for one a peer got wrong */
export function boundedSize(size: unknown, dflt: number): number {
	const ok = typeof size === 'number' && Number.isFinite(size) && size >= 0
	return ok ? Math.min(size, MAX_SIZE) : dflt
}

/**
 * Pixel offsets along one axis. A rank's size includes its gridline (drawn on the far edge),
 * hidden ranks are 0, ranks past `ids.length` (virtual tail) are `defaultSize`. A stored size a
 * peer got wrong (negative, not finite) reads as `defaultSize`.
 */
export class AxisLayout<Id extends string = string> {
	/** ends[i] = offset of the far edge of rank i */
	private readonly ends: Float64Array

	constructor(
		readonly ids: RankMap<Id>,
		sizes: ReadonlyMap<Id, number>,
		hidden: ReadonlySet<Id>,
		readonly defaultSize: number
	) {
		this.ends = new Float64Array(ids.length)
		let off = 0
		for (let i = 0; i < ids.length; i++) {
			const id = ids.idAt(i) as Id
			off += hidden.has(id) ? 0 : boundedSize(sizes.get(id), defaultSize)
			this.ends[i] = off
		}
	}

	get length(): number {
		return this.ends.length
	}

	offsetOf(rank: number): number {
		if (rank <= 0) return 0
		const n = this.ends.length
		if (rank <= n) return this.ends[rank - 1]
		return (n ? this.ends[n - 1] : 0) + (rank - n) * this.defaultSize
	}

	sizeOf(rank: number): number {
		if (rank < 0) return 0
		if (rank >= this.ends.length) return this.defaultSize
		return this.ends[rank] - (rank ? this.ends[rank - 1] : 0)
	}

	/** Rank whose span contains `px` (hidden ranks never match); 0 for px < 0 */
	rankAt(px: number): number {
		if (px < 0) return 0
		const n = this.ends.length
		const end = n ? this.ends[n - 1] : 0
		if (px >= end) return n + Math.floor((px - end) / this.defaultSize)
		// first rank with ends[i] > px
		let lo = 0
		let hi = n - 1
		while (lo < hi) {
			const mid = (lo + hi) >> 1
			if (this.ends[mid] > px) hi = mid
			else lo = mid + 1
		}
		return lo
	}

	/** Size of the materialized axis plus `tail` virtual-tail ranks */
	total(tail = 0): number {
		return this.offsetOf(this.ends.length + tail)
	}
}

// vim: ts=4
