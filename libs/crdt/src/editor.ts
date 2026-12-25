// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as Y from 'yjs'

/**
 * Consecutive edits with the same key share an undo step. A string merges only within the manager's
 * capture window, as inputs like sliders reuse one key for separate drags. A symbol stands for one
 * gesture, like a held key, and merges whatever the pause.
 */
export type MergeKey = string | symbol

/** `Editor.edit` bound to the app's selection: undefined, without running `fn`, when read-only */
export type EditFn = <T>(fn: () => T, mergeKey?: MergeKey) => T | undefined

export interface EditorOptions {
	yDoc: Y.Doc
	/** The app's own manager; it must track `origin` */
	undo: Y.UndoManager
	canEdit: () => boolean
	/** Origin of the edits; default `yDoc.clientID` */
	origin?: unknown
}

export interface Editor<Sel> {
	/**
	 * Run a user action as exactly one undo step that remembers `sel`. Without write access `fn` is
	 * not called and the result is undefined. A void `fn` gives undefined too, so a caller that acts
	 * on success must return a value from `fn`. A nested call just joins the running step. Do not call
	 * it inside another `transact`: the step would then lose its selection.
	 *
	 * `mergeKey` is for inputs that fire continuously, see `MergeKey`.
	 */
	edit<T>(sel: Sel | null, fn: () => T, mergeKey?: MergeKey): T | undefined
	/** Undo one step; returns its selection (null: nothing undone, or none stored) */
	undo(): Sel | null
	redo(): Sel | null
	/**
	 * Finish an earlier edit later, e.g. swap the temporary id of an upload for the final one. `fn`
	 * writes the entry `key` of `map`, and that joins the undo step that inserted the entry, so undo
	 * removes it whole and redo brings back the final state. No step is added and the redo stack
	 * stays. Without write access `fn` is not called. Do not call it inside a `transact`.
	 *
	 * Limits: edits made to the entry between the insert and this call are undone together with the
	 * insert. An entry that is deleted or undone at the time of the call keeps its old state when it
	 * is restored later.
	 */
	followUp<V>(map: Y.Map<V>, key: string, fn: () => void): void
	/** Detaches from the UndoManager, which stays the caller's to destroy */
	destroy(): void
}

const META = 'selection'

/** Origin of `followUp`, which no manager tracks */
const FOLLOW_UP = Symbol('follow-up')

/** The guarded write path of an app: every user edit goes through `edit` */
export function createEditor<Sel>({ yDoc, undo: um, canEdit, origin }: EditorOptions): Editor<Sel> {
	let editing = false
	let current: Sel | null = null
	let lastKey: MergeKey | undefined
	/** `um.lastChange` as the last keyed edit left it, to reopen its step */
	let lastChange = 0

	const onAdded = ({ stackItem }: { stackItem: { meta: Map<unknown, unknown> } }) => {
		// While undoing or redoing, the item being replayed hands its selection to its mirror item
		const sel = um.currStackItem ? um.currStackItem.meta.get(META) : current
		if (sel != null) stackItem.meta.set(META, sel)
	}
	um.on('stack-item-added', onAdded)

	/** Undo or redo one step; whatever is edited next starts a new one */
	const replay = (which: 'undo' | 'redo'): Sel | null => {
		if (!canEdit()) return null
		lastKey = undefined
		const item = um[which]()
		um.stopCapturing()
		return (item?.meta.get(META) as Sel | undefined) ?? null
	}

	return {
		edit(sel, fn, mergeKey) {
			if (editing) return fn()
			if (!canEdit()) return undefined
			// 0: nothing was captured since the last edit closed its step
			const reopen = mergeKey !== undefined && mergeKey === lastKey && um.lastChange === 0
			um.stopCapturing()
			// lastChange 0: the previous edit captured nothing, so the last step is not ours to join
			if (reopen && lastChange > 0) {
				um.lastChange = typeof mergeKey === 'symbol' ? Date.now() : lastChange
			}
			lastKey = mergeKey
			editing = true
			current = sel
			try {
				// Read the id here: opening a document may replace it after the editor was created
				return yDoc.transact(fn, origin ?? yDoc.clientID)
			} finally {
				editing = false
				current = null
				// Typing right after this edit must not join its step
				lastChange = um.lastChange
				um.stopCapturing()
			}
		},
		undo: () => replay('undo'),
		redo: () => replay('redo'),
		followUp(map, key, fn) {
			if (!canEdit()) return
			const ids: Y.ID[] = []
			for (let it = map._map.get(key) ?? null; it; it = it.left) ids.push(it.id)
			const step = um.undoStack.find((s) => ids.some((id) => Y.isDeleted(s.insertions, id)))
			const client = yDoc.clientID
			const tr = yDoc.transact((tr) => {
				fn()
				return tr
			}, FOLLOW_UP)
			const clock = tr.beforeState.get(client) ?? 0
			const len = (tr.afterState.get(client) ?? 0) - clock
			if (!step || len <= 0) return
			const added = Y.createDeleteSet()
			added.clients.set(client, [{ clock, len }])
			step.insertions = Y.mergeDeleteSets([step.insertions, added])
		},
		destroy: () => um.off('stack-item-added', onAdded)
	}
}

// vim: ts=4
