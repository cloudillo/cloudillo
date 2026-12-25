// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The text an object shows (`resolveRichText`), kept current: re-renders when the result switches
 * between the object's own text and its prototype's. Typing in the shown text is followed by
 * RichTextDisplay itself and does not re-render here.
 */

import * as React from 'react'
import type * as Y from 'yjs'

import type { ObjectId, YPrezilloDocument } from '../crdt'
import { resolveRichText } from '../crdt'

export function useResolvedRichText(
	doc: YPrezilloDocument,
	objectId: ObjectId | null
): Y.Text | undefined {
	// Deep and for every key: the first letter, the last one and the blank mark switch the result too
	const subscribe = React.useCallback(
		(onChange: () => void) => {
			doc.rt.observeDeep(onChange)
			return () => doc.rt.unobserveDeep(onChange)
		},
		[doc]
	)

	return React.useSyncExternalStore(subscribe, () =>
		objectId ? resolveRichText(doc, objectId) : undefined
	)
}

// vim: ts=4
