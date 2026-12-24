// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Workbook-wide undo: one Y.UndoManager over `sheetData`, `sheetIds` and
// `namedRanges`, tracking USER_ORIGIN only, so remote edits, repair, import and init are never
// undone and a structural edit undoes together with the repair it ran. `styleReg` is out of scope:
// undoing an `applyStyle` must not delete a registry entry a peer has meanwhile reused (a
// missing entry resolves to the default style anyway). Rows and columns that an edit appended to
// the tail stay too: a peer may have typed there since, and empty ones look like the virtual tail.

import * as Y from 'yjs'

import type { SheetId } from '../model/ids'
import { getWorkbook } from './doc'
import { tailIds } from './mutations'
import { USER_ORIGIN } from './origins'

/** Stack-item metadata: where the edit happened, so the UI can go back there on undo */
export interface UndoMeta<Sel = unknown> {
	sheetId: SheetId
	selection: Sel
}

export interface Undo<Sel = unknown> {
	/** Undo one step; returns its meta (null when nothing was undone or it had none) */
	undo(): UndoMeta<Sel> | null
	redo(): UndoMeta<Sel> | null
	canUndo(): boolean
	canRedo(): boolean
	/** Meta attached to the next stack item (set it before each user edit) */
	setMeta(meta: UndoMeta<Sel>): void
	/** Close the open capture group: the next edit starts a new undo step */
	stopCapturing(): void
	/** Called whenever either stack changes; returns an unsubscribe */
	onStackChange(cb: () => void): () => void
	destroy(): void
}

const META = 'meta'

/** A `rowOrder`/`colOrder` entry of an appended id, or the `cells` row map made with it */
function isTailItem(item: Y.Item, tail: ReadonlySet<string>): boolean {
	const field = (item.parent as Y.AbstractType<unknown>)._item?.parentSub
	if (field === 'cells') return item.parentSub !== null && tail.has(item.parentSub)
	if (field !== 'rowOrder' && field !== 'colOrder') return false
	return item.content.getContent().some((id) => tail.has(id))
}

export function createUndo<Sel = unknown>(yDoc: Y.Doc): Undo<Sel> {
	const wb = getWorkbook(yDoc)
	const um: Y.UndoManager = new Y.UndoManager([wb.sheets, wb.sheetOrder, wb.names], {
		trackedOrigins: new Set([USER_ORIGIN]),
		// a redo deletes only what its undo restored, e.g. a deleted row
		deleteFilter: (item) => um.redoing || !isTailItem(item, tailIds(yDoc))
	})
	let current: UndoMeta<Sel> | null = null
	// while undoing/redoing: the meta of the item being replayed, carried to its mirror item
	let replay: UndoMeta<Sel> | null = null

	um.on('stack-item-added', (e) => {
		const meta = replay ?? current
		if (meta) e.stackItem.meta.set(META, meta)
	})

	const pop = (stack: typeof um.undoStack, run: () => unknown): UndoMeta<Sel> | null => {
		const top = stack[stack.length - 1]
		if (!top) return null
		replay = (top.meta.get(META) as UndoMeta<Sel> | undefined) ?? null
		try {
			return run() ? replay : null
		} finally {
			replay = null
		}
	}

	return {
		undo: () => pop(um.undoStack, () => um.undo()),
		redo: () => pop(um.redoStack, () => um.redo()),
		canUndo: () => um.canUndo(),
		canRedo: () => um.canRedo(),
		setMeta: (meta) => {
			current = meta
		},
		stopCapturing: () => um.stopCapturing(),
		onStackChange: (cb) => {
			const events = ['stack-item-added', 'stack-item-popped', 'stack-cleared'] as const
			for (const ev of events) um.on(ev, cb)
			return () => {
				for (const ev of events) um.off(ev, cb)
			}
		},
		destroy: () => um.destroy()
	}
}

// vim: ts=4
