// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppManifest, VisualShape } from '@cloudillo/types'

import pkg from '../../../package.json'

/** App icon glyph, on a 48 box */
const GLYPH: VisualShape[] = [
	{ el: 'rect', cls: 'gf', x: 7, y: 9, width: 34, height: 30, rx: 4 },
	{ el: 'path', cls: 'gt', d: 'M7 33l10-10 8 8 5-5 11 11v2a4 4 0 0 1-4 4H11a4 4 0 0 1-4-4z' },
	{ el: 'circle', cls: 'go', cx: 31, cy: 18, r: 4 }
]

export const manifest: AppManifest = {
	id: 'gallery',
	name: 'Gallery',
	version: pkg.version,
	kind: 'internal',
	crossContext: true,
	icon: 'image',
	glyph: GLYPH,
	defaultOrder: 50,
	translations: {
		hu: { name: 'Galéria' }
	}
}

// vim: ts=4
