// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** With what access a shared folder opens its documents: a kept original only for reading. */

import type { FileView } from '@cloudillo/core'
import { jest } from '@jest/globals'
import { act, cleanup, render } from '@testing-library/react'
import * as React from 'react'
import { MemoryRouter } from 'react-router-dom'

import type { AppConfigState } from '../utils.js'
import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

const doc = { id: 'e1', contentId: 'c1', fileName: 'd', fileType: 'CRDT' }
let children: Record<string, unknown>[]

const core = await mockRealCore()
jest.unstable_mockModule('@cloudillo/core', () => ({
	...core,
	createApiClient: () => ({ files: { list: async () => children } })
}))
await mockCloudilloReact({ useAuth: () => [null, () => {}] })
mockI18n()
jest.unstable_mockModule('../apps/shared/useInstalledToken.js', () => ({
	useInstalledToken: () => ({ ready: true, useUrlToken: false })
}))
let access: string | undefined
jest.unstable_mockModule('../apps/index.js', () => ({
	MicrofrontendContainer: (props: { access: string }) => {
		access = props.access
		return null
	}
}))

const { SharedFolderView } = await import('../apps/shared/SharedFolderView.js')

const appConfig = {
	apps: [{ id: 'quillo', url: '/apps/quillo/index.html' }],
	mime: { 'cloudillo/quillo': '/app/quillo' },
	menu: []
} as unknown as AppConfigState

async function open(file: Record<string, unknown>) {
	children = [{ ...doc, contentType: 'cloudillo/quillo', ...file }]
	access = undefined
	render(
		<MemoryRouter initialEntries={['/s/ref?file=e1']}>
			<SharedFolderView
				rootFile={{ id: 'root', fileName: 'Folder' } as unknown as FileView}
				token="tok"
				idTag="owner.example"
				accessLevel="write"
				appConfig={appConfig}
				guestName="Guest"
			/>
		</MemoryRouter>
	)
	await act(async () => {})
	return access
}

afterEach(cleanup)

it("opens a document with the share's access", async () => {
	expect(await open({})).toBe('write')
})

it('opens a kept original and a discarded copy read-only', async () => {
	expect(await open({ keptFor: 'c2', tags: ['pre-upgrade'] })).toBe('read')
	cleanup()
	expect(await open({ keptFor: 'c2' })).toBe('read')
})

// vim: ts=4
