// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppManifest, FilePlaceholderSpec, IndexRules, VisualShape } from '@cloudillo/core'

import pkg from '../package.json'

/**
 * How the server should index a taskillo document for full-text search.
 *
 * One part, keyed by the RTDB collection `src/app.tsx` opens —
 * `client.collection('tasks')`. One index row per task.
 *
 * `text` is the whole of a task's content and fits a title, so there is no
 * separate `body`: a snippet would only repeat the title. The remaining fields
 * are not prose (`completed` a bool, `createdAt` a timestamp).
 *
 * No `navParam`: a hit opens the document, not the matching task.
 *
 * **Editing these rules requires bumping `formatVersion` below** (the index
 * contract's version, not `pkg.version`). The server orders registrations by it
 * and reindexes only when the rules change, so an unbumped edit is invisible on
 * any device that already registered the old rules.
 */
const SEARCH_INDEX_RULES: IndexRules = {
	v: 1,
	parts: [{ kind: 'tasks', title: ['text'] }]
}

/** App icon glyph, on a 48 box */
const GLYPH: VisualShape[] = [
	{ el: 'rect', cls: 'gf', x: 8, y: 7, width: 10, height: 10, rx: 3 },
	{ el: 'rect', cls: 'gf', x: 8, y: 19, width: 10, height: 10, rx: 3 },
	{ el: 'path', cls: 'gtl', sw: 2.5, d: 'M10.5 12l2 2 3.5-3.5M10.5 24l2 2 3.5-3.5' },
	{ el: 'circle', cls: 'go', cx: 13, cy: 36, r: 5 },
	{ el: 'rect', cls: 'gf', x: 23, y: 10, width: 17, height: 4, rx: 2 },
	{ el: 'rect', cls: 'gf', x: 23, y: 22, width: 17, height: 4, rx: 2 },
	{ el: 'rect', cls: 'gh', x: 23, y: 34, width: 17, height: 4, rx: 2 }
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
	id: 'taskillo',
	name: 'Taskillo',
	version: pkg.version,
	kind: 'bundled',
	url: '/apps/taskillo/index.html',
	icon: 'list-checks',
	glyph: GLYPH,
	description: 'Collaborative task list',
	contentTypes: [
		{
			mimeType: 'cloudillo/taskillo',
			placeholder: PLACEHOLDER,
			actions: ['view', 'edit', 'create'],
			priority: 'primary',
			storeTp: 'RTDB',
			// Major.minor is the document-format contract itself; patch counts
			// compatible tweaks to the rules above.
			formatVersion: '1.0.0',
			search: SEARCH_INDEX_RULES
		}
	],
	capabilities: ['rtdb'],
	translations: {
		hu: { description: 'Valós idejű feladatlista' }
	}
}

// vim: ts=4
