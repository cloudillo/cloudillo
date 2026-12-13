// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppManifest, VisualShape } from '@cloudillo/types'

import pkg from '../../../package.json'

/** App icon glyph, on a 48 box */
const GLYPH: VisualShape[] = [
	{ el: 'rect', cls: 'gf', x: 8, y: 6, width: 32, height: 15, rx: 4 },
	{ el: 'circle', cls: 'go', cx: 15.5, cy: 13.5, r: 3.5 },
	{ el: 'rect', cls: 'gt', x: 22, y: 11.5, width: 12, height: 4, rx: 2 },
	{ el: 'rect', cls: 'gh', x: 8, y: 25, width: 32, height: 12, rx: 4 },
	{ el: 'rect', cls: 'gh', x: 12, y: 40, width: 24, height: 3, rx: 1.5 }
]

export const manifest: AppManifest = {
	id: 'feed',
	name: 'Feed',
	version: pkg.version,
	kind: 'internal',
	crossContext: true,
	icon: 'list',
	glyph: GLYPH,
	defaultOrder: 20,
	translations: {
		hu: { name: 'Hírfolyam' }
	}
}

// vim: ts=4
