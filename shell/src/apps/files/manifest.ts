// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppManifest, VisualShape } from '@cloudillo/types'

import pkg from '../../../package.json'

/** App icon glyph, on a 48 box */
const GLYPH: VisualShape[] = [
	{ el: 'path', cls: 'gh', d: 'M7 13a3 3 0 0 1 3-3h9l4 4h15a3 3 0 0 1 3 3v5H7z' },
	{ el: 'path', cls: 'gf', d: 'M7 20h34v17a3 3 0 0 1-3 3H10a3 3 0 0 1-3-3z' },
	{ el: 'rect', cls: 'go', x: 28, y: 25, width: 8, height: 4, rx: 2 }
]

export const manifest: AppManifest = {
	id: 'files',
	name: 'Files',
	version: pkg.version,
	kind: 'internal',
	crossContext: true,
	icon: 'file',
	glyph: GLYPH,
	defaultOrder: 10,
	capabilities: ['storage'],
	translations: {
		hu: { name: 'Fájlok' }
	}
}

// vim: ts=4
