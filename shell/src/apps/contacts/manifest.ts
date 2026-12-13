// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppManifest, VisualShape } from '@cloudillo/types'

import pkg from '../../../package.json'

/** App icon glyph, on a 48 box */
const GLYPH: VisualShape[] = [
	{ el: 'rect', cls: 'gf', x: 6, y: 10, width: 36, height: 28, rx: 4 },
	{ el: 'circle', cls: 'go', cx: 17, cy: 20, r: 4.5 },
	{ el: 'path', cls: 'gt', d: 'M10 33c1-4 4-6 7-6s6 2 7 6z' },
	{ el: 'rect', cls: 'gt', x: 27, y: 18, width: 10, height: 3.5, rx: 1.75 },
	{ el: 'rect', cls: 'gd', x: 27, y: 25, width: 10, height: 3.5, rx: 1.75 }
]

export const manifest: AppManifest = {
	id: 'contacts',
	name: 'Contacts',
	version: pkg.version,
	kind: 'internal',
	crossContext: true,
	icon: 'contact',
	glyph: GLYPH,
	defaultOrder: 65,
	translations: {
		hu: { name: 'Névjegyek' }
	}
}

// vim: ts=4
