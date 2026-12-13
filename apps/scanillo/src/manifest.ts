// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppManifest, FilePlaceholderSpec, VisualShape } from '@cloudillo/core'

import pkg from '../package.json'

/** App icon glyph, on a 48 box */
const GLYPH: VisualShape[] = [
	{
		el: 'path',
		cls: 'gs',
		d: 'M8 16v-4a4 4 0 0 1 4-4h4M32 8h4a4 4 0 0 1 4 4v4M40 32v4a4 4 0 0 1-4 4h-4M16 40h-4a4 4 0 0 1-4-4v-4'
	},
	{ el: 'rect', cls: 'gf', x: 16, y: 13, width: 16, height: 22, rx: 2 },
	{ el: 'rect', cls: 'go', x: 11, y: 22, width: 26, height: 4, rx: 2 }
]

/** File placeholder sketch, on a 120×90 box */
const PLACEHOLDER: FilePlaceholderSpec = {
	shapes: [
		{ el: 'rect', cls: 'fp-paper', rot: -6, x: 42, y: 20, width: 36, height: 52, rx: 2 },
		{ el: 'rect', cls: 'fp-ink', x: 48, y: 30, width: 24, height: 3, rx: 1.5, rot: -6 },
		{ el: 'rect', cls: 'fp-ink', x: 48, y: 37, width: 24, height: 3, rx: 1.5, rot: -6 },
		{ el: 'rect', cls: 'fp-ink', x: 48, y: 44, width: 16, height: 3, rx: 1.5, rot: -6 },
		{ el: 'path', cls: 'fp-line', d: 'M26 20v-8h8M86 12h8v8M94 72v8h-8M34 80h-8v-8' }
	]
}

export const manifest: AppManifest = {
	id: 'scanillo',
	name: 'Scanillo',
	version: pkg.version,
	kind: 'bundled',
	url: '/apps/scanillo/index.html',
	icon: 'scan',
	glyph: GLYPH,
	description: 'Document scanner',
	contentTypes: [
		{
			mimeType: 'cloudillo/scanillo',
			actions: ['view', 'edit', 'create'],
			priority: 'primary',
			placeholder: PLACEHOLDER
		}
	],
	launchModes: [
		{
			id: 'scan',
			label: 'Scan',
			description: 'Capture document with camera',
			translations: {
				hu: { label: 'Szkennelés', description: 'Dokumentum rögzítés kamerával' }
			}
		}
	],
	capabilities: ['camera', 'media'],
	translations: {
		hu: { description: 'Dokumentum szkenner' }
	}
}

// vim: ts=4
