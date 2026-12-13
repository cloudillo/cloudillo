// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppManifest, FilePlaceholderSpec, VisualShape } from '@cloudillo/core'

import pkg from '../package.json'

/** App icon glyph, on a 48 box */
const GLYPH: VisualShape[] = [
	{ el: 'path', cls: 'gf', d: 'M7 13l11-4v26l-11 4z' },
	{ el: 'path', cls: 'gh', d: 'M18 9l12 4v26l-12-4z' },
	{ el: 'path', cls: 'gf', d: 'M30 13l11-4v26l-11 4z' },
	{
		el: 'path',
		cls: 'go',
		edge: 'tile',
		d: 'M24 9a7 7 0 0 1 7 7c0 5-7 12-7 12s-7-7-7-12a7 7 0 0 1 7-7z'
	},
	{ el: 'circle', cls: 'gf', cx: 24, cy: 16, r: 2.5 }
]

/** File placeholder sketch, on a 120×90 box */
const PLACEHOLDER: FilePlaceholderSpec = {
	base: 'landscape',
	shapes: [
		{ el: 'path', cls: 'fp-line', d: 'M22 54c20-10 40 8 76-6M48 18l10 54M22 34h76' },
		{
			el: 'path',
			cls: 'fp-ink',
			d: 'M72 26a6 6 0 0 1 6 6c0 5-6 11-6 11s-6-6-6-11a6 6 0 0 1 6-6z'
		}
	]
}

export const manifest: AppManifest = {
	id: 'mapillo',
	name: 'Mapillo',
	version: pkg.version,
	kind: 'bundled',
	url: '/apps/mapillo/index.html',
	icon: 'map',
	glyph: GLYPH,
	description: 'Map application',
	contentTypes: [
		{
			mimeType: 'cloudillo/mapillo',
			actions: ['view'],
			priority: 'primary',
			placeholder: PLACEHOLDER
		}
	],
	defaultOrder: 60,
	capabilities: ['sensor'],
	readSettings: ['map.tile_sources'],
	translations: {
		hu: { name: 'Térkép', description: 'Térkép alkalmazás' }
	}
}

// vim: ts=4
