// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { useTextMeasureRev } from '@cloudillo/canvas-text'
import * as React from 'react'

import type { YPrezilloDocument } from '../crdt'

/**
 * Changes when a text box may have grown or shrunk without a change in `doc.o`: its text or a named
 * style changed, or a font arrived. A dependency for memos that read an effective height.
 *
 * Stays still while no box grows, so typing on such slides does not recompute every thumbnail.
 */
export function useTextFitRev(doc: YPrezilloDocument): number {
	const [rev, setRev] = React.useState(0)
	React.useEffect(() => {
		const bump = () => {
			for (const stored of doc.o.values()) {
				if (stored.t === 'T' && stored.tf === 'G') {
					setRev((r) => r + 1)
					return
				}
			}
		}
		doc.rt.observeDeep(bump)
		doc.st.observeDeep(bump)
		return () => {
			doc.rt.unobserveDeep(bump)
			doc.st.unobserveDeep(bump)
		}
	}, [doc])
	return rev + useTextMeasureRev()
}

// vim: ts=4
