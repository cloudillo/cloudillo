// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The re-auth step of a full-access API key, through the real KeyEditor and `useReauth`:
 * password when allowed, refused outright while TOTP is enrolled or MFA is required (the
 * backend rejects unscoped keys then).
 */

import { jest } from '@jest/globals'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as React from 'react'

import type { TotpStatus } from '../../../libs/core/src/index.js'
import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

const REFUSAL =
	'Full-access API keys are unavailable while two-factor authentication is enabled or required. Choose at least one scope instead.'
const REAUTH_FAILED = 'Re-authentication failed. Check your password and try again.'

const api = {
	auth: {
		getTotp: jest.fn<() => Promise<TotpStatus>>(),
		createApiKey: jest.fn<(data: unknown) => Promise<unknown>>()
	}
}
const API_HOOK = { api }

const core = await mockRealCore()
await mockCloudilloReact({ useApi: () => API_HOOK })
mockI18n()

jest.unstable_mockModule('@simplewebauthn/browser', () => ({
	browserSupportsWebAuthn: () => true,
	startAuthentication: async () => ({}),
	startRegistration: async () => ({})
}))
jest.unstable_mockModule('../auth/auth.js', () => ({
	webAuthnErrorMessage: () => undefined
}))
jest.unstable_mockModule('../context/index.js', () => ({
	useActiveCommunity: () => undefined,
	useContextAwareApi: () => API_HOOK,
	useContextName: () => 'Ctx',
	useCurrentContextIdTag: () => 'ctx.test'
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

const { KeyEditor } = await import('../settings/access-keys/KeyEditor.js')
const { draftFromTemplate } = await import('../settings/access-keys/model.js')

async function openReauth() {
	render(
		<KeyEditor
			initial={{ ...draftFromTemplate('full'), name: 'k' }}
			onCreated={jest.fn()}
			onDone={jest.fn()}
		/>
	)
	fireEvent.click(screen.getByRole('button', { name: 'Create access key' }))
	await screen.findByText('Confirm your identity')
}

async function confirmPassword(value: string) {
	const confirm = await screen.findByRole<HTMLButtonElement>('button', { name: 'Confirm' })
	const password = document.querySelector('input[type="password"]') as HTMLInputElement
	fireEvent.change(password, { target: { value } })
	await waitFor(() => expect(confirm.disabled).toBe(false))
	fireEvent.click(confirm)
}

describe('full-access key re-auth', () => {
	beforeEach(() => {
		api.auth.getTotp.mockReset()
		api.auth.createApiKey.mockReset()
		api.auth.createApiKey.mockResolvedValue({ id: '1', plaintextKey: 'k' })
	})

	it('sends the password when TOTP is off', async () => {
		api.auth.getTotp.mockResolvedValue({ mode: 'optional', enrolled: false })
		await openReauth()
		await confirmPassword('hunter2')
		await waitFor(() =>
			expect(api.auth.createApiKey).toHaveBeenCalledWith(
				expect.objectContaining({ reauth: { password: 'hunter2' } })
			)
		)
	})

	it('words a 403 as a failed re-authentication', async () => {
		api.auth.getTotp.mockResolvedValue({ mode: 'optional', enrolled: false })
		api.auth.createApiKey.mockRejectedValue(new core.FetchError('E', 'Forbidden', 403))
		await openReauth()
		await confirmPassword('wrong')
		await screen.findByText(REAUTH_FAILED)
	})

	it.each<[string, TotpStatus]>([
		['TOTP is enrolled', { mode: 'optional', enrolled: true }],
		['MFA is required', { mode: 'required', enrolled: false }]
	])('refuses when %s', async (_label, status) => {
		api.auth.getTotp.mockResolvedValue(status)
		await openReauth()
		await screen.findByText(REFUSAL)
		expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Confirm' }).disabled).toBe(
			true
		)
		expect(screen.queryByRole('button', { name: 'Use passkey' })).toBeNull()
		expect(document.querySelector('input[type="password"]')).toBeNull()
		expect(api.auth.createApiKey).not.toHaveBeenCalled()
	})
})

// vim: ts=4
