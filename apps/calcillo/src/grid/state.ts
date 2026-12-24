// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// The state that the parts of the grid share: one object per mounted sheet, made by the effect in
// Grid.tsx and passed to view.ts, draw.ts, pointer.ts and commands.ts.

import type { TFunction } from 'i18next'
import type * as React from 'react'

import type { SheetId } from '../model/ids'
import type { RankRange } from '../model/range'
import type { SheetSession } from '../session/session'
import { ruleAt } from '../session/validate'
import type { Drag } from './drag'
import type { GridProps } from './Grid'
import type { Selection } from './selection'
import type { SheetLayout } from './sheet-layout'

export interface GridState {
	/** The scroll host */
	readonly host: HTMLDivElement
	readonly canvas: HTMLCanvasElement
	readonly spacer: HTMLDivElement
	/** Holds the editor */
	readonly slot: HTMLDivElement
	/** The aria-live region */
	readonly live: HTMLDivElement
	readonly ctx: CanvasRenderingContext2D
	readonly session: SheetSession
	readonly sheetId: SheetId
	readonly t: TFunction
	/** The props of the last render */
	props(): GridProps
	/** Outlives this object: undo can leave the selection of the next sheet in it */
	readonly selRef: React.RefObject<Selection>
	layout: SheetLayout | null
	/** The applied zoom; follows the prop in `sync` */
	zoom: number
	/** Host size, logical px */
	width: number
	height: number
	/** Last pointer was a finger: paint the touch handles and hit-test them */
	touchMode: boolean
	drag: Drag | null
	/** The effect was cleaned up; what still runs must not write */
	disposed: boolean
}

/** Fill and drag-move need one writable range */
export const canDragRange = (st: GridState, sel: Selection): boolean =>
	!st.props().readOnly && sel.ranges.length === 1
export const showHandles = (st: GridState): boolean =>
	st.touchMode && !st.props().editing && st.selRef.current.ranges.length === 1
/** The active cell (or its merge) when it shows a validation list's arrow */
export function dropCell(st: GridState): RankRange | undefined {
	const p = st.props()
	if (!st.layout || p.readOnly || p.editing || !p.onDropdown) return undefined
	const { r, c } = st.selRef.current.active
	const g = st.layout.nav.mergeAt(r, c) ?? { r0: r, c0: c, r1: r, c1: c }
	const rule = ruleAt(st.session, st.sheetId, g.r0, g.c0)
	return rule?.type === 'list' && !rule.hideDropdown ? g : undefined
}

// vim: ts=4
