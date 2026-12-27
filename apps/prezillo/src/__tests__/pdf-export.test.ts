// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * `prerenderEmbeds` dedupe/failure mapping, and the slide SVG handed to svg2pdf.js.
 *
 * Stubs are hand-rolled: the `jest` global is not injected under ESM.
 */

import { sanitizeSvg } from '@cloudillo/core'
import * as Y from 'yjs'

import {
	getOrCreateDocument,
	type PrezilloObject,
	resolveObject,
	toObjectId,
	type ViewNode
} from '../crdt'
import type { StoredObject } from '../crdt/stored-types'
import { prerenderEmbeds, renderSlideToSVG } from '../export/pdf-export'

describe('prerenderEmbeds', () => {
	it('renders each document embed once and maps failures', async () => {
		let calls = 0
		const bus = {
			requestEmbed: async () => {
				calls++
				throw new Error('nope')
			}
		}
		const doc = (id: string) => ({
			id,
			type: 'document',
			fileId: `f-${id}`,
			contentType: 'cloudillo/calcillo'
		})
		const objects = [doc('a'), doc('a'), doc('b'), { id: 'c', type: 'rect' }]
		const progress: [number, number][] = []
		const res = await prerenderEmbeds(objects as unknown as PrezilloObject[], {
			bus,
			sourceFileId: 's',
			onProgress: (d, t) => progress.push([d, t])
		})
		expect([...res.keys()].sort()).toEqual(['a', 'b'])
		expect([...res.values()].every((r) => !r.ok)).toBe(true)
		expect(calls).toBe(2)
		expect(progress[0]).toEqual([0, 2])
		expect(progress.at(-1)).toEqual([2, 2])
	})
})

describe('renderSlideToSVG', () => {
	const ID = toObjectId('O1')

	/** The slide with one stored object on it */
	async function render(stored: object) {
		const yDoc = new Y.Doc()
		yDoc.getMap<StoredObject>('o').set(ID, {
			xy: [0, 0],
			wh: [100, 0],
			...stored
		} as unknown as StoredObject)
		const doc = getOrCreateDocument(yDoc, true)
		const object = resolveObject(doc, ID) as PrezilloObject
		const view = { id: 'V1', x: 0, y: 0, width: 200, height: 100 } as unknown as ViewNode
		return renderSlideToSVG(view, [object], { doc, imageCache: new Map() })
	}

	const LINE = {
		t: 'L',
		pts: [
			[0, 0],
			[100, 0]
		],
		s: { s: '#ff0000', sw: 2, sd: '8 4', sc: 'round' }
	}

	it('writes SVG attribute names, not React ones', async () => {
		const line = (await render(LINE)).querySelector('line')
		expect(line?.getAttribute('stroke-width')).toBe('2')
		expect(line?.getAttribute('stroke-dasharray')).toBe('8 4')
		expect(line?.getAttribute('stroke-linecap')).toBe('round')
		expect(line?.hasAttribute('strokeWidth')).toBe(false)
		expect(line?.hasAttribute('marker-end')).toBe(false)
	})

	it('draws arrows as paths at the original ends and stops the line before them', async () => {
		const svg = await render({ ...LINE, ea: ['T'] })
		const line = svg.querySelector('line')
		const paths = svg.querySelectorAll('path')
		expect(svg.querySelector('marker')).toBeNull()
		expect(paths).toHaveLength(1)
		expect(paths[0].getAttribute('transform')).toBe('translate(100, 0) rotate(0) scale(2)')
		expect(paths[0].getAttribute('fill')).toBe('#ff0000')
		expect(Number(line?.getAttribute('x1'))).toBe(0)
		expect(Number(line?.getAttribute('x2'))).toBeLessThan(100)
	})

	it('turns a start arrow around', async () => {
		const svg = await render({ ...LINE, sa: ['T'] })
		expect(svg.querySelector('path')?.getAttribute('transform')).toBe(
			'translate(0, 0) rotate(180) scale(2)'
		)
	})

	it('keeps the arrows of an embedded slide', async () => {
		const svg = await render({ ...LINE, ea: ['T'] })
		svg.removeAttribute('xmlns') // jsdom would write it twice
		const clean = sanitizeSvg(new XMLSerializer().serializeToString(svg))
		expect(clean).toContain('<path')
		expect(clean).toContain('rotate(0)')
	})

	it('draws a connector as a line across its box', async () => {
		const svg = await render({ t: 'C', wh: [100, 100], s: LINE.s, ear: ['T'] })
		expect(svg.querySelectorAll('line')).toHaveLength(1)
		expect(svg.querySelectorAll('rect')).toHaveLength(1) // the background
		expect(svg.querySelector('path')?.getAttribute('transform')).toBe(
			'translate(100, 100) rotate(45) scale(2)'
		)
	})

	it('keeps the direction of a line shorter than its arrows', async () => {
		const pts = [
			[0, 0],
			[3, 0]
		]
		const line = (await render({ ...LINE, pts, sa: ['T'], ea: ['T'] })).querySelector('line')
		expect(Number(line?.getAttribute('x1'))).toBeLessThan(Number(line?.getAttribute('x2')))
	})

	// jsdom has no canvas, so this is the fallback for a blurred shadow too
	it('draws a shadow as an offset copy in the shadow colour', async () => {
		const s = { ...LINE.s, sh: [4, 6, 12, '#0000ff'] }
		const svg = await render({ ...LINE, s, ea: ['T'], o: 0.8 })
		const [shadow, line] = svg.querySelectorAll('line')
		expect(shadow.getAttribute('stroke')).toBe('#0000ff')
		const copy = shadow.closest('g[transform]')
		expect(copy?.getAttribute('transform')).toBe('translate(4, 6)')
		expect(copy?.getAttribute('opacity')).toBe('0.4')
		expect(line.getAttribute('stroke')).toBe('#ff0000')
		expect(line.closest('g[opacity]')?.getAttribute('opacity')).toBe('0.8')
		const arrows = [...svg.querySelectorAll('path')]
		expect(arrows.map((el) => el.getAttribute('fill'))).toEqual(['#0000ff', '#ff0000'])
		expect(arrows.map((el) => el.getAttribute('stroke'))).toEqual(['#0000ff', '#ff0000'])
	})
})

// vim: ts=4
