// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Presence: publish this tab's `{ sheet, cell, range, editing }` on the
// awareness state, and turn the peers' states into overlay marks. Peer state is untrusted:
// every field is validated before it reaches the painter; colours come from the viewer-side
// `hue` of the entry, never from the wire.

import type { PresenceEntry } from '@cloudillo/core'
import { usePresence } from '@cloudillo/react'
import * as React from 'react'

import type { SheetId } from '../model/ids'
import type { RankRange } from '../model/range'
import type { Mark } from './overlay'

/** Published on the awareness state next to the platform `user` field. Ranks, 0-based. */
export interface CalcilloPresence {
	sheet: SheetId
	cell: { r: number; c: number }
	range?: RankRange
	editing?: boolean
}

/** The slice of a Yjs `Awareness` this needs (calcillo does not depend on y-protocols) */
export interface AwarenessLike {
	getLocalState(): Record<string, unknown> | null
	setLocalState(state: Record<string, unknown> | null): void
}

// Ranks, not row/col ids, so a peer's structural edit shifts the drawn box until the next
// move; switch to ids if that confuses users (tail cells have none yet)
export function usePublishPresence(
	awareness: AwarenessLike | undefined,
	p: CalcilloPresence | null
): void {
	const key = p ? JSON.stringify(p) : ''
	// `key` is the value of `p`
	React.useEffect(() => {
		if (!awareness) return
		const cur = awareness.getLocalState() ?? {}
		const next = p ?? {
			sheet: undefined,
			cell: undefined,
			range: undefined,
			editing: undefined
		}
		awareness.setLocalState({ ...cur, ...next })
	}, [awareness, key])
}

const isRank = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0

function readCell(v: unknown): { r: number; c: number } | undefined {
	if (!v || typeof v !== 'object') return undefined
	const o = v as Record<string, unknown>
	return isRank(o.r) && isRank(o.c) ? { r: o.r, c: o.c } : undefined
}

function readRange(v: unknown): RankRange | undefined {
	if (!v || typeof v !== 'object') return undefined
	const o = v as Record<string, unknown>
	if (!isRank(o.r0) || !isRank(o.c0) || !isRank(o.r1) || !isRank(o.c1)) return undefined
	return {
		r0: Math.min(o.r0, o.r1),
		c0: Math.min(o.c0, o.c1),
		r1: Math.max(o.r0, o.r1),
		c1: Math.max(o.c0, o.c1)
	}
}

/** Remote users' ranges on `sheetId` as overlay marks; malformed states are skipped */
export function remoteMarks(entries: readonly PresenceEntry[], sheetId: SheetId): Mark[] {
	const out: Mark[] = []
	for (const e of entries) {
		if (e.self || e.state?.sheet !== sheetId) continue
		const cell = readCell(e.state.cell)
		if (!cell) continue
		out.push({
			range: readRange(e.state.range) ?? { r0: cell.r, c0: cell.c, r1: cell.r, c1: cell.c },
			cell,
			color: `hsl(${e.hue} 70% 45%)`,
			dashed: e.state.editing === true
		})
	}
	return out
}

/** `remoteMarks` of the current peers; needs a `<PresenceProvider>` above */
export function useRemoteMarks(sheetId: SheetId): Mark[] {
	const { entries } = usePresence()
	return React.useMemo(() => remoteMarks(entries, sheetId), [entries, sheetId])
}

// vim: ts=4
