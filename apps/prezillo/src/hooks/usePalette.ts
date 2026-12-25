// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Hook for accessing the document's palette
 */

import * as React from 'react'
import { useY } from 'react-yjs'

import type { Palette, YPrezilloDocument } from '../crdt'
import { getPalette } from '../crdt'

/** The document's palette, with reactive updates */
export function usePaletteValue(doc: YPrezilloDocument): Palette {
	const paletteMap = useY(doc.pl)

	return React.useMemo(() => {
		if (!paletteMap) return getPalette(doc)
		return getPalette(doc)
	}, [doc, paletteMap])
}

// vim: ts=4
