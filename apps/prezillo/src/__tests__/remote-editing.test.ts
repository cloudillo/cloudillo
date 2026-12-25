// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Awareness is peer-controlled and never runtime-validated: isRenderableEditing is the whole
 * defence of RemotePresenceOverlay.
 */

import { MAX_PRESENCE_BOXES, type PresenceBox } from '@cloudillo/canvas-tools'

import { isRenderableEditing, type PrezilloPresence, setEditingState } from '../awareness'

type Editing = NonNullable<PrezilloPresence['editing']>

function target(over: Partial<PresenceBox> = {}): PresenceBox {
	return { id: 'b', x: 1, y: -2, width: 30, height: 40, ...over }
}

function editing(over: Partial<Editing> = {}): Editing {
	return { objectId: 'a', action: 'drag', x: 12, y: -8, width: 100, height: 50, ...over }
}

const tooMany = Array.from({ length: MAX_PRESENCE_BOXES + 1 }, (_, i) => target({ id: `o${i}` }))
const notFinite = [Number.NaN, Number.POSITIVE_INFINITY, '1' as unknown as number]

describe('isRenderableEditing', () => {
	it('accepts what clients send, with and without the optional fields', () => {
		expect(isRenderableEditing(editing())).toBe(true)
		expect(isRenderableEditing({ objectId: 'a', action: 'drag', x: 0, y: 0 })).toBe(true)
		expect(isRenderableEditing(editing({ action: 'rotate', rotation: 45 }))).toBe(true)
		expect(isRenderableEditing(editing({ stacked: [target()] }))).toBe(true)
	})

	it('rejects a missing state or object id', () => {
		expect(isRenderableEditing(undefined)).toBe(false)
		expect(isRenderableEditing(null as never)).toBe(false)
		expect(isRenderableEditing(editing({ objectId: 1 as never }))).toBe(false)
	})

	it('rejects a non-finite number', () => {
		for (const value of notFinite) {
			for (const key of ['x', 'y', 'width', 'height', 'rotation'] as const) {
				expect(isRenderableEditing(editing({ [key]: value }))).toBe(false)
			}
			for (const key of ['x', 'y', 'width', 'height'] as const) {
				expect(isRenderableEditing(editing({ stacked: [target({ [key]: value })] }))).toBe(
					false
				)
			}
		}
	})

	it('accepts a zero size and rejects a negative one', () => {
		for (const key of ['width', 'height'] as const) {
			expect(isRenderableEditing(editing({ [key]: 0 }))).toBe(true)
			expect(isRenderableEditing(editing({ [key]: -1 }))).toBe(false)
			expect(isRenderableEditing(editing({ stacked: [target({ [key]: 0 })] }))).toBe(true)
			expect(isRenderableEditing(editing({ stacked: [target({ [key]: -1 })] }))).toBe(false)
		}
	})

	it('rejects a stacked list that is not an array of targets', () => {
		for (const stacked of ['b', null, {}, ['b'], [null], [target({ id: 1 as never })]]) {
			expect(isRenderableEditing(editing({ stacked: stacked as never }))).toBe(false)
		}
	})

	it('accepts a stacked list that is too long', () => {
		expect(isRenderableEditing(editing({ stacked: tooMany }))).toBe(true)
	})
})

describe('setEditingState', () => {
	it('cuts the stacked list', () => {
		const sent: Record<string, unknown>[] = []
		const live = {
			publish: (patch: Record<string, unknown>) => {
				sent.push(patch)
			},
			clear: () => {},
			dispose: () => {}
		}
		setEditingState(live, 'a', 'drag', 0, 0, 10, 10, undefined, tooMany)
		expect((sent[0].editing as Editing).stacked).toHaveLength(MAX_PRESENCE_BOXES)
	})
})

// vim: ts=4
