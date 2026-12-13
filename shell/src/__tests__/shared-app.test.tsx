// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Which app a shared file opens in. A CRDT/RTDB document must never open in a flagged-untrusted
 * app (viewillo), whatever its content type; a BLOB opens only in one.
 */

import { jest } from '@jest/globals'
import type { FileView } from '@cloudillo/core'
import type * as React from 'react'

import type { AppConfigState } from '../utils.js'

jest.unstable_mockModule('../apps/index.js', () => ({ MicrofrontendContainer: () => null }))

const { renderSharedApp } = await import('../apps/shared/shared-app.js')

const appConfig = {
	apps: [
		{ id: 'quillo', url: '/apps/quillo/index.html' },
		{ id: 'viewillo', url: '/apps/viewillo/index.html' }
	],
	mime: { 'cloudillo/quillo': '/app/quillo', 'text/markdown': '/app/viewillo' },
	menu: []
} as unknown as AppConfigState

function open(fileType: string, contentType: string, fileName = 'f') {
	const file = { fileType, contentType, fileName, contentId: 'c1' } as unknown as FileView
	const el = renderSharedApp(file, {
		token: 'tok',
		idTag: 'owner.example',
		access: 'read',
		tokenReadOnly: true,
		appConfig
	}) as React.ReactElement<{ app: string; tokenReadOnly?: boolean }> | null
	return el?.props
}

describe('renderSharedApp', () => {
	it('never opens a CRDT document in the untrusted viewer', () => {
		expect(open('CRDT', 'text/markdown')).toBeUndefined()
	})

	it('opens a CRDT document in its trusted app', () => {
		expect(open('CRDT', 'cloudillo/quillo')?.app).toBe('quillo')
	})

	it('opens a generic-typed .md BLOB in viewillo, passing tokenReadOnly through', () => {
		const props = open('BLOB', 'application/octet-stream', 'notes.md')
		expect(props?.app).toBe('viewillo')
		expect(props?.tokenReadOnly).toBe(true)
	})

	it('never opens a BLOB in a trusted app', () => {
		expect(open('BLOB', 'cloudillo/quillo')).toBeUndefined()
	})
})

// vim: ts=4
