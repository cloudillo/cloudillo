// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The Access keys pages: `keys/new` (template step, `?root=` validation), deleting from the
 * list (incl. this device's key), and the grant summary.
 */

import { jest } from '@jest/globals'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as React from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mockCloudilloReact, mockRealCore } from './helpers/mocks.js'

const fn = () => jest.fn<(...args: unknown[]) => Promise<unknown>>()
const api = {
	auth: {
		listApiKeys: fn(),
		listMemberApiKeys: fn(),
		deleteApiKey: fn(),
		deleteMemberApiKey: fn(),
		listAudit: fn()
	},
	files: { getMetadata: fn() }
}
const API_HOOK = { api }
let community: { idTag: string } | undefined
const swDeleteApiKey = jest.fn(async () => {})
const swGetApiKey = jest.fn(async (): Promise<string | undefined> => undefined)

await mockRealCore()
await mockCloudilloReact({
	useApi: () => API_HOOK,
	useDialog: () => ({ confirm: async () => true, tell: async () => {} })
})
// `t` with interpolation, so summary lines carry their names
jest.unstable_mockModule('react-i18next', () => ({
	useTranslation: () => ({
		t: (key: string, opts?: Record<string, unknown>) =>
			key.replace(/\{\{(\w+)\}\}/g, (_m, k: string) => String(opts?.[k] ?? '')),
		i18n: { language: 'en' }
	})
}))
jest.unstable_mockModule('../context/index.js', () => ({
	useActiveCommunity: () => community,
	useContextAwareApi: () => API_HOOK,
	useContextName: () => 'Ctx',
	useCurrentContextIdTag: () => 'ctx.test',
	useCtx: () => ({ base: '/~' })
}))
jest.unstable_mockModule('../pwa.js', () => ({
	deleteApiKey: swDeleteApiKey,
	getApiKey: swGetApiKey
}))
jest.unstable_mockModule('../apps/shared/RoomPicker.js', () => ({
	useEnterableRooms: () => []
}))
jest.unstable_mockModule('../apps/files/atoms.js', () => ({
	roomLabel: (name: string | null) => name ?? 'Root'
}))
jest.unstable_mockModule('../components/DocumentPicker/useDocumentPicker.js', () => ({
	useDocumentPicker: () => ({ pickDocument: jest.fn() })
}))
jest.unstable_mockModule('../settings/reauth.js', () => ({
	useReauth: () => [null, jest.fn()]
}))

const { AccessKeysSettings, KeyNew } = await import('../settings/access-keys/index.js')
const { GrantSummary } = await import('../settings/access-keys/GrantSummary.js')
const { draftFromTemplate } = await import('../settings/access-keys/model.js')

function renderAt(url: string, page: React.ReactNode) {
	render(
		<MemoryRouter initialEntries={[url]}>
			<Routes>
				<Route path="/~/settings/keys" element={page} />
				<Route path="/~/settings/keys/new" element={page} />
			</Routes>
		</MemoryRouter>
	)
}

beforeEach(() => {
	community = undefined
	for (const m of [...Object.values(api.auth), api.files.getMetadata]) m.mockReset()
	api.files.getMetadata.mockResolvedValue({ fileName: 'Reports' })
	api.auth.listAudit.mockResolvedValue({ data: { events: [] } })
	swDeleteApiKey.mockClear()
	swGetApiKey.mockReset()
	swGetApiKey.mockResolvedValue(undefined)
})

describe('KeyNew', () => {
	it('opens the editor at a valid root, once its name resolves', async () => {
		renderAt('/~/settings/keys/new?template=folder&root=f1abc', <KeyNew />)
		await screen.findByText('Can read and change Reports')
		expect(api.files.getMetadata).toHaveBeenCalledWith('f1abc')
	})

	it('ignores a root that would inject scopes', async () => {
		renderAt(
			`/~/settings/keys/new?template=folder&root=${encodeURIComponent('x:W,file:*')}`,
			<KeyNew />
		)
		await screen.findByText('Grants nothing yet')
		expect(api.files.getMetadata).not.toHaveBeenCalled()
	})

	it('shows the template picker without a template', () => {
		renderAt('/~/settings/keys/new', <KeyNew />)
		expect(screen.getByText('Full access')).toBeTruthy()
		expect(screen.getByText('Folder access')).toBeTruthy()
	})

	it('offers only the community templates in a community', () => {
		community = { idTag: 'comm.test' }
		renderAt('/~/settings/keys/new', <KeyNew />)
		expect(screen.getByText('Folder access')).toBeTruthy()
		expect(screen.getByText('Custom integration')).toBeTruthy()
		expect(screen.queryByText('Full access')).toBeNull()
		expect(screen.queryByText('Calendar & contacts sync')).toBeNull()
	})
})

describe('AccessKeysSettings delete', () => {
	const key = (prefix: string) => ({
		id: 'k1',
		keyPrefix: prefix,
		name: 'Laptop',
		scopes: 'notifications:read',
		createdAt: '2026-01-01T00:00:00Z',
		kind: 'user'
	})

	async function deleteKey(prefix: string) {
		api.auth.listApiKeys.mockResolvedValue([key(prefix)])
		api.auth.deleteApiKey.mockResolvedValue(undefined)
		renderAt('/~/settings/keys', <AccessKeysSettings />)
		await screen.findByText(/Laptop/)
		await waitFor(() => expect(swGetApiKey).toHaveBeenCalled())
		fireEvent.click(screen.getByRole('button', { name: 'Delete API key' }))
		await waitFor(() => expect(api.auth.deleteApiKey).toHaveBeenCalledWith('k1'))
	}

	it('revokes the key on the server', async () => {
		swGetApiKey.mockResolvedValue('cl_other_secret')
		await deleteKey('cl_abcde')
		expect(swDeleteApiKey).not.toHaveBeenCalled()
	})

	it("also forgets this device's key when it is the one deleted", async () => {
		swGetApiKey.mockResolvedValue('cl_abcde_secret')
		await deleteKey('cl_abcde')
		await waitFor(() => expect(swDeleteApiKey).toHaveBeenCalled())
	})
})

describe('GrantSummary', () => {
	it('lists a file target and a capability', () => {
		render(
			<GrantSummary
				draft={{
					...draftFromTemplate('custom', { kind: 'file', fileId: 'f1', name: 'Plans' }),
					caps: ['notifications:read']
				}}
			/>
		)
		expect(screen.getByText('Can read Plans')).toBeTruthy()
		expect(screen.getByText('Can read your notifications')).toBeTruthy()
	})
})

// vim: ts=4
