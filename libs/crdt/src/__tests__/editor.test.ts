// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as Y from 'yjs'

import { createEditor } from '../editor.js'

const TYPING = 'typing'

function setup(captureTimeout = 500) {
	const yDoc = new Y.Doc()
	const map = yDoc.getMap<number>('m')
	const um = new Y.UndoManager([map], {
		trackedOrigins: new Set([yDoc.clientID, TYPING]),
		captureTimeout
	})
	const access = { write: true }
	const editor = createEditor<string[]>({ yDoc, undo: um, canEdit: () => access.write })
	const type = (key: string) => {
		yDoc.transact(() => map.set(key, 1), TYPING)
	}
	return { yDoc, map, um, access, editor, type }
}

describe('merge keys across a pause longer than the capture window', () => {
	const pause = () => new Promise((resolve) => setTimeout(resolve, 40))

	it.each([
		['a symbol', Symbol('gesture'), 1],
		['a string', 'slider', 2]
	])('%s', async (_name, key, steps) => {
		const { map, um, editor } = setup(20)
		editor.edit(null, () => map.set('a', 1), key)
		await pause()
		editor.edit(null, () => map.set('b', 1), key)
		expect(um.undoStack).toHaveLength(steps)
	})

	it('does not join an earlier step when the first edit of a symbol writes nothing', () => {
		const { map, um, editor } = setup(20)
		const key = Symbol('gesture')
		editor.edit(null, () => map.set('a', 1))
		editor.edit(null, () => {}, key)
		editor.edit(null, () => map.set('b', 1), key)
		expect(um.undoStack).toHaveLength(2)
	})
})

// All calls in a test run well within Yjs's 500 ms capture window
describe('createEditor', () => {
	it('refuses edit, undo and redo without access', () => {
		const { map, access, editor } = setup()
		editor.edit(['a'], () => map.set('a', 1))
		access.write = false

		let called = false
		const result = editor.edit(['b'], () => {
			called = true
			return 1
		})
		expect(result).toBeUndefined()
		expect(called).toBe(false)
		expect(editor.undo()).toBeNull()
		expect(map.get('a')).toBe(1)

		access.write = true
		editor.undo()
		access.write = false
		expect(editor.redo()).toBeNull()
		expect(map.has('a')).toBe(false)
	})

	it('makes one step per edit and returns the result of fn', () => {
		const { map, um, editor } = setup()
		expect(editor.edit(null, () => map.set('a', 1))).toBe(1)
		editor.edit(null, () => map.set('b', 1))
		expect(um.undoStack).toHaveLength(2)
		editor.undo()
		expect(map.toJSON()).toEqual({ a: 1 })
	})

	it('restores the selection on undo, redo and undo again', () => {
		const { map, editor } = setup()
		editor.edit(['a'], () => map.set('a', 1))
		editor.edit(['b'], () => map.set('b', 1))
		expect(editor.undo()).toEqual(['b'])
		expect(editor.undo()).toEqual(['a'])
		expect(editor.undo()).toBeNull()
		expect(editor.redo()).toEqual(['a'])
		expect(editor.redo()).toEqual(['b'])
		expect(editor.undo()).toEqual(['b'])
	})

	it('keeps typing after an edit as its own step without a selection', () => {
		const { map, um, editor, type } = setup()
		editor.edit(['a'], () => map.set('a', 1))
		type('t1')
		type('t2')
		expect(um.undoStack).toHaveLength(2)
		expect(editor.undo()).toBeNull()
		expect(map.toJSON()).toEqual({ a: 1 })
		expect(editor.redo()).toBeNull()
		expect(map.toJSON()).toEqual({ a: 1, t1: 1, t2: 1 })
	})

	it('joins a nested edit to the outer step', () => {
		const { map, um, editor } = setup()
		editor.edit(['outer'], () => {
			map.set('a', 1)
			editor.edit(['inner'], () => map.set('b', 1))
			map.set('c', 1)
		})
		expect(um.undoStack).toHaveLength(1)
		expect(editor.undo()).toEqual(['outer'])
		expect(map.size).toBe(0)
	})

	it('merges consecutive edits with the same key into one step', () => {
		const { map, um, editor } = setup()
		editor.edit(['a'], () => map.set('a', 1), 'k')
		editor.edit(['b'], () => map.set('a', 2), 'k')
		editor.edit(['b'], () => map.set('a', 3), 'k')
		expect(um.undoStack).toHaveLength(1)
		expect(editor.undo()).toEqual(['a'])
		expect(map.has('a')).toBe(false)
	})

	it('starts a new step for another key, no key, or after an undo', () => {
		const { map, um, editor } = setup()
		editor.edit(null, () => map.set('a', 1), 'k')
		editor.edit(null, () => map.set('a', 2), 'other')
		expect(um.undoStack).toHaveLength(2)
		editor.edit(null, () => map.set('a', 3))
		expect(um.undoStack).toHaveLength(3)
		editor.edit(null, () => map.set('a', 4), 'other')
		expect(um.undoStack).toHaveLength(4)
		editor.undo()
		expect(map.get('a')).toBe(3)
		editor.edit(null, () => map.set('a', 5), 'other')
		expect(um.undoStack).toHaveLength(4)
		editor.undo()
		expect(map.get('a')).toBe(3)
	})

	it('keeps typing after a keyed edit out of its step', () => {
		const { map, um, editor, type } = setup()
		editor.edit(['a'], () => map.set('a', 1), 'k')
		type('t')
		expect(um.undoStack).toHaveLength(2)
		editor.edit(['a'], () => map.set('a', 2), 'k')
		expect(um.undoStack).toHaveLength(3)
		editor.undo()
		expect(map.toJSON()).toEqual({ a: 1, t: 1 })
		editor.undo()
		expect(map.toJSON()).toEqual({ a: 1 })
	})

	it('writes with a custom origin', () => {
		const yDoc = new Y.Doc()
		const map = yDoc.getMap<number>('m')
		const origin = Symbol('user')
		const um = new Y.UndoManager([map], { trackedOrigins: new Set([origin]) })
		const editor = createEditor<string[]>({ yDoc, undo: um, canEdit: () => true, origin })
		const origins: unknown[] = []
		yDoc.on('afterTransaction', (tr: Y.Transaction) => {
			origins.push(tr.origin)
		})
		editor.edit(['a'], () => map.set('a', 1))
		expect(origins).toEqual([origin])
		expect(editor.undo()).toEqual(['a'])
		expect(map.has('a')).toBe(false)
	})

	it('recovers when fn throws', () => {
		const { map, editor, type } = setup()
		expect(() =>
			editor.edit(['a'], () => {
				throw new Error('boom')
			})
		).toThrow('boom')
		type('t')
		expect(editor.undo()).toBeNull()
		editor.edit(['b'], () => map.set('b', 1))
		expect(editor.undo()).toEqual(['b'])
	})
})

describe('followUp', () => {
	/** An entry inserted with the value 1 as its own step */
	function inserted() {
		const fixture = setup()
		fixture.editor.edit(['a'], () => fixture.map.set('a', 1))
		const { editor, map, yDoc } = fixture
		// nested, as the apps' own writers are
		const follow = () =>
			editor.followUp(map, 'a', () => yDoc.transact(() => map.set('a', 9), yDoc.clientID))
		return { ...fixture, follow }
	}

	it('joins the step that inserted the entry', () => {
		const { map, um, editor, follow } = inserted()
		editor.edit(['b'], () => map.set('b', 1))
		follow()
		expect(map.get('a')).toBe(9)
		expect(um.undoStack).toHaveLength(2)

		expect(editor.undo()).toEqual(['b'])
		expect(map.toJSON()).toEqual({ a: 9 })
		expect(editor.undo()).toEqual(['a'])
		expect(map.size).toBe(0)
		expect(editor.redo()).toEqual(['a'])
		expect(map.toJSON()).toEqual({ a: 9 })
		expect(editor.undo()).toEqual(['a'])
		expect(map.size).toBe(0)
	})

	it('undoes an edit made before it together with the insert', () => {
		const { map, editor, follow } = inserted()
		editor.edit(['a'], () => map.set('a', 2))
		follow()
		editor.undo()
		expect(map.has('a')).toBe(false)
		while (editor.redo()) {}
		expect(map.get('a')).toBe(9)
	})

	it('keeps an edit made after it as its own step', () => {
		const { map, editor, follow } = inserted()
		follow()
		editor.edit(['a'], () => map.set('a', 3))
		editor.undo()
		expect(map.get('a')).toBe(9)
		editor.undo()
		expect(map.has('a')).toBe(false)
		editor.redo()
		expect(map.get('a')).toBe(9)
		editor.redo()
		expect(map.get('a')).toBe(3)
	})

	it('keeps the redo stack', () => {
		const { map, um, editor, follow } = inserted()
		editor.edit(['b'], () => map.set('b', 1))
		editor.undo()
		follow()
		expect(um.redoStack).toHaveLength(1)
		editor.redo()
		expect(map.toJSON()).toEqual({ a: 9, b: 1 })
	})

	it('is refused without access', () => {
		const { map, access, follow } = inserted()
		access.write = false
		follow()
		expect(map.get('a')).toBe(1)
	})
})

// vim: ts=4
