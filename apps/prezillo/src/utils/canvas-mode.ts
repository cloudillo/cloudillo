// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** What Cancel of a canvas mode restores */

import type { CanvasMode } from '../components/PropertiesPanel/PrezilloPropertiesPanel'
import type { BarMode } from '../components/PropertyBar/bar-slots'
import type { StoredObject } from '../crdt'

/** The stored keys (`doc.o`) each mode writes. A crop is only right for its own file. */
export const MODE_KEYS: Record<BarMode, readonly string[]> = {
	pivot: ['pv', 'xy'],
	crop: ['cp', 'fid', 'xy', 'wh'],
	gradient: ['s', 'si']
}

export function captureMode(kind: BarMode, stored: StoredObject): CanvasMode['captured'] {
	const values = stored as unknown as Record<string, unknown>
	return MODE_KEYS[kind].map((key) => [key, values[key]])
}

/** The object with the captured keys as they were; `undefined` if none of them changed */
export function restoreCaptured(
	stored: StoredObject,
	captured: CanvasMode['captured']
): StoredObject | undefined {
	const restored = { ...stored } as unknown as Record<string, unknown>
	let changed = false
	for (const [key, value] of captured) {
		if (JSON.stringify(restored[key]) === JSON.stringify(value)) continue
		changed = true
		if (value === undefined) delete restored[key]
		else restored[key] = value
	}
	return changed ? (restored as unknown as StoredObject) : undefined
}

// vim: ts=4
