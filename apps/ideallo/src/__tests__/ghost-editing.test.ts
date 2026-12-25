// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Awareness is peer-controlled and never runtime-validated. GhostEditing feeds the remote targets
 * into the routers, so its guard is the whole defence - the sibling of the one ghost-shapes.test.ts
 * covers.
 */

import { MAX_PRESENCE_BOXES, type PresenceBox } from '@cloudillo/canvas-tools'

import { isRenderableEditing } from '../components/GhostEditing.js'
import type { IdealloPresence } from '../hooks/index.js'
import { readRemotePresence } from '../hooks/useIdealloDocument.js'

type Editing = NonNullable<IdealloPresence['editing']>

function target(over: Partial<PresenceBox> = {}): PresenceBox {
	return { id: 'a', x: 12, y: -8, width: 100, height: 50, ...over }
}

function editing(over: Partial<Editing> = {}): Editing {
	return { action: 'drag', objects: [target(), target({ id: 'b' })], ...over }
}

describe('readRemotePresence', () => {
	it('skips the local client and makes every `user` safe to render', () => {
		const edit = editing()
		const presence = readRemotePresence(
			new Map<number, Record<string, unknown>>([
				[1, { user: { name: 'Me' } }],
				[2, { user: { name: 'Ann', idTag: 'ann.example' }, editing: edit }],
				[3, { user: { name: {} }, editing: edit }],
				[4, { editing: edit }]
			]),
			1
		)
		expect([...presence.keys()]).toEqual([2, 3, 4])
		expect(presence.get(2)?.user).toEqual({ name: 'Ann', idTag: 'ann.example' })
		expect(presence.get(3)?.user).toEqual({ name: '' })
		expect(presence.get(4)?.user).toEqual({ name: '' })
		for (const state of presence.values()) expect(state.editing).toBe(edit)
	})
})

describe('isRenderableEditing', () => {
	it('accepts every action a peer can broadcast', () => {
		for (const action of ['drag', 'resize', 'rotate'] as const) {
			expect(isRenderableEditing(editing({ action }))).toBe(true)
		}
		expect(isRenderableEditing(editing({ objects: [target({ rotation: 45 })] }))).toBe(true)
		expect(isRenderableEditing(editing({ objects: [] }))).toBe(true)
	})

	it('rejects an unknown action', () => {
		expect(isRenderableEditing(editing({ action: 'connector' as Editing['action'] }))).toBe(
			false
		)
	})

	it('rejects the message of an older client', () => {
		const old = { objectIds: ['a'], action: 'drag', dx: 12, dy: -8 } as unknown as Editing
		expect(isRenderableEditing(old)).toBe(false)
	})

	it('rejects a non-finite number', () => {
		for (const key of ['x', 'y', 'width', 'height', 'rotation'] as const) {
			for (const value of [Number.NaN, Number.POSITIVE_INFINITY, '1' as unknown as number]) {
				expect(isRenderableEditing(editing({ objects: [target({ [key]: value })] }))).toBe(
					false
				)
			}
		}
	})

	it('accepts a zero size and rejects a negative one', () => {
		expect(isRenderableEditing(editing({ objects: [target({ height: 0 })] }))).toBe(true)
		expect(isRenderableEditing(editing({ objects: [target({ width: 0 })] }))).toBe(true)
		expect(isRenderableEditing(editing({ objects: [target({ height: -1 })] }))).toBe(false)
	})

	it('rejects a list that is not an array of targets', () => {
		for (const objects of ['a', undefined, ['a'], [null], [target({ id: 1 as never })]]) {
			expect(isRenderableEditing(editing({ objects: objects as never }))).toBe(false)
		}
	})

	it('accepts a list that is too long', () => {
		const objects = Array.from({ length: MAX_PRESENCE_BOXES + 1 }, (_, i) =>
			target({ id: `o${i}` })
		)
		expect(isRenderableEditing(editing({ objects }))).toBe(true)
	})

	it('rejects a missing editing state', () => {
		expect(isRenderableEditing(undefined)).toBe(false)
	})
})

// vim: ts=4
