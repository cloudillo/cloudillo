// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppManifest, FilePlaceholderSpec, IndexRules, VisualShape } from '@cloudillo/core'

import pkg from '../package.json'
import { IDEALLO_MIN_SCHEMA, IDEALLO_SCHEMA } from './schema.js'

/**
 * How the server should index an ideallo document for full-text search.
 *
 * One part, keyed by the Yjs root `src/crdt/document.ts` opens —
 * `yDoc.getMap('txt')`. *All* prose on a board lives there, keyed by object id:
 * sticky notes, text labels and shape labels alike. `o` (objects) carries
 * geometry and style only, with no text field, so it stays undeclared. One index
 * row per text object; `partId` is the object id.
 *
 * The empty `field` selects the whole document, which for a `Y.Map<Y.Text>` entry
 * *is* the text: `yrs` materialises a nested `Y.Text` as a bare JSON string.
 *
 * `title` and `body` deliberately select the same text. A nested `Y.Text` gets no
 * first-line `h` derivation (only a text *root* does), so without a title every
 * hit would render as "Untitled" and without a body there would be no snippet.
 * The duplication is uniform across every row of this kind, so it does not skew
 * ranking within it.
 *
 * No `navParam`: a hit opens the document, not the matching object.
 *
 * **Editing these rules requires bumping `formatVersion` below** (the index
 * contract's version, not `pkg.version`). The server orders registrations by it
 * and reindexes only when the rules change, so an unbumped edit is invisible on
 * any device that already registered the old rules.
 */
const SEARCH_INDEX_RULES: IndexRules = {
	v: 1,
	parts: [{ kind: 'txt', title: [''], body: [''] }]
}

/** App icon glyph, on a 48 box */
const GLYPH: VisualShape[] = [
	{ el: 'rect', cls: 'gh', x: 7, y: 7, width: 20, height: 20, rx: 3 },
	{ el: 'path', cls: 'gf', d: 'M21 20a3 3 0 0 1 3-3h14a3 3 0 0 1 3 3v12l-9 9h-8a3 3 0 0 1-3-3z' },
	{ el: 'path', cls: 'gd', d: 'M32 41v-6a3 3 0 0 1 3-3h6z' },
	{ el: 'circle', cls: 'go', cx: 28, cy: 24, r: 3.5 }
]

/** File placeholder sketch, on a 120×90 box */
const PLACEHOLDER: FilePlaceholderSpec = {
	base: 'landscape',
	shapes: [
		...[30, 40, 50, 60].flatMap((cy) =>
			[30, 42, 54, 66, 78, 90].map(
				(cx): VisualShape => ({ el: 'circle', cls: 'fp-ink', cx, cy, r: 1.2 })
			)
		),
		{ el: 'circle', cls: 'fp-ink', cx: 46, cy: 44, r: 9 },
		{ el: 'path', cls: 'fp-ink', d: 'M66 56l10-18 10 18z' },
		{ el: 'path', cls: 'fp-line', d: 'M55 45l15 4' }
	]
}

export const manifest: AppManifest = {
	id: 'ideallo',
	name: 'Ideallo',
	version: pkg.version,
	kind: 'bundled',
	url: '/apps/ideallo/index.html',
	icon: 'pen-line',
	glyph: GLYPH,
	description: 'Collaborative whiteboard',
	contentTypes: [
		{
			mimeType: 'cloudillo/ideallo',
			placeholder: PLACEHOLDER,
			actions: ['view', 'edit', 'create'],
			priority: 'primary',
			storeTp: 'CRDT',
			// Major.minor is the document-format contract itself; patch counts
			// compatible tweaks to the rules above.
			formatVersion: '1.0.0',
			docSchema: IDEALLO_SCHEMA,
			minDocSchema: IDEALLO_MIN_SCHEMA,
			search: SEARCH_INDEX_RULES,
			embed: { view: 'fixed', namedViews: true, render: ['svg'] }
		}
	],
	capabilities: ['crdt'],
	translations: {
		hu: { description: 'Valós idejű rajztábla' }
	}
}

// vim: ts=4
