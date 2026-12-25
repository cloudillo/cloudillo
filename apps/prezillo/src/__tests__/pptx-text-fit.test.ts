// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** A growing text box survives a PPTX round trip, and an import stops when write access is lost. */

import PptxGenJS from 'pptxgenjs'
import * as Y from 'yjs'

import { getOrCreateDocument, resolveObject, setTextBlank, toObjectId } from '../crdt'
import type { StoredObject } from '../crdt/stored-types'
import { addObjectToSlide } from '../export/pptx-shape-mapper'
import { importPptx } from '../import/import-pptx'

/** A PPTX with one text box, exported from a document */
async function exported(tf?: 'G'): Promise<ArrayBuffer> {
	const doc = getOrCreateDocument(new Y.Doc(), true)
	const id = toObjectId('T1')
	doc.o.set(id, { t: 'T', xy: [10, 10], wh: [300, 40], tf } as unknown as StoredObject)
	doc.rt.set(id, new Y.Text('Hello'))

	const pptx = new PptxGenJS()
	const object = resolveObject(doc, id)
	if (!object) throw new Error('no object')
	addObjectToSlide(pptx.addSlide(), object, { doc, imageCache: new Map(), qrCache: new Map() })
	return (await pptx.write({ outputType: 'arraybuffer' })) as ArrayBuffer
}

it.each([['G' as const], [undefined]])('keeps the text fit %s', async (tf) => {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	const { warnings } = await importPptx(yDoc, doc, await exported(tf), () => true)
	expect(warnings).toEqual([])
	const texts = [...doc.o.values()].filter((obj) => obj.t === 'T')
	expect(texts.map((obj) => (obj as { tf?: string }).tf)).toEqual([tf])
})

it('leaves the deck alone when write access is lost during the parsing', async () => {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	const before = Y.encodeStateAsUpdate(yDoc)
	let allowed = true
	const running = importPptx(yDoc, doc, await exported(), () => allowed)
	allowed = false
	await expect(running).rejects.toThrow('no write access')
	expect(Y.encodeStateAsUpdate(yDoc)).toEqual(before)
})

it('exports the shown text of template instances: inherited, own, and none for a blank one', () => {
	const yDoc = new Y.Doc()
	const doc = getOrCreateDocument(yDoc, true)
	const proto = toObjectId('P1')
	doc.o.set(proto, { t: 'T', xy: [10, 10], wh: [300, 40] } as unknown as StoredObject)
	doc.rt.set(proto, new Y.Text('Template'))
	const exportedText = (own: string, blank: boolean) => {
		const id = toObjectId('I1')
		doc.o.set(id, { t: 'T', proto } as unknown as StoredObject)
		doc.rt.set(id, new Y.Text(own))
		if (blank) setTextBlank(yDoc, doc, id)
		const slide = new PptxGenJS().addSlide()
		let text: unknown
		slide.addText = (runs) => {
			text = runs
			return slide
		}
		addObjectToSlide(slide, resolveObject(doc, id)!, {
			doc,
			imageCache: new Map(),
			qrCache: new Map()
		})
		return JSON.stringify(text)
	}
	expect(exportedText('', false)).toContain('Template')
	expect(exportedText('Own', false)).toContain('Own')
	expect(exportedText('Own', false)).not.toContain('Template')
	expect(exportedText('', true)).toBe('""')
})

// vim: ts=4
