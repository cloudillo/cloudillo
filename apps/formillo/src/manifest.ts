// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppManifest, FilePlaceholderSpec, VisualShape } from '@cloudillo/core'

import pkg from '../package.json'

/** App icon glyph, on a 48 box */
const GLYPH: VisualShape[] = [
	{ el: 'rect', cls: 'gf', x: 9, y: 9, width: 30, height: 32, rx: 4 },
	{ el: 'rect', cls: 'gf', edge: 'tile', x: 17, y: 5, width: 14, height: 8, rx: 3 },
	{ el: 'circle', cls: 'go', cx: 17, cy: 23, r: 3.5 },
	{ el: 'circle', cls: 'gtl', sw: 2.5, cx: 17, cy: 33, r: 3 },
	{ el: 'path', cls: 'gtl', d: 'M24 23h9M24 33h9' }
]

/** File placeholder sketch, on a 120×90 box */
const PLACEHOLDER: FilePlaceholderSpec = {
	base: 'portrait',
	shapes: [
		{ el: 'rect', cls: 'fp-line', x: 43, y: 30, width: 6, height: 6, rx: 1.5 },
		{ el: 'rect', cls: 'fp-ink', x: 53, y: 31.5, width: 24, height: 3, rx: 1.5 },
		{ el: 'rect', cls: 'fp-line', x: 43, y: 42, width: 6, height: 6, rx: 1.5 },
		{ el: 'rect', cls: 'fp-ink', x: 53, y: 43.5, width: 24, height: 3, rx: 1.5 },
		{ el: 'rect', cls: 'fp-line', x: 43, y: 54, width: 6, height: 6, rx: 1.5 },
		{ el: 'rect', cls: 'fp-ink', x: 53, y: 55.5, width: 24, height: 3, rx: 1.5 },
		{ el: 'rect', cls: 'fp-line', x: 43, y: 66, width: 6, height: 6, rx: 1.5 },
		{ el: 'rect', cls: 'fp-ink', x: 53, y: 67.5, width: 24, height: 3, rx: 1.5 }
	]
}

export const manifest: AppManifest = {
	id: 'formillo',
	name: 'Formillo',
	version: pkg.version,
	kind: 'bundled',
	url: '/apps/formillo/index.html',
	icon: 'clipboard-list',
	glyph: GLYPH,
	description: 'Surveys and forms',
	contentTypes: [
		{
			mimeType: 'cloudillo/formillo',
			actions: ['view', 'edit', 'create'],
			priority: 'primary',
			placeholder: PLACEHOLDER
		}
	],
	capabilities: ['crdt'],
	translations: {
		hu: { description: 'Kérdőívek és űrlapok' }
	}
}

// vim: ts=4
