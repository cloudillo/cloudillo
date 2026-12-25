// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as Y from 'yjs'

import { META_ORIGIN, openPublication, setMeta } from '../crdt/document.js'
import { FULL_CROP, sectionIds, sectionOf } from '../crdt/entities.js'
import { addFrame, anchorFrame, deleteFrame } from '../crdt/frame-ops.js'
import { setPageSize } from '../crdt/master-ops.js'
import { addSection, deleteSection, duplicateSection, moveSection } from '../crdt/section-ops.js'
import type { StoredFrame, StoredSection } from '../crdt/stored-types.js'
import { updateStyle } from '../crdt/style-ops.js'
import { readMeta } from '../crdt/type-converters.js'
import { createPublicationUndo } from '../editor/undo.js'
import { applyTemplate } from '../templates.js'

const image = (anchor: StoredFrame['anchor']): StoredFrame => ({
	t: 'img',
	anchor,
	x: 10,
	y: 20,
	w: 300,
	h: 200,
	rot: 0,
	z: 0,
	wrap: { mode: 'box', off: 0 },
	data: { crop: FULL_CROP, fit: 'cover', alt: '' }
})

/** Three sections `a b c`; `a` has text, a page-anchored, a text-anchored and a text frame. */
function setup() {
	const yDoc = new Y.Doc()
	const doc = openPublication(yDoc)
	applyTemplate(yDoc, doc, 'blank', { size: 'A4', orientation: 'portrait', lang: 'en' })
	const [a] = sectionIds(doc)
	const { first, rest, start, story } = sectionOf(doc, a) as StoredSection
	const b = addSection(yDoc, doc, { first, rest, start })
	const c = addSection(yDoc, doc, { first, rest, start })
	doc.tx.get(story)?.insert(0, 'Hello')
	const frame = addFrame(yDoc, doc, image({ sec: a, page: 0 }))
	const inText = addFrame(yDoc, doc, image({ sec: a, page: 0 }))
	if (!anchorFrame(yDoc, doc, inText, { txt: story, rel: 'text' }, {}, 2))
		throw new Error('not anchored')
	const box = addFrame(
		yDoc,
		doc,
		{ ...image({ sec: a, page: 0 }), t: 'txt', data: {} },
		{ paras: [{}] }
	)
	return { yDoc, doc, a, b, c, frame, inText, box }
}

type Setup = ReturnType<typeof setup>

/** Every root in the undo scope; stories as deltas, as `toJSON` drops their marks and markers. */
const snapshot = ({ doc }: Setup) => ({
	tx: Object.fromEntries([...doc.tx.entries()].map(([id, t]) => [id, t.toDelta()])),
	f: doc.f.toJSON(),
	st: doc.st.toJSON(),
	ms: doc.ms.toJSON(),
	s: doc.s.toJSON(),
	secs: doc.secs.toJSON(),
	m: doc.m.toJSON()
})

const OPS: [string, (s: Setup) => void][] = [
	[
		'add section',
		({ yDoc, doc, a }) => {
			const { first, rest, start } = sectionOf(doc, a) as StoredSection
			addSection(yDoc, doc, { first, rest, start }, undefined, 1)
		}
	],
	['move section', ({ yDoc, doc, a }) => moveSection(yDoc, doc, a, 2)],
	['delete section', ({ yDoc, doc, a }) => deleteSection(yDoc, doc, a)],
	['duplicate section', ({ yDoc, doc, a }) => void duplicateSection(yDoc, doc, a, ' (copy)')],
	['page size', ({ yDoc, doc }) => setPageSize(yDoc, doc, 1_000_000, 2_000_000)],
	['facing pages', ({ yDoc, doc }) => setMeta(yDoc, doc, { facing: true })],
	[
		'style change',
		({ yDoc, doc }) =>
			updateStyle(yDoc, doc, readMeta(doc.m).styleMap.p as string, {
				name: 'Renamed',
				props: { align: 'right', spaceAfter: undefined }
			})
	],
	['add frame', ({ yDoc, doc, b }) => void addFrame(yDoc, doc, image({ sec: b, page: 0 }))],
	['delete frame', ({ yDoc, doc, frame }) => deleteFrame(yDoc, doc, frame)],
	['delete text-anchored frame', ({ yDoc, doc, inText }) => deleteFrame(yDoc, doc, inText)],
	['delete text frame', ({ yDoc, doc, box }) => deleteFrame(yDoc, doc, box)]
]

describe('createPublicationUndo', () => {
	it.each(OPS)('restores the document after: %s', (_name, op) => {
		const s = setup()
		const um = createPublicationUndo(s.yDoc, s.doc)
		const before = snapshot(s)
		op(s)
		expect(snapshot(s)).not.toEqual(before)
		expect(um.undoStack).toHaveLength(1)
		um.undo()
		expect(snapshot(s)).toEqual(before)
	})

	it('makes no step for the engine and export stamps', () => {
		const { yDoc, doc } = setup()
		const um = createPublicationUndo(yDoc, doc)
		setMeta(yDoc, doc, { engine: '9.9.9' }, META_ORIGIN)
		setMeta(yDoc, doc, { exportedAt: '2026-01-01T00:00:00.000Z' }, META_ORIGIN)
		expect(doc.m.get('engine')).toBe('9.9.9')
		expect(um.canUndo()).toBe(false)
	})
})

describe('repeated ids in secs', () => {
	/** `s` and a synced peer. */
	function peers() {
		const s = setup()
		const yDoc = new Y.Doc()
		Y.applyUpdate(yDoc, Y.encodeStateAsUpdate(s.yDoc))
		const peer = { yDoc, doc: openPublication(yDoc) }
		const sync = () => {
			Y.applyUpdate(peer.yDoc, Y.encodeStateAsUpdate(s.yDoc))
			Y.applyUpdate(s.yDoc, Y.encodeStateAsUpdate(peer.yDoc))
		}
		return { s, peer, sync }
	}

	it('reads a concurrently moved section once; the next move stores it once', () => {
		const { s, peer, sync } = peers()
		moveSection(s.yDoc, s.doc, s.a, 1)
		moveSection(peer.yDoc, peer.doc, s.a, 2)
		sync()
		expect(s.doc.secs.toArray().filter((id) => id === s.a)).toHaveLength(2)
		expect(sectionIds(s.doc)).toHaveLength(3)
		expect(sectionIds(peer.doc)).toEqual(sectionIds(s.doc))

		moveSection(s.yDoc, s.doc, s.a, 0)
		expect(s.doc.secs.toArray()).toEqual([s.a, s.b, s.c])
	})

	it('reads a section once after undoing a move a peer repeated', () => {
		const { s, peer, sync } = peers()
		const um = createPublicationUndo(s.yDoc, s.doc)
		moveSection(s.yDoc, s.doc, s.a, 1)
		sync()
		moveSection(peer.yDoc, peer.doc, s.a, 2)
		sync()
		um.undo()
		expect([...sectionIds(s.doc)].sort()).toEqual([s.a, s.b, s.c].sort())
	})

	/** `secs` = `a b a c`, read as `a b c`. */
	function repeated() {
		const s = setup()
		s.doc.secs.insert(2, [s.a])
		return s
	}

	it('moves another section to its position in the list', () => {
		const { yDoc, doc, a, b, c } = repeated()
		moveSection(yDoc, doc, b, 2)
		expect(doc.secs.toArray()).toEqual([a, c, b])
	})

	it('adds and duplicates at the position in the list', () => {
		const { yDoc, doc, a, b, c } = repeated()
		const { first, rest, start } = sectionOf(doc, a) as StoredSection
		const added = addSection(yDoc, doc, { first, rest, start }, undefined, 2)
		expect(doc.secs.toArray()).toEqual([a, b, added, c])

		doc.secs.insert(0, [c])
		const copy = duplicateSection(yDoc, doc, b, '')
		expect(doc.secs.toArray()).toEqual([c, a, b, copy, added])
	})

	it('deletes every copy', () => {
		const { yDoc, doc, a, b, c } = repeated()
		deleteSection(yDoc, doc, a)
		expect(doc.secs.toArray()).toEqual([b, c])
	})
})

// vim: ts=4
