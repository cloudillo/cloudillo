// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Undo keys inside RichTextEditor, with the real Quill, and the text of RichTextDisplay against what
 * measureRichTextHeight measures. `libs/canvas-text` has no jest setup, so they are tested here.
 */

import {
	type BaseTextStyle,
	measureRichTextHeight,
	RichTextDisplay,
	RichTextEditor
} from '@cloudillo/canvas-text'
import { createEditor } from '@cloudillo/crdt'
import type Quill from 'quill'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import {
	createCanvasUndo,
	getOrCreateDocument,
	isTextInherited,
	type ObjectId,
	resolveRichText,
	toObjectId
} from '../crdt'
import type { StoredObject } from '../crdt/stored-types'
import type { UsePrezilloDocumentResult } from '../hooks/usePrezilloDocument'
import { type UseTextEditingResult, useTextEditing } from '../hooks/useTextEditing'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const STYLE: BaseTextStyle = {
	fontFamily: 'serif',
	fontSize: 20,
	fontWeight: 'normal',
	fontItalic: false,
	textDecoration: 'none',
	fill: '#333333',
	textAlign: 'left',
	verticalAlign: 'top',
	lineHeight: 1.2,
	letterSpacing: 0
}
const BOX = { x: 0, y: 0, width: 300, height: 40, baseStyle: STYLE }

let unmount = () => {}
afterEach(() => unmount())

function mount(node: React.ReactNode) {
	const host = document.body.appendChild(document.createElement('div'))
	const root = createRoot(host)
	act(() => root.render(<svg>{node}</svg>))
	unmount = () => {
		act(() => root.unmount())
		host.remove()
		unmount = () => {}
	}
	return host
}

function press(host: Element, key: string, init: KeyboardEventInit = {}) {
	const evt = new KeyboardEvent('keydown', {
		key,
		ctrlKey: true,
		bubbles: true,
		cancelable: true,
		...init
	})
	act(() => {
		host.querySelector('.ql-editor')?.dispatchEvent(evt)
	})
}

describe('RichTextEditor undo keys', () => {
	function open() {
		const text = new Y.Doc().getText('t')
		const calls: string[] = []
		const quillRef: React.MutableRefObject<Quill | null> = { current: null }
		const host = mount(
			<RichTextEditor
				{...BOX}
				yText={text}
				quillRef={quillRef}
				onSave={() => calls.push('save')}
				onUndo={() => calls.push('undo')}
				onRedo={() => calls.push('redo')}
			/>
		)
		return { text, calls, host, quill: quillRef.current! }
	}

	it('go to the caller, once each', () => {
		const { calls, host } = open()
		press(host, 'z')
		expect(calls).toEqual(['undo'])
		press(host, 'Z', { shiftKey: true })
		press(host, 'y')
		expect(calls).toEqual(['undo', 'redo', 'redo'])
	})

	it('leave the typed text to the caller: the history of Quill stays empty', () => {
		const { text, host, quill } = open()
		act(() => {
			quill.insertText(0, 'Hello', 'user')
		})
		expect(text.toString()).toContain('Hello')
		const history = quill.getModule('history') as { stack: { undo: unknown[] } }
		expect(history.stack.undo).toHaveLength(0)
		press(host, 'z')
		expect(text.toString()).toContain('Hello')
	})
})

/**
 * `useTextEditing` with its editor, on a new text object: an instance of a template text, or one
 * whose creation is an undo step
 */
function openTextEditing(instance: boolean) {
	const id = toObjectId('T1')
	const proto = toObjectId('P1')
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	doc.o.set(proto, { t: 'T', xy: [0, 0], wh: [300, 40] } as unknown as StoredObject)
	doc.rt.set(proto, new Y.Text('Template'))
	const create = () => {
		const stored = instance ? { t: 'T', proto } : { t: 'T', xy: [0, 0], wh: [300, 40] }
		doc.o.set(id, stored as unknown as StoredObject)
		doc.rt.set(id, new Y.Text())
	}
	if (instance) create()
	const undoManager = createCanvasUndo(yDoc, doc)
	const docEditor = createEditor<ObjectId[]>({ yDoc, undo: undoManager, canEdit: () => true })
	if (!instance) docEditor.edit([id], create)
	const prezillo = {
		yDoc,
		doc,
		selectedIds: new Set([id]),
		edit: <R,>(fn: () => R) => docEditor.edit([id], fn),
		docEditor,
		undoManager,
		cloudillo: { access: 'write' }
	} as unknown as UsePrezilloDocumentResult

	const shown: { hook?: UseTextEditingResult } = {}
	const App = () => {
		const hook = useTextEditing({ prezillo })
		shown.hook = hook
		return hook.editingText ? (
			<RichTextEditor
				{...BOX}
				yText={hook.editingText}
				placeholder={hook.editingHint}
				quillRef={hook.quillRef}
				onSave={hook.handleTextEditSave}
				onUndo={() => hook.undoWhileEditing('undo')}
			/>
		) : null
	}
	const host = mount(<App />)
	act(() => shown.hook?.startTextEdit(id))
	const destroy = () => {
		docEditor.destroy()
		undoManager.destroy()
	}
	const quill = () => shown.hook!.quillRef.current!
	return {
		id,
		yDoc,
		doc,
		shown,
		host,
		destroy,
		undoManager,
		type: (text: string) => act(() => void quill().insertText(0, text, 'user')),
		clear: () => act(() => void quill().deleteText(0, quill().getLength(), 'user')),
		hint: () => host.querySelector<HTMLElement>('.ql-editor')?.dataset.placeholder,
		shownText: () => resolveRichText(doc, id)?.toString()
	}
}

it('undoing past the creation of the entry closes the editor', () => {
	const { id, doc, shown, host, destroy } = openTextEditing(false)
	act(() => {
		shown.hook?.quillRef.current?.insertText(0, 'Hello', 'user')
	})
	expect(doc.rt.get(id)?.toString()).toContain('Hello')

	press(host, 'z')
	expect(shown.hook?.editingTextId).toBe(id)
	expect(doc.rt.get(id)?.toString()).not.toContain('Hello')
	press(host, 'z')
	expect(shown.hook?.editingTextId).toBeNull()
	expect(host.querySelector('.ql-editor')).toBeNull()
	expect(doc.rt.has(id)).toBe(false)
	destroy()
})

describe('an inheriting text box', () => {
	it('opens empty with the template text as a hint, and closing it leaves no trace', () => {
		const { yDoc, doc, id, shown, hint, undoManager, destroy } = openTextEditing(true)
		const before = Y.encodeStateVector(yDoc)
		expect(shown.hook?.quillRef.current?.getText()).toBe('\n')
		expect(hint()).toBe('Template')
		act(() => shown.hook?.handleTextEditSave())
		expect(Y.encodeStateVector(yDoc)).toEqual(before)
		expect(undoManager.undoStack).toHaveLength(0)
		expect(isTextInherited(doc, id)).toBe(true)
		destroy()
	})

	it('is blank after typing and deleting', () => {
		const { doc, id, type, clear, hint, shownText, destroy } = openTextEditing(true)
		type('Hello')
		expect(shownText()).toBe('Hello')
		clear()
		expect(shownText()).toBe('')
		expect(isTextInherited(doc, id)).toBe(false)
		expect(hint()).toBe('')
		destroy()
	})

	it('shows the template text again when the typing is undone', () => {
		const { type, host, hint, shown, shownText, id, destroy } = openTextEditing(true)
		type('Hello')
		press(host, 'z')
		expect(shownText()).toBe('Template')
		expect(hint()).toBe('Template')
		expect(shown.hook?.editingTextId).toBe(id)
		destroy()
	})

	it('one undo takes back a deletion with its mark', () => {
		const { doc, id, type, clear, host, undoManager, shownText, destroy } =
			openTextEditing(true)
		type('Hello')
		undoManager.stopCapturing()
		clear()
		expect(undoManager.undoStack).toHaveLength(2)
		press(host, 'z')
		expect(shownText()).toBe('Hello')
		expect(doc.rt.get(id)?.getAttribute('blank')).toBeUndefined()
		press(host, 'z')
		expect(shownText()).toBe('Template')
		destroy()
	})
})

it('RichTextDisplay and measureRichTextHeight build the same lines', () => {
	const delta = [
		{ insert: 'Plain ' },
		{
			insert: 'styled',
			attributes: { bold: true, italic: true, underline: true, size: '30px' }
		},
		{ insert: '\n\nbullet' },
		{ insert: '\n', attributes: { list: 'bullet' } },
		{ insert: 'one' },
		{ insert: '\n', attributes: { list: 'ordered' } },
		{ insert: 'two' },
		{ insert: '\n', attributes: { list: 'ordered' } }
	]
	const text = new Y.Doc().getText('t')
	text.applyDelta(delta)

	let measured = ''
	const original = HTMLElement.prototype.getBoundingClientRect
	HTMLElement.prototype.getBoundingClientRect = function () {
		measured = this.innerHTML
		return { height: 200 } as DOMRect
	}
	try {
		expect(measureRichTextHeight(text.toDelta(), 300, STYLE)).toBe(200)
	} finally {
		HTMLElement.prototype.getBoundingClientRect = original
	}

	const host = mount(<RichTextDisplay {...BOX} yText={text} />)
	expect(measured).toContain('rt-list-bullet')
	expect(measured).toContain('data-index="2"')
	// The display inherits the colour of the block, so that a step can animate it
	expect(host.querySelector('foreignObject > div > div')?.innerHTML).toBe(
		measured.replaceAll('color: rgb(51, 51, 51)', 'color: inherit')
	)
})

// vim: ts=4
