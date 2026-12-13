// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type AppManifest, MIME_DOCX, MIME_XLSX } from '@cloudillo/core'

import pkg from '../package.json'

/**
 * Read-only previewer for uploaded files. It renders untrusted file content into DOM, so it is
 * `untrusted` (always the opaque APP_SANDBOX) although bundled, and it declares no `create`,
 * `defaultOrder`, `launchModes` or `placeholder`: it never shows in the launcher or "New" menu.
 * Needs the cloudillo-rs build that serves flagged-untrusted bundles with `CSP: sandbox`; the app
 * itself refuses to run on a non-opaque origin.
 */
export const manifest: AppManifest = {
	id: 'viewillo',
	name: 'Viewillo',
	version: pkg.version,
	kind: 'bundled',
	url: '/apps/viewillo/index.html',
	icon: 'eye',
	description: 'File viewer',
	untrusted: true,
	contentTypes: [
		{ mimeType: 'text/markdown', actions: ['view'], priority: 'primary' },
		{ mimeType: MIME_DOCX, actions: ['view'], priority: 'primary' },
		{ mimeType: MIME_XLSX, actions: ['view'], priority: 'primary' }
	],
	capabilities: [],
	translations: {
		hu: { description: 'Fájlnézegető' }
	}
}

// vim: ts=4
