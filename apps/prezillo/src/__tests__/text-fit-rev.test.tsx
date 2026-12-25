// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `useTextFitRev` changes with the texts and named styles, but only while some box grows. */

import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import { getOrCreateDocument, toObjectId } from '../crdt'
import type { StoredObject } from '../crdt/stored-types'
import { useTextFitRev } from '../hooks/useTextFitRev'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const T = toObjectId('T1')

let unmount = () => {}
afterEach(() => unmount())

type Listener = Parameters<Y.AbstractType<unknown>['observeDeep']>[0]
const listeners = new Map<unknown, Set<Listener>>()

/** Record who observes `type` from now on */
function countListeners(type: Pick<Y.AbstractType<unknown>, 'observeDeep' | 'unobserveDeep'>) {
	const active = new Set<Listener>()
	listeners.set(type, active)
	const { observeDeep, unobserveDeep } = type
	type.observeDeep = (fn) => {
		active.add(fn)
		observeDeep.call(type, fn)
	}
	type.unobserveDeep = (fn) => {
		active.delete(fn)
		unobserveDeep.call(type, fn)
	}
}

function setup(tf?: 'G') {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	doc.o.set(T, { t: 'T', xy: [0, 0], wh: [300, 40], tf } as unknown as StoredObject)
	doc.rt.set(T, new Y.Text('Text'))

	countListeners(doc.rt)
	countListeners(doc.st)

	const seen: number[] = []
	const Probe = () => {
		seen.push(useTextFitRev(doc))
		return null
	}
	const root = createRoot(document.createElement('div'))
	act(() => root.render(<Probe />))
	unmount = () => {
		act(() => root.unmount())
		unmount = () => {}
	}

	const type = () => act(() => doc.rt.get(T)?.insert(0, 'a'))
	const restyle = () =>
		act(() => {
			yDoc.getMap('st').set('S1', { n: 'Style', ty: 'T', fs: 20 })
		})
	return { doc, rev: () => seen.at(-1), type, restyle }
}

it('changes on typing and on a named style change while a box grows', () => {
	const { rev, type, restyle } = setup('G')
	const start = rev()
	type()
	const typed = rev()
	expect(typed).not.toBe(start)
	restyle()
	expect(rev()).not.toBe(typed)
})

it('stays still while no box grows', () => {
	const { rev, type, restyle } = setup()
	const start = rev()
	type()
	restyle()
	expect(rev()).toBe(start)
})

it('stops listening on unmount', () => {
	const { rt, st } = setup('G').doc
	unmount()
	expect([rt, st].map((map) => listeners.get(map)?.size)).toEqual([0, 0])
})

// vim: ts=4
