// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppManifest, FilePlaceholderSpec, IndexRules, VisualShape } from '@cloudillo/core'

import pkg from '../package.json'
import { PREZILLO_MIN_SCHEMA, PREZILLO_SCHEMA } from './schema'

/**
 * How the server should index a prezillo document for full-text search.
 *
 * Three emitting parts, all keyed by Yjs roots `src/crdt/document.ts` opens. The
 * backend namespaces `partId` by kind, so `rt/<objectId>`, `v/<viewId>` and
 * `vn/<viewId>` cannot collide.
 *
 * `rt` (`yDoc.getMap('rt')`) is rich text box content, keyed by object id — one
 * index row per text object. The empty `field` selects the whole document, which
 * for a `Y.Map<Y.Text>` entry *is* the text: `yrs` materialises a nested `Y.Text`
 * as a bare JSON string. `title` and `body` deliberately select the same text,
 * because a nested `Y.Text` gets no first-line `h` derivation (only a text *root*
 * does), so without a title every hit would render as "Untitled" and without a
 * body there would be no snippet.
 *
 * `v` (`yDoc.getMap('v')`) is the slides; `StoredView` carries `name`, making
 * named slides findable. Default slide names ("Page 1", …) produce low-value
 * rows — accepted, in exchange for real slide titles being searchable.
 *
 * `vn` (`yDoc.getMap('vn')`) is the speaker notes, a `Y.Map<Y.Text>` keyed by
 * view id, indexed the same way as `rt` (whole text as title and body).
 *
 * Text objects cannot be folded into their slide with `attachTo`: that needs a
 * field on the *attached* document naming its owner, and an `rt` entry is a bare
 * string. (`StoredObjectBase.vi` records an object's view, but `o` holds no text.)
 *
 * No `navParam`: a hit opens the document, not the matching slide.
 *
 * **Editing these rules requires bumping `formatVersion` below** (the index
 * contract's version, not `pkg.version`). The server orders registrations by it
 * and reindexes only when the rules change, so an unbumped edit is invisible on
 * any device that already registered the old rules.
 */
const SEARCH_INDEX_RULES: IndexRules = {
	v: 1,
	parts: [
		{ kind: 'rt', title: [''], body: [''] },
		{ kind: 'v', title: ['name'] },
		{ kind: 'vn', title: [''], body: [''] }
	]
}

/** App icon glyph, on a 48 box */
const GLYPH: VisualShape[] = [
	{ el: 'rect', cls: 'gf', x: 7, y: 8, width: 34, height: 25, rx: 3 },
	{ el: 'path', cls: 'gs', d: 'M24 33v4M17 42l7-5 7 5' },
	{ el: 'rect', cls: 'gt', x: 14, y: 22, width: 5, height: 6, rx: 1 },
	{ el: 'rect', cls: 'gt', x: 21.5, y: 17, width: 5, height: 11, rx: 1 },
	{ el: 'rect', cls: 'go', x: 29, y: 13, width: 5, height: 15, rx: 1 }
]

/** File placeholder sketch, on a 120×90 box */
const PLACEHOLDER: FilePlaceholderSpec = {
	shapes: [
		{ el: 'rect', cls: 'fp-paper', x: 18, y: 21, width: 84, height: 48, rx: 3 },
		{ el: 'rect', cls: 'fp-ink', x: 26, y: 28, width: 36, height: 4, rx: 2 },
		{ el: 'rect', cls: 'fp-ink', x: 34, y: 52, width: 9, height: 10, rx: 1 },
		{ el: 'rect', cls: 'fp-ink', x: 48, y: 47, width: 9, height: 15, rx: 1 },
		{ el: 'rect', cls: 'fp-ink', x: 62, y: 42, width: 9, height: 20, rx: 1 },
		{ el: 'rect', cls: 'fp-ink', x: 76, y: 36, width: 9, height: 26, rx: 1 },
		{ el: 'path', cls: 'fp-line', d: 'M28 62h64' }
	]
}

export const manifest: AppManifest = {
	id: 'prezillo',
	name: 'Prezillo',
	version: pkg.version,
	kind: 'bundled',
	url: '/apps/prezillo/index.html',
	icon: 'presentation',
	glyph: GLYPH,
	description: 'Collaborative presentations',
	// "Present on…" starts a Presentation API session
	presentation: true,
	contentTypes: [
		{
			mimeType: 'cloudillo/prezillo',
			placeholder: PLACEHOLDER,
			actions: ['view', 'edit', 'create'],
			priority: 'primary',
			importFrom: [
				{
					mimeType:
						'application/vnd.openxmlformats-officedocument.presentationml.presentation',
					label: 'PowerPoint Presentation',
					extensions: ['.pptx']
				}
			],
			storeTp: 'CRDT',
			embed: { view: 'fixed', namedViews: true, render: ['svg'] },
			// Major.minor is the document-format contract itself; patch counts
			// compatible tweaks to the rules above.
			formatVersion: '1.1.0',
			docSchema: PREZILLO_SCHEMA,
			minDocSchema: PREZILLO_MIN_SCHEMA,
			search: SEARCH_INDEX_RULES
		}
	],
	launchModes: [
		{
			id: 'present',
			label: 'Present',
			description: 'Full-screen presentation mode',
			translations: {
				hu: { label: 'Vetítés', description: 'Teljes képernyős előadás mód' }
			}
		}
	],
	capabilities: ['crdt'],
	translations: {
		hu: { description: 'Valós idejű prezentáció' }
	}
}

// vim: ts=4
