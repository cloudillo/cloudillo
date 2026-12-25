// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Document writes outside the text editor stop when write access goes. */

import { DialogContainer } from '@cloudillo/react'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import { openPublication } from '../crdt/document.js'
import '../i18n.js'
import { newSectionMap, sectionIds } from '../crdt/entities.js'
import type { StoredSection } from '../crdt/stored-types.js'
import { useRemoveSection, useWrite, type WriteFn } from '../view/section-utils.js'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/** Past `Button`'s 200 ms press animation and the queued frames. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 300)))

let unmount = () => {}
afterEach(() => unmount())

/** Sections a and b under a guard that allows writes; `allow` re-renders with another value. */
function mount() {
	document.body.replaceChildren()
	const yDoc = new Y.Doc()
	const doc = openPublication(yDoc)
	for (const id of ['a', 'b']) {
		doc.tx.set(id, new Y.Text('\n'))
		doc.s.set(id, newSectionMap({ story: id, name: id } as StoredSection))
	}
	doc.secs.push(['a', 'b'])
	const now = {} as { write: WriteFn; remove: (id: string) => Promise<boolean> }
	function Host({ allowed }: { allowed: boolean }) {
		now.write = useWrite(allowed)
		now.remove = useRemoveSection(yDoc, doc, now.write)
		return <DialogContainer />
	}
	const host = document.createElement('div')
	document.body.append(host)
	const root = createRoot(host)
	unmount = () => act(() => root.unmount())
	const allow = (allowed: boolean) => act(() => root.render(<Host allowed={allowed} />))
	allow(true)
	return { doc, now, allow }
}

it('write runs only while allowed, also when held from an earlier render', () => {
	const { now, allow } = mount()
	const held = now.write
	expect(held(() => 1)).toBe(1)
	allow(false)
	let ran = false
	expect(
		held(() => {
			ran = true
			return 1
		})
	).toBeUndefined()
	expect(ran).toBe(false)
	allow(true)
	expect(held(() => 2)).toBe(2)
	expect(now.write).toBe(held)
})

it.each([
	['removes the section', true, ['b']],
	['keeps the section when access went while the dialog was open', false, ['a', 'b']]
])('confirming %s', async (_name, allowed, left) => {
	const { doc, now, allow } = mount()
	let removed: Promise<boolean> | undefined
	act(() => {
		removed = now.remove('a')
	})
	await settle()
	allow(allowed)
	const ok = [...document.querySelectorAll<HTMLElement>('dialog button')].find(
		(b) => b.textContent === 'OK'
	)
	expect(ok).toBeDefined()
	act(() => {
		ok?.click()
	})
	await settle()
	expect(await removed).toBe(allowed)
	expect(sectionIds(doc)).toEqual(left)
})

// vim: ts=4
