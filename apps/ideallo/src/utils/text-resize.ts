// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type Bounds, type ResizeHandle, refitHeight } from '@cloudillo/canvas-tools'

import type { IdealloObject, YIdealloDocument } from '../crdt/index.js'
import { measureObjectText } from '../crdt/index.js'

/** Rounding of a rotated drag, not a height the user changed */
const EPSILON = 0.01

/**
 * Fit the dragged box of a sticky or a text label to its text; null for any other type.
 *
 * `shown` is what the frame, the preview, the peers' ghost and the committed object all show.
 * `patch` is what to store: the height only if the drag changed it, as the new minimum.
 */
export function fitTextResize(
	doc: YIdealloDocument,
	obj: IdealloObject | undefined,
	handle: ResizeHandle,
	from: Bounds,
	to: Bounds
): { shown: Bounds; patch: Partial<Bounds> } | null {
	if (obj?.type !== 'sticky' && obj?.type !== 'text') return null

	const heightChanged = Math.abs(to.height - from.height) > EPSILON
	const stored = doc.o.get(obj.id)
	const minimum =
		heightChanged || (stored?.t !== 'S' && stored?.t !== 'T') ? to.height : stored.wh[1]
	const height = Math.max(minimum, measureObjectText(doc, obj, to.width))

	// The box differs from the dragged one in height only
	const { x, y } = refitHeight(to, height, handle, { x: obj.pivotX, y: obj.pivotY }, obj.rotation)

	return {
		shown: { x, y, width: to.width, height },
		patch: { x, y, width: to.width, ...(heightChanged ? { height: to.height } : {}) }
	}
}

// vim: ts=4
