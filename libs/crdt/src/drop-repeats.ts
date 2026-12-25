// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type * as Y from 'yjs'

import { deleteItems } from './delete-items.js'

/**
 * Keep only the first copy of each item: concurrent moves of one item can store it twice. Call it in
 * a transaction.
 */
export function dropRepeats<T>(
	array: Y.Array<T>,
	keyOf: (item: T) => unknown = (item) => item
): void {
	const seen = new Set<unknown>()
	deleteItems(array, (item) => {
		const key = keyOf(item)
		if (seen.has(key)) return true
		seen.add(key)
		return false
	})
}

// vim: ts=4
