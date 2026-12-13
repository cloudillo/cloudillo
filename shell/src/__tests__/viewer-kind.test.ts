// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Which built-in viewer a file gets, and which bundled app is framed untrusted.
 *
 * `viewerKind` decides between an inline render and a pure download from the content type,
 * falling back to the extension only for generic types. `text/html` must never render: it is
 * the one text type that would execute in the shell's origin. `appTrust` must honour a
 * manifest's `untrusted` flag over the bundled rule, or viewillo (which parses arbitrary
 * uploaded documents) would get `allow-same-origin`.
 */

import {
	appAccess,
	appProvidedToken,
	appRefId,
	appTrust,
	blobViewerAppId,
	isFlaggedUntrusted
} from '../app-trust.js'
import { viewerKind } from '../apps/viewer/MediaViewer.js'
import { appConfig } from '../manifest-registry.js'

describe('viewerKind', () => {
	it.each([
		['image/png', 'image'],
		['video/mp4', 'video'],
		['audio/mpeg', 'audio'],
		['application/pdf', 'pdf'],
		['text/csv', 'csv'],
		['text/tab-separated-values', 'csv'],
		['text/markdown', 'text'],
		['application/json', 'text'],
		['application/x-yaml', 'text']
	])('%s → %s', (mime, kind) => {
		expect(viewerKind(mime)).toBe(kind)
	})

	it('never renders text/html or unknown binaries', () => {
		expect(viewerKind('text/html', 'page.html')).toBeUndefined()
		expect(viewerKind('application/zip')).toBeUndefined()
		expect(viewerKind()).toBeUndefined()
	})

	it('falls back to the extension only for generic types', () => {
		expect(viewerKind('application/octet-stream', 'data.CSV')).toBe('csv')
		expect(viewerKind('', 'notes.md')).toBe('text')
		expect(viewerKind('text/plain', 'song.flac')).toBe('audio')
		expect(viewerKind('text/plain', 'readme')).toBe('text')
		expect(viewerKind('application/octet-stream', 'archive.zip')).toBeUndefined()
		expect(viewerKind('application/zip', 'x.txt')).toBeUndefined()
	})
})

describe('appTrust', () => {
	it('frames a bundled app flagged untrusted as untrusted', () => {
		expect(appTrust('viewillo')).toBe('untrusted')
	})

	it('keeps other bundled apps trusted', () => {
		expect(appTrust('quillo')).toBe('trusted')
		expect(appTrust('unknown-app')).toBe('untrusted')
	})
})

describe('isFlaggedUntrusted', () => {
	it('is true only for a manifest flagged untrusted', () => {
		expect(isFlaggedUntrusted('viewillo')).toBe(true)
		expect(isFlaggedUntrusted('quillo')).toBe(false)
	})
})

describe('appAccess', () => {
	it('forces read for an untrusted app, passes a trusted request through', () => {
		expect(appAccess('viewillo', 'write')).toBe('read')
		expect(appAccess('quillo', 'write')).toBe('write')
	})
})

describe('appProvidedToken', () => {
	it('gives an untrusted app only a token known to be read-scoped', () => {
		expect(appProvidedToken('viewillo', 'tok', true)).toBe('tok')
		expect(appProvidedToken('viewillo', 'tok', false)).toBeUndefined()
		expect(appProvidedToken('viewillo', 'tok', undefined)).toBeUndefined()
	})

	it('passes the token to a trusted app regardless of the flag', () => {
		expect(appProvidedToken('quillo', 'tok', false)).toBe('tok')
		expect(appProvidedToken('quillo', 'tok', undefined)).toBe('tok')
	})
})

describe('appRefId', () => {
	it("drops an untrusted app's refId unless the token is known to be read-scoped", () => {
		expect(appRefId('viewillo', 'ref', true)).toBe('ref')
		expect(appRefId('viewillo', 'ref', false)).toBeUndefined()
		expect(appRefId('viewillo', 'ref', undefined)).toBeUndefined()
	})

	it('keeps a trusted app refId', () => {
		expect(appRefId('quillo', 'ref', false)).toBe('ref')
	})
})

describe('blobViewerAppId', () => {
	it('opens only a registered, flagged-untrusted viewer', () => {
		expect(blobViewerAppId('text/markdown', appConfig)).toBe('viewillo')
		// The internal `view` app renders inline
		expect(blobViewerAppId('image/png', appConfig)).toBeUndefined()
		// A sender-chosen content type must not open a trusted app
		expect(blobViewerAppId('cloudillo/quillo', appConfig)).toBeUndefined()
		expect(blobViewerAppId('text/markdown', undefined)).toBeUndefined()
	})
})

// vim: ts=4
