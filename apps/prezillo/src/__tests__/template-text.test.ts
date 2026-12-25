// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Template text: an instance shows its prototype's text while its own is empty and not marked blank,
 * and keeps it when it is detached, or its template is duplicated or deleted.
 */

import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import * as Y from 'yjs'

import {
	addObjectToTemplate,
	applyTemplateToView,
	createCanvasUndo,
	deletePrototypeWithInstances,
	deleteTemplate,
	detachInstance,
	duplicateTemplate,
	duplicateView,
	getOrCreateDocument,
	getOrCreateRichText,
	isTextInherited,
	removeObjectFromTemplate,
	removeTemplateFromView,
	resetText,
	resolveRichText,
	setTextBlank,
	toObjectId,
	toTemplateId,
	toViewId,
	type YPrezilloDocument
} from '../crdt'
import type { StoredObject } from '../crdt/stored-types'
import { useResolvedRichText } from '../hooks/useResolvedRichText'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const TPL = toTemplateId('TPL1')
const VIEW = toViewId('V1')
const PROTO = toObjectId('P1')
/** Instance without an `rt` entry until the load adds an empty one */
const MISSING = toObjectId('I1')
/** Instance marked blank on purpose */
const BLANK = toObjectId('I2')
/** Instance on a slide that does not use the template: repairTemplateRefs detaches it */
const STRAY = toObjectId('I3')

const DELTA = [{ insert: 'Tem' }, { insert: 'plate', attributes: { bold: true } }]

/** Raw data first, then the load, which migrates and repairs */
function load() {
	const yDoc = new Y.Doc()
	yDoc.getMap('v').set(VIEW, { name: 'A', width: 1920, height: 1080, tpl: TPL })
	yDoc.getMap('v').set('V2', { name: 'B', width: 1920, height: 1080 })
	yDoc.getArray<string>('vo').push([VIEW, 'V2'])
	yDoc.getMap('tpl').set(TPL, { n: 'Template', w: 1920, h: 1080 })
	const protos = new Y.Array<string>()
	protos.push([PROTO])
	yDoc.getMap('tpo').set(TPL, protos)

	const o = yDoc.getMap<StoredObject>('o')
	o.set(PROTO, { t: 'T', xy: [30, 40], wh: [100, 50] } as StoredObject)
	o.set(MISSING, { t: 'T', vi: VIEW, proto: PROTO } as unknown as StoredObject)
	o.set(BLANK, { t: 'T', vi: VIEW, proto: PROTO } as unknown as StoredObject)
	o.set(STRAY, { t: 'T', vi: 'V2', proto: PROTO } as unknown as StoredObject)
	yDoc.getArray('r').push([PROTO, MISSING, BLANK, STRAY].map((id) => [0, id]))

	const rt = yDoc.getMap<Y.Text>('rt')
	const text = new Y.Text()
	rt.set(PROTO, text)
	text.applyDelta(DELTA)
	const blank = new Y.Text()
	rt.set(BLANK, blank)
	blank.setAttribute('blank', true)

	return { yDoc, doc: getOrCreateDocument(yDoc, true) }
}

type Loaded = ReturnType<typeof load>

/** A second client with the same content */
function peerOf({ yDoc }: Loaded): Loaded {
	const b = new Y.Doc()
	Y.applyUpdate(b, Y.encodeStateAsUpdate(yDoc))
	return { yDoc: b, doc: getOrCreateDocument(b, false) }
}

function sync(a: Loaded, b: Loaded) {
	Y.applyUpdate(a.yDoc, Y.encodeStateAsUpdate(b.yDoc))
	Y.applyUpdate(b.yDoc, Y.encodeStateAsUpdate(a.yDoc))
}

describe('resolveRichText', () => {
	it.each([
		['content', false, 'own'],
		['content', true, 'own'],
		['empty', false, 'proto'],
		['missing', false, 'proto'],
		['empty', true, 'own']
	])('own text %s, mark %s: shows %s', (own, mark, shown) => {
		const { yDoc, doc } = load()
		if (own === 'missing') doc.rt.delete(MISSING)
		if (own === 'content') doc.rt.get(MISSING)?.insert(0, 'Own')
		if (mark) setTextBlank(yDoc, doc, MISSING)
		const text = doc.rt.get(shown === 'own' ? MISSING : PROTO)
		expect(text).toBeDefined()
		expect(resolveRichText(doc, MISSING)).toBe(text)
		expect(isTextInherited(doc, MISSING)).toBe(shown === 'proto')
	})

	it('gives the own text without a prototype, or when its text is gone', () => {
		const { doc } = load()
		doc.rt.delete(PROTO)
		expect(resolveRichText(doc, MISSING)).toBe(doc.rt.get(MISSING))
		expect(resolveRichText(doc, PROTO)).toBeUndefined()
		doc.rt.set(PROTO, new Y.Text())
		expect(resolveRichText(doc, PROTO)).toBe(doc.rt.get(PROTO))
		expect(isTextInherited(doc, PROTO)).toBe(false)
	})
})

describe('loading', () => {
	it('adds an empty entry for an instance, which still inherits', () => {
		const { doc } = load()
		expect(doc.rt.get(MISSING)?.length).toBe(0)
		expect(isTextInherited(doc, MISSING)).toBe(true)
		expect(isTextInherited(doc, BLANK)).toBe(false)
	})

	it('keeps the text of a stray instance it detaches', () => {
		const { doc } = load()
		expect(doc.o.get(STRAY)?.proto).toBeUndefined()
		expect(doc.rt.get(STRAY)?.toDelta()).toEqual(DELTA)
	})
})

/** `migrateTextToRichText` as v0.8.23 runs it on every writable open */
function migrateLikeV0823(yDoc: Y.Doc, doc: YPrezilloDocument) {
	const toMigrate: Array<{ id: string; text: string }> = []
	doc.o.forEach((obj, id) => {
		if (obj.t !== 'T') return
		const tx = (obj as { tx?: string }).tx
		if (!doc.rt.has(id)) toMigrate.push({ id, text: tx ?? '' })
	})
	yDoc.transact(() => {
		for (const { id, text } of toMigrate) {
			const yText = new Y.Text()
			if (text) yText.insert(0, text)
			doc.rt.set(id, yText)
		}
	})
}

describe('new instances', () => {
	const instancesOn = (doc: YPrezilloDocument, view: string) =>
		[...doc.o.entries()]
			.filter(([, obj]) => obj.vi === view && obj.proto)
			.map(([id]) => toObjectId(id))

	it('have an own empty text from the start, and inherit', () => {
		const { yDoc, doc } = load()
		applyTemplateToView(yDoc, doc, toViewId('V2'), TPL)
		const [id] = instancesOn(doc, 'V2')
		expect(doc.rt.get(id)?.length).toBe(0)
		expect(resolveRichText(doc, id)).toBe(doc.rt.get(PROTO))

		const added = toObjectId('P2')
		doc.o.set(added, { t: 'T', xy: [0, 0], wh: [10, 10] } as StoredObject)
		doc.rt.set(added, new Y.Text('Second'))
		addObjectToTemplate(yDoc, doc, TPL, added)
		const second = instancesOn(doc, 'V2').find((i) => doc.o.get(i)?.proto === added)!
		expect(doc.rt.get(second)?.length).toBe(0)
		expect(resolveRichText(doc, second)?.toString()).toBe('Second')
	})

	it.each([false, true])('survive the migration of v0.8.23 (entry missing: %s)', (missing) => {
		const { yDoc, doc } = load()
		applyTemplateToView(yDoc, doc, toViewId('V2'), TPL)
		const [id] = instancesOn(doc, 'V2')
		if (missing) doc.rt.delete(id)
		migrateLikeV0823(yDoc, doc)
		expect(doc.rt.has(id)).toBe(true)
		expect(resolveRichText(doc, id)?.toDelta()).toEqual(DELTA)
	})
})

it('two clients typing into the same inherited box keep both texts, and none of the template', () => {
	const a = load()
	const b = peerOf(a)
	for (const [{ yDoc, doc }, typed] of [
		[a, 'AAA'],
		[b, 'BBB']
	] as const) {
		getOrCreateRichText(yDoc, doc, MISSING).insert(0, typed)
	}
	sync(a, b)
	const text = a.doc.rt.get(MISSING)?.toString()
	expect(['AAABBB', 'BBBAAA']).toContain(text)
	expect(b.doc.rt.get(MISSING)?.toString()).toBe(text)
})

it('two clients detaching the same instance at once end up with its text once', () => {
	const a = load()
	const b = peerOf(a)
	for (const { yDoc, doc } of [a, b]) detachInstance(yDoc, doc, MISSING)
	sync(a, b)
	for (const { doc } of [a, b]) expect(doc.rt.get(MISSING)?.toDelta()).toEqual(DELTA)
})

describe('blank and reset', () => {
	it('a concurrent move keeps the mark', () => {
		const a = load()
		const b = peerOf(a)
		setTextBlank(a.yDoc, a.doc, MISSING)
		b.doc.o.set(MISSING, { ...b.doc.o.get(MISSING)!, xy: [5, 5] })
		sync(a, b)
		for (const { doc } of [a, b]) {
			expect(doc.o.get(MISSING)?.xy).toEqual([5, 5])
			expect(resolveRichText(doc, MISSING)?.length).toBe(0)
		}
	})

	it('setTextBlank, with undo; also without an entry', () => {
		const { yDoc, doc } = load()
		for (const missing of [false, true]) {
			if (missing) doc.rt.delete(MISSING)
			const undo = createCanvasUndo(yDoc, doc)
			setTextBlank(yDoc, doc, MISSING)
			expect(resolveRichText(doc, MISSING)).toBe(doc.rt.get(MISSING))
			undo.undo()
			expect(resolveRichText(doc, MISSING)).toBe(doc.rt.get(PROTO))
			undo.destroy()
		}
	})

	it('resetText drops content and mark, with undo', () => {
		const { yDoc, doc } = load()
		doc.rt.get(BLANK)?.insert(0, 'Own')
		const undo = createCanvasUndo(yDoc, doc)
		const own = doc.rt.get(BLANK)
		resetText(yDoc, doc, BLANK)
		expect(doc.rt.get(BLANK)).toBe(own)
		expect(resolveRichText(doc, BLANK)).toBe(doc.rt.get(PROTO))
		undo.undo()
		expect(doc.rt.get(BLANK)?.toString()).toBe('Own')
		doc.rt.get(BLANK)?.delete(0, 3)
		expect(isTextInherited(doc, BLANK)).toBe(false)
	})

	it('resetText leaves a plain text object alone', () => {
		const { yDoc, doc } = load()
		resetText(yDoc, doc, PROTO)
		expect(doc.rt.get(PROTO)?.toDelta()).toEqual(DELTA)
	})
})

it('duplicateView keeps a blank box blank and an inheriting one inheriting', () => {
	const { yDoc, doc } = load()
	doc.rt.delete(MISSING)
	const view = duplicateView(yDoc, doc, VIEW)
	const copies = [...doc.o.entries()].filter(([, obj]) => obj.vi === view)
	expect(copies).toHaveLength(2)
	expect(copies.every(([id]) => doc.rt.get(id)?.length === 0)).toBe(true)
	expect(copies.map(([id]) => isTextInherited(doc, toObjectId(id))).sort()).toEqual([false, true])
})

it('a duplicated template keeps its text', () => {
	const { yDoc, doc } = load()
	const copy = duplicateTemplate(yDoc, doc, TPL)
	const [proto] = doc.tpo.get(copy)!.toArray()
	expect(proto).not.toBe(PROTO)
	expect(doc.rt.get(proto)).not.toBe(doc.rt.get(PROTO))
	expect(doc.rt.get(proto)?.toDelta()).toEqual(DELTA)
})

const detachPaths: Array<[string, (l: Loaded) => void]> = [
	[
		'detachInstance',
		({ yDoc, doc }) => {
			detachInstance(yDoc, doc, MISSING)
			detachInstance(yDoc, doc, BLANK)
		}
	],
	[
		'deletePrototypeWithInstances',
		({ yDoc, doc }) => deletePrototypeWithInstances(yDoc, doc, PROTO, 'detach-instances')
	],
	[
		'removeObjectFromTemplate',
		({ yDoc, doc }) =>
			removeObjectFromTemplate(yDoc, doc, TPL, PROTO, {
				deleteObject: true,
				detachInstances: true
			})
	],
	[
		'removeTemplateFromView',
		({ yDoc, doc }) => removeTemplateFromView(yDoc, doc, VIEW, { instanceAction: 'detach' })
	],
	[
		'deleteTemplate detach',
		({ yDoc, doc }) => deleteTemplate(yDoc, doc, TPL, { viewAction: 'detach' })
	],
	[
		'deleteTemplate keep-background',
		({ yDoc, doc }) => deleteTemplate(yDoc, doc, TPL, { viewAction: 'keep-background' })
	]
]

it.each(detachPaths)('detaching keeps the template text: %s', (_name, detach) => {
	const loaded = load()
	const { yDoc, doc } = loaded
	const undo = createCanvasUndo(yDoc, doc)
	detach(loaded)
	for (const id of [MISSING, BLANK]) {
		expect(doc.o.get(id)).toBeDefined()
		expect(doc.o.get(id)?.proto).toBeUndefined()
	}
	expect(doc.rt.get(MISSING)?.toDelta()).toEqual(DELTA)
	expect(doc.rt.get(BLANK)?.length).toBe(0)

	while (undo.undoStack.length) undo.undo()
	expect(doc.o.get(MISSING)?.proto).toBe(PROTO)
	expect(isTextInherited(doc, MISSING)).toBe(true)
	expect(isTextInherited(doc, BLANK)).toBe(false)
	expect(doc.rt.get(BLANK)?.length).toBe(0)
})

describe('useResolvedRichText', () => {
	/** The hook's latest result, from a component nothing else re-renders */
	function render(doc: YPrezilloDocument, id: typeof MISSING) {
		const shown: { text?: Y.Text } = {}
		const Probe = () => {
			shown.text = useResolvedRichText(doc, id)
			return null
		}
		const root = createRoot(document.createElement('div'))
		act(() => root.render(React.createElement(Probe)))
		return { shown, unmount: () => act(() => root.unmount()) }
	}

	it('switches with the first letter, the last one and the mark', () => {
		const { yDoc, doc } = load()
		const { shown, unmount } = render(doc, MISSING)
		const own = doc.rt.get(MISSING)!
		expect(shown.text).toBe(doc.rt.get(PROTO))
		act(() => own.insert(0, 'a'))
		expect(shown.text).toBe(own)
		act(() => own.delete(0, 1))
		expect(shown.text).toBe(doc.rt.get(PROTO))
		act(() => setTextBlank(yDoc, doc, MISSING))
		expect(shown.text).toBe(own)
		act(() => resetText(yDoc, doc, MISSING))
		expect(shown.text).toBe(doc.rt.get(PROTO))
		unmount()
	})

	it('goes back to the prototype when the entry goes', () => {
		const { doc } = load()
		const { shown, unmount } = render(doc, BLANK)
		expect(shown.text).toBe(doc.rt.get(BLANK))
		act(() => doc.rt.delete(BLANK))
		expect(shown.text).toBe(doc.rt.get(PROTO))
		unmount()
	})
})

// vim: ts=4
