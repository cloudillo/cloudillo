// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `editor.run` checks the access of now, also for handlers holding an earlier render's editor. */

import { DialogContainer } from '@cloudillo/react'
import { jest } from '@jest/globals'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import { openPublication } from '../crdt/document.js'
import '../i18n.js'
import { newSectionMap } from '../crdt/entities.js'
import type { StoredSection } from '../crdt/stored-types.js'
import type { Undo } from '../editor/undo.js'
import { type Editor, useEditor } from '../editor/useEditor.js'
import type { LayoutState } from '../layout/useLayout.js'
import { Toolbar } from '../toolbar/Toolbar.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Past `Button`'s 200 ms press animation and the queued frames. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 300)))

// The toolbar's unlabelled inputs each log their whole element; other errors still show.
const logError = console.error
beforeAll(() => {
	jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
		if (!String(args[0]).includes('has no label')) logError(...args)
	})
})
afterAll(() => jest.restoreAllMocks())

let unmount = () => {}
afterEach(() => unmount())

interface Access {
	canInput: boolean
	readOnlyReason?: 'engine'
}
const ALLOWED: Access = { canInput: true }

const undo = { canUndo: false, canRedo: false } as Undo
const pages: LayoutState['pages'] = new Map()
const sections: LayoutState['sections'] = []

/** Story `a` with "Hello" selected, edit access given; `allow` re-renders with another access. */
function mount() {
	document.body.replaceChildren()
	const yDoc = new Y.Doc()
	const doc = openPublication(yDoc)
	const text = new Y.Text('Hello world\n')
	doc.tx.set('a', text)
	doc.s.set('a', newSectionMap({ story: 'a', name: 'a' } as StoredSection))
	doc.secs.push(['a'])
	const now = {} as { editor: Editor }
	const onRefusedEdit = jest.fn()
	function Host({ canInput, readOnlyReason }: Access) {
		const layout = { pages, sections, readOnlyReason } as unknown as LayoutState
		const editor = useEditor({ yDoc, doc, layout, canInput, label: 'Text', onRefusedEdit })
		now.editor = editor
		return (
			<>
				<Toolbar yDoc={yDoc} doc={doc} editor={editor} undo={undo} />
				<DialogContainer />
			</>
		)
	}
	const host = document.createElement('div')
	document.body.append(host)
	const root = createRoot(host)
	unmount = () => act(() => root.unmount())
	const allow = (access: Access) => act(() => root.render(<Host {...access} />))
	allow(ALLOWED)
	act(() => now.editor.select({ story: 'a', anchor: 0, head: 5 }))
	return { text, now, allow, onRefusedEdit }
}

const CASES: [string, Access, boolean, number][] = [
	['runs while access is kept', ALLOWED, true, 0],
	['is refused without input', { canInput: false }, false, 0],
	['is refused while read-only', { canInput: true, readOnlyReason: 'engine' }, false, 1]
]

it.each(CASES)('a held editor %s', (_name, access, ok, refusals) => {
	const { text, now, allow, onRefusedEdit } = mount()
	const held = now.editor
	allow(access)
	let ran: boolean | undefined
	act(() => {
		ran = held.run((t, from) => {
			t.insert(from, 'X')
			return from + 1
		})
	})
	expect(ran).toBe(ok)
	expect(text.toString()).toBe(ok ? 'XHello world\n' : 'Hello world\n')
	expect(onRefusedEdit).toHaveBeenCalledTimes(refusals)
})

/** Click the element matching `selector` whose text is `label`. */
async function click(selector: string, label: string) {
	const el = [...document.querySelectorAll<HTMLElement>(selector)].find(
		(e) => e.textContent?.trim() === label
	)
	if (!el) throw new Error(`No ${selector} "${label}"`)
	act(() => el.click())
	await settle()
}

/** Type into the dialog's controlled input (React tracks the value through its own setter). */
function type(value: string) {
	const input = document.querySelector<HTMLInputElement>('dialog input')
	if (!input) throw new Error('No dialog input')
	const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
	act(() => {
		set?.call(input, value)
		input.dispatchEvent(new Event('input', { bubbles: true }))
	})
}

it.each(CASES)('the Link dialog, confirmed: %s', async (_name, access, ok) => {
	const { text, allow } = mount()
	await click('button', 'Insert')
	await click('[role="menuitem"]', 'Link…')
	type('https://example.com')
	allow(access)
	await click('dialog button', 'OK')
	expect(document.querySelector('dialog')).toBeNull()
	const linked = text.toDelta().some((op: { attributes?: object }) => {
		return op.attributes && 'link' in op.attributes
	})
	expect(linked).toBe(ok)
})

// vim: ts=4
