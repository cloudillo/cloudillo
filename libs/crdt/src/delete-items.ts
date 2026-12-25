// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type * as Y from 'yjs'

/** Delete the items matching `dead` (asked in index order). Call it in a transaction. */
export function deleteItems<T>(array: Y.Array<T>, dead: (item: T, index: number) => boolean): void {
	const flags = array.toArray().map(dead)
	for (let i = flags.length - 1; i >= 0; i--) {
		if (flags[i]) array.delete(i, 1)
	}
}

// vim: ts=4
