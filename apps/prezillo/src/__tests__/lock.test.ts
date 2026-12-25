// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** What counts as locked, and what the lock toggles store */

import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import {
	getOrCreateDocument,
	getStackedObjects,
	isLocked,
	lockedContainerOf,
	resolveActiveContainer,
	toContainerId,
	toggleContainerLock,
	toggleContainerVisibility,
	toggleObjectLock,
	toObjectId,
	toTemplateId
} from '../crdt'
import type { StoredContainer, StoredObject } from '../crdt/stored-types'
import type { UsePrezilloDocumentResult } from '../hooks/usePrezilloDocument'
import { type UseTextEditingResult, useTextEditing } from '../hooks/useTextEditing'
import { type UseToolHandlersResult, useToolHandlers } from '../hooks/useToolHandlers'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const A = toObjectId('A')
const B = toObjectId('B')
const PROTO = toObjectId('P1')
const INST = toObjectId('I1')
const OUTER = toContainerId('L1')
const INNER = toContainerId('G1')

const rect = (extra: object = {}) =>
	({ t: 'R', xy: [0, 0], wh: [30, 40], ...extra }) as unknown as StoredObject

/** B lies on A, inside INNER, inside OUTER; INST is a bare instance of the locked PROTO */
function load() {
	const yDoc = new Y.Doc()
	// A template that owns PROTO, on INST's slide: loading detaches an instance without one
	yDoc.getMap('v').set('V1', { name: 'A', width: 1920, height: 1080, tpl: 'TPL1' })
	yDoc.getArray<string>('vo').push(['V1'])
	yDoc.getMap('tpl').set('TPL1', { n: 'Template', w: 1920, h: 1080 })
	yDoc.getMap('tpo').set('TPL1', Y.Array.from<string>([PROTO]))
	const o = yDoc.getMap<StoredObject>('o')
	o.set(A, rect())
	o.set(B, rect({ p: INNER }))
	o.set(PROTO, rect({ k: true }))
	o.set(INST, { t: 'R', vi: 'V1', proto: PROTO } as unknown as StoredObject)
	const c = yDoc.getMap<StoredContainer>('c')
	c.set(OUTER, { t: 'L', xy: [0, 0] })
	c.set(INNER, { t: 'G', xy: [0, 0], p: OUTER })
	const ch = yDoc.getMap<Y.Array<[0 | 1, string]>>('ch')
	ch.set(OUTER, Y.Array.from<[0 | 1, string]>([[1, INNER]]))
	ch.set(INNER, Y.Array.from<[0 | 1, string]>([[0, B]]))
	yDoc.getArray<[0 | 1, string]>('r').push([
		[0, A],
		[1, OUTER]
	])
	return { yDoc, doc: getOrCreateDocument(yDoc, true) }
}

describe('isLocked', () => {
	it('follows the own lock, which leaves no key behind on a plain object', () => {
		const { yDoc, doc } = load()
		expect(isLocked(doc, A)).toBe(false)
		toggleObjectLock(yDoc, doc, A)
		expect(isLocked(doc, A)).toBe(true)
		toggleObjectLock(yDoc, doc, A)
		expect(isLocked(doc, A)).toBe(false)
		expect(doc.o.get(A)).not.toHaveProperty('k')
	})

	it.each([
		['its container', INNER],
		['an outer container', OUTER]
	])('follows the lock of %s', (_name, id) => {
		const { yDoc, doc } = load()
		expect(getStackedObjects(doc, A)).toEqual([B])
		toggleContainerLock(yDoc, doc, id)
		expect(isLocked(doc, B)).toBe(true)
		expect(isLocked(doc, A)).toBe(false)
		expect(getStackedObjects(doc, A)).toEqual([])
		toggleContainerLock(yDoc, doc, id)
		expect(isLocked(doc, B)).toBe(false)
		expect(doc.c.get(id)).not.toHaveProperty('k')
	})

	it('ends on containers that contain each other', () => {
		const { doc } = load()
		doc.c.set(OUTER, { t: 'L', xy: [0, 0], p: INNER })
		expect(isLocked(doc, B)).toBe(false)
		doc.c.set(OUTER, { t: 'L', xy: [0, 0], p: INNER, k: true })
		expect(isLocked(doc, B)).toBe(true)
	})

	it('is inherited from the prototype until the instance is unlocked', () => {
		const { yDoc, doc } = load()
		expect(isLocked(doc, INST)).toBe(true)
		toggleObjectLock(yDoc, doc, INST)
		expect(doc.o.get(INST)?.k).toBe(false)
		expect(isLocked(doc, INST)).toBe(false)
		expect(isLocked(doc, PROTO)).toBe(true)
		toggleObjectLock(yDoc, doc, INST)
		expect(isLocked(doc, INST)).toBe(true)
	})
})

it('toggles container visibility', () => {
	const { yDoc, doc } = load()
	toggleContainerVisibility(yDoc, doc, OUTER)
	expect(doc.c.get(OUTER)?.v).toBe(false)
	toggleContainerVisibility(yDoc, doc, OUTER)
	expect(doc.c.get(OUTER)).not.toHaveProperty('v')
})

it('startTextEdit opens and writes nothing on a locked object', () => {
	const { yDoc, doc } = load()
	const T = toObjectId('T1')
	doc.o.set(T, rect({ t: 'T', k: true }))
	const prezillo = {
		yDoc,
		doc,
		edit: (fn: () => unknown) => fn(),
		undoManager: new Y.UndoManager(doc.o),
		cloudillo: { access: 'write' },
		selectedIds: new Set()
	} as unknown as UsePrezilloDocumentResult
	const shown: { hook?: UseTextEditingResult } = {}
	const Probe = () => {
		shown.hook = useTextEditing({ prezillo })
		return null
	}
	const root = createRoot(document.createElement('div'))
	act(() => root.render(React.createElement(Probe)))
	let updates = 0
	yDoc.on('update', () => updates++)

	act(() => shown.hook?.startTextEdit(T))
	expect(shown.hook?.editingTextId).toBeNull()
	expect(updates).toBe(0)

	toggleObjectLock(yDoc, doc, T)
	act(() => shown.hook?.startTextEdit(T))
	expect(shown.hook?.editingTextId).toBe(T)
	expect(doc.rt.has(T)).toBe(true)
	act(() => root.unmount())
})

describe('lockedContainerOf', () => {
	it('returns the nearest locked container', () => {
		const { yDoc, doc } = load()
		expect(lockedContainerOf(doc, undefined)).toBeUndefined()
		expect(lockedContainerOf(doc, INNER)).toBeUndefined()
		toggleContainerLock(yDoc, doc, OUTER)
		expect(lockedContainerOf(doc, INNER)).toBe(OUTER)
		toggleContainerLock(yDoc, doc, INNER)
		expect(lockedContainerOf(doc, INNER)).toBe(INNER)
	})

	it('ends on containers that contain each other', () => {
		const { doc } = load()
		doc.c.set(OUTER, { t: 'L', xy: [0, 0], p: INNER })
		expect(lockedContainerOf(doc, INNER)).toBeUndefined()
	})
})

describe('resolveActiveContainer', () => {
	const SECOND = toContainerId('L2')
	function loadTwo() {
		const { yDoc, doc } = load()
		doc.c.set(SECOND, { t: 'L', xy: [0, 0] })
		doc.r.push([[1, SECOND]])
		return { yDoc, doc }
	}

	it('keeps the chosen layer, locked or not, while it exists', () => {
		const { yDoc, doc } = loadTwo()
		expect(resolveActiveContainer(doc, SECOND)).toBe(SECOND)
		toggleContainerLock(yDoc, doc, SECOND)
		expect(resolveActiveContainer(doc, SECOND)).toBe(SECOND)
		doc.c.delete(SECOND)
		expect(resolveActiveContainer(doc, SECOND)).toBe(OUTER)
	})

	it('else takes the first unlocked layer, else the first', () => {
		const { yDoc, doc } = loadTwo()
		expect(resolveActiveContainer(doc, null)).toBe(OUTER)
		toggleContainerLock(yDoc, doc, OUTER)
		expect(resolveActiveContainer(doc, null)).toBe(SECOND)
		toggleContainerLock(yDoc, doc, SECOND)
		expect(resolveActiveContainer(doc, null)).toBe(OUTER)
	})

	it('is null without layers', () => {
		const { doc } = load()
		doc.r.delete(1, 1)
		expect(resolveActiveContainer(doc, null)).toBeNull()
	})
})

describe('drawing', () => {
	const TPL = toTemplateId('TPL1')
	const stroke = { startX: 5000, startY: 5000, x: 5100, y: 5100 }

	function setup(activeTool = 'rect') {
		const { yDoc, doc } = load()
		const prezillo = {
			yDoc,
			doc,
			edit: (fn: () => unknown) => fn(),
			activeTool,
			setActiveTool: () => {},
			selectObject: () => {}
		} as unknown as UsePrezilloDocumentResult
		let refusals = 0
		const shown: { hook?: UseToolHandlersResult } = {}
		const Probe = () => {
			shown.hook = useToolHandlers({
				prezillo,
				templateLayouts: new Map([[TPL, { x: -3000, y: 0, width: 1920, height: 1080 }]]),
				isResizing: false,
				dragState: null,
				setDragState: () => {},
				selectedContainerId: INNER,
				selectedSymbolId: null,
				isReadOnly: false,
				startTextEdit: () => {},
				onLockedLayer: () => refusals++
			})
			return null
		}
		const root = createRoot(document.createElement('div'))
		act(() => root.render(React.createElement(Probe)))
		const before = new Set(doc.o.keys())
		/** Draw as the canvas does: a refused start gets no end */
		const draw = (evt = stroke) => {
			let started: unknown
			act(() => {
				started = shown.hook?.handleToolStart(evt)
			})
			if (started !== false) act(() => shown.hook?.handleToolEnd())
			return started
		}
		const created = () => [...doc.o.keys()].filter((id) => !before.has(id))
		return { yDoc, doc, refused: () => refusals, shown, draw, created, root }
	}

	it('creates the object in the selected layer', () => {
		const { doc, refused, draw, created, root } = setup()
		expect(draw()).toBeUndefined()
		expect(created()).toHaveLength(1)
		expect(doc.o.get(created()[0])?.p).toBe(INNER)
		expect(refused()).toBe(0)
		act(() => root.unmount())
	})

	it('is refused, once, when a container around the selected layer is locked', () => {
		const { yDoc, doc, refused, shown, draw, created, root } = setup()
		toggleContainerLock(yDoc, doc, OUTER)
		expect(draw()).toBe(false)
		expect(shown.hook?.toolEvent).toBeUndefined()
		expect(created()).toEqual([])
		expect(refused()).toBe(1)
		act(() => root.unmount())
	})

	it('still works on a template, which is in no layer', () => {
		const { yDoc, doc, refused, draw, created, root } = setup()
		toggleContainerLock(yDoc, doc, INNER)
		expect(draw({ startX: -2900, startY: 100, x: -2800, y: 200 })).toBeUndefined()
		// The prototype, and its instance on the slide
		expect(created()).toHaveLength(2)
		expect(doc.tpo.get(TPL)?.toArray()).toContain(created()[0])
		expect(refused()).toBe(0)
		act(() => root.unmount())
	})

	it.each(['image', 'document'])('does not refuse the %s tool, which uses a picker', (tool) => {
		const { yDoc, doc, refused, shown, root } = setup(tool)
		toggleContainerLock(yDoc, doc, INNER)
		let started: unknown
		act(() => {
			started = shown.hook?.handleToolStart(stroke)
		})
		expect(started).toBeUndefined()
		expect(refused()).toBe(0)
		act(() => root.unmount())
	})
})

// vim: ts=4
