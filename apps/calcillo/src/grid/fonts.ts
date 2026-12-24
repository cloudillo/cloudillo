// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// A canvas does not repaint when a web font arrives, so the painters load the bundled faces
// explicitly and repaint when this resolves.

import { loadFontFaces, resolveFontFamily } from '@cloudillo/fonts'

import { getWorkbook, styleOf } from '../crdt/doc'
import type { Style, StyleId } from '../model/style'
import type { SheetSession } from '../session/session'

/** Family of cells without one of their own */
export const DEFAULT_FONT = 'Lato'

export const fontFamilyOf = (style: Style): string =>
	resolveFontFamily(style.fontFamily ?? DEFAULT_FONT)

const WEIGHTS = ['normal', 'bold'] as const
const STYLES = ['normal', 'italic'] as const
/** Nothing waits for the fonts (text shows in a fallback first), so allow a slow network */
const TIMEOUT_MS = 60_000

/** Load the default family and every family of the workbook's styles, four faces each */
export async function loadSheetFonts(session: SheetSession): Promise<void> {
	const families = new Set([DEFAULT_FONT])
	const { styleReg } = getWorkbook(session.yDoc)
	for (const id of styleReg.keys()) families.add(fontFamilyOf(styleOf(styleReg, id as StyleId)))
	await loadFontFaces(
		[...families].flatMap((family) =>
			WEIGHTS.flatMap((weight) => STYLES.map((style) => ({ family, weight, style })))
		),
		TIMEOUT_MS
	)
}

// vim: ts=4
