// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { MAX_COLS, type RankMap } from '../model/axis'
import { type ColId, cellKey, type RowId } from '../model/ids'
import { intersectRanges, type RankRange, rangeContains } from '../model/range'
import type { MergeInfo } from '../model/records'

const TILE_ROWS = 64
const TILE_COLS = 16
/** Merges over more tiles than this go to the linear `tall` list */
const MAX_TILES = 64
/**
 * Each tall merge is compared with every other merge, so only this many of a sheet count,
 * by key order, and the rest is dropped on every peer alike. An interval tree would lift the limit.
 */
const MAX_TALL = 1000

const tileOf = (row: number, col: number) => row * (MAX_COLS / TILE_COLS) + col
/** The tiles that a merge touches, or null when they are too many */
function tilesOf(m: RankRange): number[] | null {
	const [r0, r1] = [Math.floor(m.r0 / TILE_ROWS), Math.floor(m.r1 / TILE_ROWS)]
	const [c0, c1] = [Math.floor(m.c0 / TILE_COLS), Math.floor(m.c1 / TILE_COLS)]
	if ((r1 - r0 + 1) * (c1 - c0 + 1) > MAX_TILES) return null
	const out: number[] = []
	for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) out.push(tileOf(r, c))
	return out
}

/**
 * Merges by rank for one axis revision. Overlapping merges are legal document state (two users merge
 * at once): the one whose top-left key sorts first wins, on every peer. Merges with a vanished end id,
 * inverted and 1×1 ones are skipped too. A repair keeps the same ones (`validMerges`, `crdt/repair`).
 */
export class MergeIndex {
	readonly ranges: readonly RankRange[]
	private readonly tiles = new Map<number, RankRange[]>()
	private readonly tall: RankRange[] = []

	constructor(merges: Iterable<MergeInfo>, rows: RankMap<RowId>, cols: RankMap<ColId>) {
		const found: { key: string; m: RankRange }[] = []
		for (const m of merges) {
			const r0 = rows.rankOf(m.startRow)
			const r1 = rows.rankOf(m.endRow)
			const c0 = cols.rankOf(m.startCol)
			const c1 = cols.rankOf(m.endCol)
			if (r0 < 0 || c0 < 0 || r1 < r0 || c1 < c0 || (r0 === r1 && c0 === c1)) continue
			found.push({ key: cellKey(m.startRow, m.startCol), m: { r0, c0, r1, c1 } })
		}
		// one key twice needs a mis-keyed record: the end decides, never the order of the input
		found.sort((a, b) =>
			a.key === b.key ? a.m.r1 - b.m.r1 || a.m.c1 - b.m.c1 : a.key < b.key ? -1 : 1
		)
		const out: RankRange[] = []
		this.ranges = out
		let tall = 0
		for (const { m } of found) {
			const tiles = tilesOf(m)
			if (!tiles && ++tall > MAX_TALL) continue
			const hits = (k: RankRange) => intersectRanges(k, m) !== null
			if ((tiles ? this.tall : out).some(hits)) continue
			if (tiles?.some((t) => this.tiles.get(t)?.some(hits))) continue
			out.push(m)
			if (!tiles) this.tall.push(m)
			for (const t of tiles ?? []) {
				const list = this.tiles.get(t)
				if (list) list.push(m)
				else this.tiles.set(t, [m])
			}
		}
	}

	mergeAt(r: number, c: number): RankRange | null {
		for (const m of this.tall) if (rangeContains(m, r, c)) return m
		const tile = tileOf(Math.floor(r / TILE_ROWS), Math.floor(c / TILE_COLS))
		for (const m of this.tiles.get(tile) ?? []) if (rangeContains(m, r, c)) return m
		return null
	}

	/** Inside a merge but not its top-left cell */
	isCovered(r: number, c: number): boolean {
		const m = this.mergeAt(r, c)
		return !!m && (m.r0 !== r || m.c0 !== c)
	}
}

// vim: ts=4
