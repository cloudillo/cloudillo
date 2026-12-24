// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { COL_ID_LEN, END_COL, END_ROW, START_COL, START_ROW } from './ids'

/** Excel's sheet size */
export const MAX_ROWS = 1_048_576
export const MAX_COLS = 16_384

/** The size of a new sheet */
export const DEFAULT_ROWS = 100
export const DEFAULT_COLS = 26

/** Rank of an id that stands for the first or the last possible line; -1 for a real one */
export function edgeRank(id: string): number {
	if (id === START_ROW || id === START_COL) return 0
	return id === END_ROW ? MAX_ROWS - 1 : id === END_COL ? MAX_COLS - 1 : -1
}

/**
 * Id ↔ rank lookup for one axis revision. Build once per revision (the caller caches it);
 * never `indexOf` per lookup.
 */
export class RankMap<Id extends string> {
	private readonly ranks = new Map<Id, number>()
	/** How many of `ids` are in `ranks` */
	private indexed = 0

	constructor(private readonly ids: readonly Id[]) {
		this.grow()
	}

	/** Index the ids the owner of the array has pushed to it since */
	grow(): void {
		for (; this.indexed < this.ids.length; this.indexed++) {
			const id = this.ids[this.indexed]
			// first occurrence wins if a concurrent edit duplicated an id
			if (!this.ranks.has(id)) this.ranks.set(id, this.indexed)
		}
	}

	get length(): number {
		return this.ids.length
	}

	/**
	 * -1 when absent. A start id is the first line, if there is one, and an end id is past the axis
	 * (`edgeRank`); `idAt` never returns either
	 */
	rankOf(id: Id): number {
		const rank = this.ranks.get(id) ?? edgeRank(id)
		return rank === 0 && !this.length ? -1 : rank
	}

	idAt(rank: number): Id | undefined {
		return this.ids[rank]
	}
}

/** `base` with `extra` ids after its end, without copying it */
export class ExtendedRankMap<Id extends string> extends RankMap<Id> {
	constructor(
		private readonly base: RankMap<Id>,
		extra: readonly Id[]
	) {
		super(extra)
	}

	override get length(): number {
		return this.base.length + super.length
	}

	override rankOf(id: Id): number {
		const rank = this.base.rankOf(id)
		if (rank >= 0) return rank
		const tail = super.rankOf(id)
		return tail < 0 ? -1 : this.base.length + tail
	}

	override idAt(rank: number): Id | undefined {
		return rank < this.base.length ? this.base.idAt(rank) : super.idAt(rank - this.base.length)
	}
}

/**
 * Where the line at `rank` is after the axis changed from `before` to `after`; -1 when it is gone.
 * A rank in the virtual tail keeps its distance from the end of the old lines: it shifts by what was
 * inserted or deleted before that, not by what was appended. The last possible one stays. `max`:
 * size of the axis with every possible line
 */
export function movedRank<Id extends string>(
	before: RankMap<Id>,
	after: RankMap<Id>,
	rank: number,
	max = before.idAt(0)?.length === COL_ID_LEN ? MAX_COLS : MAX_ROWS
): number {
	const id = before.idAt(rank)
	if (id !== undefined) return after.rankOf(id)
	if (rank === max - 1) return rank
	let end = -1 // new rank of the last old line that is left
	for (let i = before.length - 1; i >= 0 && end < 0; i--) end = after.rankOf(before.idAt(i) as Id)
	return rank - before.length + 1 + end
}

/** How many tail ids must be materialized so that `rank` exists on an axis of `length` */
export function materializeCount(length: number, rank: number): number {
	return Math.max(0, rank + 1 - length)
}

// vim: ts=4
