// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { act, renderHook } from '@testing-library/react'
import { Awareness } from 'y-protocols/awareness'
import * as Y from 'yjs'

import { useDocEditor, useSelectionEdit } from '../useDocEditor.js'

const LIVE_FIELDS = ['editing']

function setup(initialProps = { synced: true, access: 'write' }) {
	const yDoc = new Y.Doc()
	const map = yDoc.getMap<number>('m')
	const undoManager = new Y.UndoManager([map], { trackedOrigins: new Set([yDoc.clientID]) })
	const awareness = new Awareness(yDoc)
	const view = renderHook(
		(props: { synced: boolean; access: string }) =>
			useDocEditor<string[]>({
				yDoc,
				awareness,
				undoManager,
				liveFields: LIVE_FIELDS,
				...props
			}),
		{ initialProps }
	)
	const set = (value: number) =>
		act(() => {
			view.result.current.editor.edit(null, () => map.set('a', value))
		})
	return { yDoc, map, undoManager, awareness, view, set }
}

let current: ReturnType<typeof setup> | undefined
afterEach(() => {
	// Stops the check interval of the awareness, which would keep jest running
	current?.awareness.destroy()
	current = undefined
})

describe('useDocEditor', () => {
	it('tracks a clientID that changed at sync, until unmount', () => {
		current = setup({ synced: false, access: 'write' })
		const { yDoc, undoManager, view, set } = current
		yDoc.clientID++
		view.rerender({ synced: true, access: 'write' })
		set(1)
		expect(undoManager.undoStack).toHaveLength(1)

		view.unmount()
		expect(undoManager.trackedOrigins.has(yDoc.clientID)).toBe(false)
	})

	it('refuses edits of an editor held from before access was lost', () => {
		current = setup()
		const { map, view } = current
		const { editor } = view.result.current
		view.rerender({ synced: true, access: 'read' })
		expect(editor.edit(null, () => map.set('a', 1))).toBeUndefined()
		expect(map.has('a')).toBe(false)
	})

	it('reports what can be undone and redone', () => {
		current = setup()
		const { view, set } = current
		const state = () => [view.result.current.canUndo, view.result.current.canRedo]
		expect(state()).toEqual([false, false])
		set(1)
		expect(state()).toEqual([true, false])
		act(() => {
			view.result.current.editor.undo()
		})
		expect(state()).toEqual([false, true])
		act(() => {
			view.result.current.editor.redo()
		})
		expect(state()).toEqual([true, false])
	})

	it('clears its live fields and stops recording on unmount', () => {
		current = setup()
		const { yDoc, map, undoManager, awareness, view } = current
		awareness.setLocalStateField('user', { name: 'A' })
		view.result.current.live?.publish({ editing: { x: 1 } })
		expect(awareness.getLocalState()?.editing).toEqual({ x: 1 })

		view.unmount()
		expect(awareness.getLocalState()?.editing).toBeUndefined()
		expect(awareness.getLocalState()?.user).toEqual({ name: 'A' })

		yDoc.transact(() => map.set('a', 1), [...undoManager.trackedOrigins][0])
		expect(undoManager.undoStack).toHaveLength(0)
	})
})

describe('useSelectionEdit', () => {
	function setupSelection(selected: string[]) {
		current = setup()
		const { map, view } = current
		const { editor } = view.result.current
		const gone = new Set<string>()
		const selection = renderHook(
			(props: { selected: string[] }) =>
				useSelectionEdit<string>({
					editor,
					selectedIds: new Set(props.selected),
					exists: (id) => !gone.has(id)
				}),
			{ initialProps: { selected } }
		)
		return { map, editor, gone, selection, held: selection.result.current }
	}

	/** The hook under test, inside `act` because undo changes state */
	const run = <T,>(fn: () => T): T => {
		let result: T | undefined
		act(() => {
			result = fn()
		})
		return result as T
	}

	it('returns the selection of the step, without ids that no longer exist', () => {
		const { map, gone, selection, held } = setupSelection(['a', 'b'])
		run(() => held.edit(() => map.set('a', 1)))
		selection.rerender({ selected: ['c'] })
		gone.add('b')
		expect(run(held.undo)).toEqual(['a'])
		expect(run(held.redo)).toEqual(['a'])
	})

	it('falls back to the current selection when none was stored', () => {
		const { map, editor, gone, selection, held } = setupSelection(['a'])
		run(() => editor.edit(null, () => map.set('a', 1)))
		selection.rerender({ selected: ['b', 'c'] })
		gone.add('c')
		expect(run(held.undo)).toEqual(['b'])
	})

	it('uses the latest selection in an edit held from an earlier render', () => {
		const { map, selection, held } = setupSelection(['a'])
		selection.rerender({ selected: ['b'] })
		expect(selection.result.current).toBe(held)
		run(() => held.edit(() => map.set('a', 1)))
		selection.rerender({ selected: ['c'] })
		expect(run(held.undo)).toEqual(['b'])
	})

	it('gives a new nudge key unless the key repeats', () => {
		const { held } = setupSelection([])
		const first = held.nudgeKey(false)
		expect(held.nudgeKey(true)).toBe(first)
		expect(held.nudgeKey(false)).not.toBe(first)
	})
})

// vim: ts=4
