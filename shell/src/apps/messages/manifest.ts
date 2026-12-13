// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppManifest, VisualShape } from '@cloudillo/types'

import pkg from '../../../package.json'

/** App icon glyph, on a 48 box */
const GLYPH: VisualShape[] = [
	{
		el: 'path',
		cls: 'gh',
		d: 'M40 18v14a3 3 0 0 1-3 3v5l-6-5h-8a3 3 0 0 1-3-3V18a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3z'
	},
	{
		el: 'path',
		cls: 'gf',
		d: 'M8 11a3 3 0 0 1 3-3h18a3 3 0 0 1 3 3v10a3 3 0 0 1-3 3H17l-6 5v-5a3 3 0 0 1-3-3z'
	},
	{ el: 'circle', cls: 'gt', cx: 14, cy: 16, r: 2 },
	{ el: 'circle', cls: 'gt', cx: 20, cy: 16, r: 2 },
	{ el: 'circle', cls: 'go', cx: 26, cy: 16, r: 2.4 }
]

export const manifest: AppManifest = {
	id: 'messages',
	name: 'Messages',
	version: pkg.version,
	kind: 'internal',
	crossContext: true,
	// No `defaultOrder`: messages is fixed chrome (the header's 💬 icon at every
	// breakpoint), not a pinnable app-menu slot.
	icon: 'messages-square',
	glyph: GLYPH,
	translations: {
		hu: { name: 'Üzenetek' }
	}
}

// vim: ts=4
