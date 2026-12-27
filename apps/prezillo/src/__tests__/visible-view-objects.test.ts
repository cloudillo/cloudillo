// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The canvas draws floating objects (no page) wherever they are, but not the invisible ones. */

import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import {
	createContainer,
	getOrCreateDocument,
	toggleContainerVisibility,
	toggleObjectVisibility,
	toObjectId,
	toViewId
} from '../crdt'
import type { StoredObject } from '../crdt/stored-types'
import { useVisibleViewObjects } from '../hooks/useViewObjects'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const VIEWS = [toViewId('V1')]
const ON_SLIDE = toObjectId('A')
const OFF_SLIDE = toObjectId('B')
const IN_LAYER = toObjectId('C')

let unmount = () => {}
afterEach(() => unmount())

it('leaves out floating objects that are invisible, themselves or through a layer', () => {
	const yDoc = new Y.Doc()
	yDoc.getMap('v').set(VIEWS[0], { name: 'A', width: 1920, height: 1080 })
	yDoc.getArray<string>('vo').push([VIEWS[0]])
	const doc = getOrCreateDocument(yDoc, true)
	const outer = createContainer(yDoc, doc, 'layer')
	const inner = createContainer(yDoc, doc, 'group', { parentId: outer })

	const add = (id: string, x: number, p?: string) =>
		doc.o.set(id, { t: 'R', xy: [x, 0], wh: [10, 10], p } as unknown as StoredObject)
	add(ON_SLIDE, 0)
	add(OFF_SLIDE, -5000)
	add(IN_LAYER, -5000, inner)
	doc.r.push([
		[0, ON_SLIDE],
		[0, OFF_SLIDE]
	])
	doc.ch.get(inner)?.push([[0, IN_LAYER]])

	let drawn: string[] = []
	const Probe = () => {
		drawn = useVisibleViewObjects(doc, VIEWS).map((obj) => obj.id)
		return null
	}
	const root = createRoot(document.createElement('div'))
	act(() => root.render(React.createElement(Probe)))
	unmount = () => act(() => root.unmount())
	expect(drawn).toEqual([ON_SLIDE, OFF_SLIDE, IN_LAYER])

	act(() => toggleObjectVisibility(yDoc, doc, ON_SLIDE))
	expect(drawn).toEqual([OFF_SLIDE, IN_LAYER])
	act(() => toggleObjectVisibility(yDoc, doc, OFF_SLIDE))
	expect(drawn).toEqual([IN_LAYER])
	act(() => toggleContainerVisibility(yDoc, doc, outer))
	expect(drawn).toEqual([])
	act(() => toggleContainerVisibility(yDoc, doc, outer))
	expect(drawn).toEqual([IN_LAYER])
})

// vim: ts=4
