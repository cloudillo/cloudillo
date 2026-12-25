// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Awareness is peer-controlled: a malformed preview must not throw, as that unmounts the board. */

import { render } from '@testing-library/react'
import * as React from 'react'

import { Cursors } from '../components/Cursors.js'
import { GhostShapes } from '../components/GhostShapes.js'
import { GhostStrokes } from '../components/GhostStrokes.js'
import type { IdealloPresence } from '../hooks/index.js'

function draw(state: Record<string, unknown>) {
	const remotePresence = new Map([[7, { user: { name: 'Peer' }, ...state } as IdealloPresence]])
	const { container } = render(
		<svg>
			<GhostStrokes remotePresence={remotePresence} />
			<GhostShapes remotePresence={remotePresence} />
			<Cursors remotePresence={remotePresence} />
		</svg>
	)
	return container.querySelectorAll('path, rect, text').length
}

const STROKE = {
	strokeId: 's',
	points: [
		[0, 0],
		[5, 5]
	],
	style: { color: 'n0', width: 2 }
}
const SHAPE = { type: 'rect', startX: 0, startY: 0, endX: 9, endY: 9 }
/** Throws when React or a template literal turns it into a string */
const HOSTILE = { toString: 1, valueOf: 1 }

it('draws a well-formed stroke and cursor', () => {
	expect(draw({ drawing: STROKE })).toBe(2)
	expect(draw({ cursor: { x: 1, y: 2 } })).toBeGreaterThan(0)
})

it.each([
	[{ drawing: {} }],
	[{ drawing: 'x' }],
	[{ drawing: { ...STROKE, points: [[0, 0]] } }],
	[{ drawing: { ...STROKE, points: [null, null] } }],
	[{ drawing: { ...STROKE, points: { length: 5 } } }],
	[{ drawing: { ...STROKE, style: undefined } }],
	[{ drawing: { ...STROKE, style: { color: HOSTILE, width: 2 } } }],
	[{ drawing: { ...STROKE, strokeId: HOSTILE } }],
	[{ shape: { ...SHAPE, style: { strokeColor: HOSTILE, fillColor: 'n0', strokeWidth: 1 } } }],
	[{ cursor: { x: HOSTILE, y: 0 } }]
])('ignores %j', (state) => {
	expect(draw(state)).toBe(0)
})

// vim: ts=4
