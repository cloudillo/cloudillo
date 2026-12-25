// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The ghost layer renders the SAME ObjectRenderer the committed layer does, so it needs the same
 * context: without `ownerTag`/`token` an image ghost has no owner to resolve against and draws a
 * "failed to load" box - which every remote drag of an image once showed all the other peers.
 */

import { MAX_PRESENCE_BOXES, type PresenceBox } from '@cloudillo/canvas-tools'
import { render } from '@testing-library/react'
import * as React from 'react'
import * as Y from 'yjs'

import { GhostEditing } from '../components/GhostEditing.js'
import { getOrCreateDocument } from '../crdt/document.js'
import type { StoredObject, YIdealloDocument } from '../crdt/stored-types.js'
import type { IdealloPresence } from '../hooks/index.js'

const IMAGE_ID = 'img1'

function makeDoc(): { doc: YIdealloDocument; objects: Record<string, StoredObject> } {
	const doc = getOrCreateDocument(new Y.Doc())
	const image: StoredObject = { t: 'I', xy: [0, 0], wh: [100, 80], fid: 'file-42' }
	doc.o.set(IMAGE_ID, image)
	doc.r.push([IMAGE_ID])
	return { doc, objects: { [IMAGE_ID]: image } }
}

type Editing = NonNullable<IdealloPresence['editing']>

function presence(editing: Editing): Map<number, IdealloPresence> {
	return new Map([[7, { user: { name: 'Peer' }, editing }]])
}

const IMAGE_DRAG: Editing = {
	action: 'drag',
	objects: [{ id: IMAGE_ID, x: 25, y: 10, width: 100, height: 80 }]
}

function renderGhosts(props: { ownerTag?: string; token?: string }) {
	const { doc, objects } = makeDoc()
	const { container } = render(
		<svg>
			<GhostEditing
				doc={doc}
				remotePresence={presence(IMAGE_DRAG)}
				objects={objects}
				{...props}
			/>
		</svg>
	)
	return container.querySelector('image')
}

describe('GhostEditing', () => {
	it('resolves an image ghost against the owner and the access token', () => {
		const node = renderGhosts({ ownerTag: 'alice.cloudillo.net', token: 'tok123' })
		const href = node?.getAttribute('href') ?? ''
		expect(href).toContain('alice.cloudillo.net')
		expect(href).toContain('file-42')
		expect(href).toContain('token=tok123')
	})

	// No owner, no <image> at all: a relative `/api/files` path resolves against the
	// bundle's origin, which is the *viewer's* own node, and a node-local fileId there can
	// name an unrelated file of theirs. The error box is the honest render.
	it('renders no image at all with no owner', () => {
		expect(renderGhosts({})).toBeNull()
	})
})

const RECT = 'r1'

/** Ghosts drawn for one remote edit of a board holding `stored` */
function ghosts(stored: Record<string, StoredObject>, editing: Editing) {
	const doc = getOrCreateDocument(new Y.Doc())
	for (const [id, obj] of Object.entries(stored)) {
		doc.o.set(id, obj)
		doc.r.push([id])
	}
	const { container } = render(
		<svg>
			<GhostEditing doc={doc} remotePresence={presence(editing)} objects={stored} />
		</svg>
	)
	return Array.from(container.querySelectorAll('.ghost-editing > g > g'))
}

function rect(x: number, y: number): StoredObject {
	return { t: 'R', xy: [x, y], wh: [100, 50] }
}

function target(over: Partial<PresenceBox> = {}): PresenceBox {
	return { id: RECT, x: 30, y: 40, width: 100, height: 50, ...over }
}

function box(ghost: Element | undefined) {
	const node = ghost?.querySelector('rect')
	return ['x', 'y', 'width', 'height'].map((name) => Number(node?.getAttribute(name)))
}

describe('GhostEditing targets', () => {
	it('draws a dragged object at its target', () => {
		const drawn = ghosts({ [RECT]: rect(0, 0) }, { action: 'drag', objects: [target()] })
		expect(box(drawn[0])).toEqual([30, 40, 100, 50])
	})

	// The commit arrives before the clear: the ghost must not travel the distance a second time
	it('does not offset an object that already sits at the target', () => {
		const drawn = ghosts({ [RECT]: rect(30, 40) }, { action: 'drag', objects: [target()] })
		expect(box(drawn[0])).toEqual([30, 40, 100, 50])
	})

	it('draws a resize', () => {
		const drawn = ghosts(
			{ [RECT]: rect(0, 0) },
			{ action: 'resize', objects: [target({ width: 200, height: 70 })] }
		)
		expect(box(drawn[0])).toEqual([30, 40, 200, 70])
	})

	it('draws a rotation', () => {
		const drawn = ghosts(
			{ [RECT]: rect(0, 0) },
			{ action: 'rotate', objects: [target({ x: 0, y: 0, rotation: 45 })] }
		)
		// Not `[transform^="rotate(45"]`: jsdom does not match a value with a parenthesis
		const turned = drawn[0]?.querySelector('[transform]')
		expect(turned?.getAttribute('transform')).toMatch(/^rotate\(45 /)
	})

	it('draws a drag that includes a zero-height connector', () => {
		const drawn = ghosts(
			{ [RECT]: rect(0, 0), c1: { t: 'C', xy: [0, 100], wh: [80, 0] } },
			{
				action: 'drag',
				objects: [target(), { id: 'c1', x: 30, y: 140, width: 80, height: 0 }]
			}
		)
		expect(drawn).toHaveLength(2)
	})

	it('draws a connector bound to a dragged object along with it', () => {
		const drawn = ghosts(
			{ [RECT]: rect(0, 0), c1: { t: 'C', xy: [100, 25], wh: [200, 0], so_: RECT } },
			{ action: 'drag', objects: [target()] }
		)
		expect(drawn).toHaveLength(2)
	})

	it('draws the drag of an older client', () => {
		const old = { objectIds: [RECT], action: 'drag', dx: 25, dy: 10 } as unknown as Editing
		const drawn = ghosts({ [RECT]: rect(5, 0) }, old)
		expect(drawn).toHaveLength(1)
		expect(box(drawn[0])).toEqual([30, 10, 100, 50])
	})

	it('draws nothing for a resize or a malformed drag of an older client', () => {
		for (const over of [{ action: 'resize' }, { dx: '1' }, { objectIds: 'r1' }]) {
			const old = { objectIds: [RECT], action: 'drag', dx: 25, dy: 10, ...over }
			expect(ghosts({ [RECT]: rect(0, 0) }, old as unknown as Editing)).toHaveLength(0)
		}
	})

	it('cuts a list that is too long', () => {
		const ids = Array.from({ length: MAX_PRESENCE_BOXES + 1 }, (_, i) => `o${i}`)
		const drawn = ghosts(Object.fromEntries(ids.map((id) => [id, rect(0, 0)])), {
			action: 'drag',
			objects: ids.map((id) => target({ id }))
		})
		expect(drawn).toHaveLength(MAX_PRESENCE_BOXES)
	})
})

// vim: ts=4
