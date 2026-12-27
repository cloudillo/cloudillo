// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Which triggers the floating property bar shows */

import type { ObjectId, ObjectType } from '../../crdt'

export type BarSlot =
	| 'arrange'
	| 'font'
	| 'align'
	| 'textColor'
	| 'fill'
	| 'stroke'
	| 'arrows'
	| 'more'
	// Mode slots
	| 'done'
	| 'cancel'
	| 'reset'

/** Canvas modes, in which the bar only ends the mode */
export type BarMode = 'pivot' | 'crop' | 'gradient'

/** The active canvas mode, for what can end it: the bar, the keyboard */
export interface CanvasModeControls {
	kind: BarMode
	/** The object the mode edits; always the only selected one */
	id: ObjectId
	onDone: () => void
	onCancel: () => void
	/** Without it the mode has no Reset */
	onReset?: () => void
}

/** The bar has to fit a 320px wide screen */
export const MAX_BAR_SLOTS = 5

const TEXT: BarSlot[] = ['font', 'align', 'textColor']
const SHAPE: BarSlot[] = ['fill', 'stroke']
const LINE: BarSlot[] = ['stroke', 'arrows']

/** Types not listed have only `more` */
const TYPE_SLOTS: Partial<Record<ObjectType, BarSlot[]>> = {
	text: TEXT,
	statevar: TEXT,
	rect: SHAPE,
	ellipse: SHAPE,
	polygon: SHAPE,
	path: SHAPE,
	line: LINE,
	connector: LINE
}

/** `types` has one item per object; `more` is always the last slot, except in a mode */
export function computeBarSlots(types: readonly ObjectType[], mode?: BarMode): BarSlot[] {
	if (mode) return mode === 'crop' ? ['done', 'cancel', 'reset'] : ['done', 'cancel']

	const [first = [], ...others] = types.map((type) => TYPE_SLOTS[type] ?? [])
	const shared = first.filter((slot) => others.every((slots) => slots.includes(slot)))
	const slots: BarSlot[] = types.length > 1 ? ['arrange', ...shared] : shared
	return [...slots.slice(0, MAX_BAR_SLOTS - 1), 'more']
}

// vim: ts=4
