// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppManifest, FilePlaceholderSpec, IndexRules, VisualShape } from '@cloudillo/core'

import pkg from '../package.json'
import { CALCILLO_MIN_SCHEMA, CALCILLO_SCHEMA, CALCILLO_SWAP_BELOW } from './schema'

/**
 * How the server indexes a document: one part per key of the sheets' root map
 * (one row per sheet). `title` is the sheet's name. Schema 2 stores the
 * sheets in `sheetData`; `body` walks `cells` (`cells.<rowId>.<colId>` holds a
 * `CellInput`) and keeps only `v` leaves and the `insert` text of rich-text ops,
 * so formula sources (`f`) and text attributes are not indexed. The `sheets` part
 * covers schema 0/1 documents: those not upgraded yet, and the originals an upgrade keeps
 * (the upgraded document is a new one without that root).
 *
 * **Editing these rules requires bumping `formatVersion` below.**
 */
const SEARCH_INDEX_RULES: IndexRules = {
	v: 1,
	parts: [
		{
			kind: 'sheets',
			title: ['name'],
			body: [{ path: 'rows', extract: 'text', keys: ['v'] }]
		},
		{
			kind: 'sheetData',
			title: ['name'],
			body: [{ path: 'cells', extract: 'text', keys: ['v', 'insert'] }]
		}
	]
}

/** App icon glyph, on a 48 box */
const GLYPH: VisualShape[] = [
	{ el: 'rect', cls: 'gf', x: 8, y: 8, width: 32, height: 32, rx: 5 },
	{ el: 'path', cls: 'gtl', sw: 2.5, d: 'M8 19h32M8 29h32M19 8v32M29 8v32' },
	{ el: 'rect', cls: 'go', x: 31, y: 31, width: 7, height: 7, rx: 1.5 }
]

/** File placeholder sketch, on a 120×90 box */
const PLACEHOLDER: FilePlaceholderSpec = {
	base: 'portrait',
	shapes: [
		{
			el: 'path',
			cls: 'fp-line',
			d: 'M42 30h36M42 40h36M42 50h36M42 60h36M42 70h36M54 30v40M66 30v40'
		}
	]
}

export const manifest: AppManifest = {
	id: 'calcillo',
	name: 'Calcillo',
	version: pkg.version,
	kind: 'bundled',
	url: '/apps/calcillo/index.html',
	icon: 'table',
	glyph: GLYPH,
	description: 'Collaborative spreadsheet',
	contentTypes: [
		{
			mimeType: 'cloudillo/calcillo',
			placeholder: PLACEHOLDER,
			actions: ['view', 'edit', 'create'],
			priority: 'primary',
			importFrom: [
				{
					mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
					label: 'Excel Spreadsheet',
					extensions: ['.xlsx']
				}
			],
			storeTp: 'CRDT',
			formatVersion: '1.1.0',
			docSchema: CALCILLO_SCHEMA,
			minDocSchema: CALCILLO_MIN_SCHEMA,
			swapBelow: CALCILLO_SWAP_BELOW,
			search: SEARCH_INDEX_RULES,
			embed: { view: 'fixed', namedViews: true, render: ['svg'] }
		}
	],
	capabilities: ['crdt'],
	translations: {
		hu: { description: 'Valós idejű táblázatkezelő' }
	}
}

// vim: ts=4
