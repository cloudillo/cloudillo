// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppManifest, VisualShape } from '@cloudillo/types'

import pkg from '../../../package.json'

/** App icon glyph, on a 48 box */
const GLYPH: VisualShape[] = [
	{ el: 'rect', cls: 'gf', x: 8, y: 11, width: 32, height: 29, rx: 4 },
	{ el: 'path', cls: 'gd', d: 'M8 15a4 4 0 0 1 4-4h24a4 4 0 0 1 4 4v5H8z' },
	{ el: 'path', cls: 'gs', d: 'M16 6v7M32 6v7' },
	{ el: 'rect', cls: 'gd', x: 13, y: 26, width: 8, height: 8, rx: 2 },
	{ el: 'rect', cls: 'go', x: 27, y: 26, width: 8, height: 8, rx: 2 }
]

export const manifest: AppManifest = {
	id: 'calendar',
	name: 'Calendar',
	version: pkg.version,
	kind: 'internal',
	crossContext: true,
	icon: 'calendar',
	glyph: GLYPH,
	defaultOrder: 60,
	translations: {
		hu: { name: 'Naptár' }
	}
}

// vim: ts=4
