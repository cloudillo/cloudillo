// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type AppManifest, type FilePlaceholderSpec, ink, type VisualShape } from '@cloudillo/core'

import pkg from '../package.json'
import { PAGILLO_MIN_SCHEMA, PAGILLO_SCHEMA } from './schema'

/** App icon glyph, on a 48 box */
const GLYPH: VisualShape[] = [
	{ el: 'rect', cls: 'gh', x: 6, y: 9, width: 17, height: 30, rx: 2 },
	{ el: 'rect', cls: 'gf', x: 25, y: 9, width: 17, height: 30, rx: 2 },
	{ el: 'rect', cls: 'go', x: 28, y: 13, width: 11, height: 8, rx: 1.5 },
	{ el: 'path', cls: 'gtl', d: 'M28 26h11M28 31h11M28 35h7' }
]

/** File placeholder sketch, on a 120×90 box */
const PLACEHOLDER: FilePlaceholderSpec = {
	base: 'portrait',
	shapes: [
		ink(43, 26, 34, 5, 2),
		ink(43, 35, 15, 12),
		ink(43, 51, 15),
		ink(43, 57, 15),
		ink(43, 63, 15),
		ink(43, 69, 10),
		ink(62, 35, 15),
		ink(62, 41, 15),
		ink(62, 47, 15),
		ink(62, 53, 15),
		ink(62, 59, 15),
		ink(62, 65, 10)
	]
}

export const manifest: AppManifest = {
	id: 'pagillo',
	name: 'Pagillo',
	version: pkg.version,
	kind: 'bundled',
	url: '/apps/pagillo/index.html',
	icon: 'file-text',
	glyph: GLYPH,
	description: 'Collaborative page layout and publishing',
	// Same-origin sandbox: the layout engine needs a module Worker and fetched WASM.
	requiresTrusted: true,
	contentTypes: [
		{
			mimeType: 'cloudillo/pagillo',
			placeholder: PLACEHOLDER,
			actions: ['view', 'edit', 'create'],
			priority: 'primary',
			importFrom: [
				{ mimeType: 'text/markdown', label: 'Markdown', extensions: ['.md', '.markdown'] }
			],
			storeTp: 'CRDT',
			formatVersion: '1.0.0',
			docSchema: PAGILLO_SCHEMA,
			minDocSchema: PAGILLO_MIN_SCHEMA
		}
	],
	capabilities: ['crdt'],
	translations: {
		hu: { description: 'Közös oldaltördelés és kiadványszerkesztés' }
	}
}

// vim: ts=4
