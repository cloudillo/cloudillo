// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * KeyEditor save and roll: which route each case reaches, when re-auth is asked for, when
 * `expiresAt` is sent, and how the backend's refusals are worded.
 */

import { jest } from '@jest/globals'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as React from 'react'

import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

const MFA_REFUSAL =
	'Full-access API keys are unavailable while two-factor authentication is enabled or required. Choose at least one scope instead.'
const REAUTH_FAILED = 'Re-authentication failed. Check your password and try again.'
const EXPIRY_LIMIT =
	'This date is past the limit for full-access keys ({{days}} days from creation). Pick an earlier date or create a new key.'

const created = { id: 'k2', keyPrefix: 'cl_', plaintextKey: 'secret', createdAt: 'x' }
const fn = () => jest.fn<(...args: unknown[]) => Promise<unknown>>()
const api = {
	auth: {
		createApiKey: fn(),
		updateApiKey: fn(),
		rollApiKey: fn(),
		createMemberApiKey: fn(),
		updateMemberApiKey: fn(),
		rollMemberApiKey: fn(),
		listAudit: fn(),
		listMemberApiKeyAudit: fn()
	}
}
const API_HOOK = { api }
const promptReauth = jest.fn<() => Promise<unknown>>()
let community: { idTag: string } | undefined

const core = await mockRealCore()
await mockCloudilloReact({
	useApi: () => API_HOOK,
	useDialog: () => ({ confirm: async () => true })
})
mockI18n()

jest.unstable_mockModule('../context/index.js', () => ({
	useActiveCommunity: () => community,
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
jest.unstable_mockModule('../settings/reauth.js', () => ({
	useReauth: () => [null, promptReauth]
}))
const SETTINGS: { settings: Record<string, unknown> } = { settings: { 'auth.remember_days': 30 } }
jest.unstable_mockModule('../settings/settings.js', () => ({
	useSettings: () => SETTINGS
}))

const { KeyEditor } = await import('../settings/access-keys/KeyEditor.js')
const { dateInDays, dateInputToExpiresAt, draftFromKey, draftFromTemplate } = await import(
	'../settings/access-keys/model.js'
)
type KeyDraft = ReturnType<typeof draftFromTemplate>

const scoped = (): KeyDraft => ({
	...draftFromTemplate('custom'),
	name: 'k',
	caps: ['notifications:read']
})
const existingKey = {
	id: 'k1',
	keyPrefix: 'cl_',
	name: 'k',
	scopes: 'notifications:read',
	expiresAt: '2030-06-01T12:00:00Z',
	createdAt: '2026-01-01T00:00:00Z',
	kind: 'user'
}

function renderEditor(initial: KeyDraft, existing?: typeof existingKey) {
	const onCreated = jest.fn()
	const onDone = jest.fn()
	render(
		<KeyEditor initial={initial} existing={existing} onCreated={onCreated} onDone={onDone} />
	)
	return { onCreated, onDone }
}

const save = (label: string) => fireEvent.click(screen.getByRole('button', { name: label }))
const lastArg = (m: jest.Mock) => m.mock.calls[0]?.at(-1) as Record<string, unknown>

beforeEach(() => {
	community = undefined
	SETTINGS.settings = { 'auth.remember_days': 30 }
	for (const m of Object.values(api.auth)) m.mockReset()
	api.auth.createApiKey.mockResolvedValue(created)
	api.auth.createMemberApiKey.mockResolvedValue(created)
	api.auth.rollApiKey.mockResolvedValue(created)
	api.auth.listAudit.mockResolvedValue({ data: { events: [] } })
	api.auth.listMemberApiKeyAudit.mockResolvedValue({ data: [] })
	promptReauth.mockReset()
	promptReauth.mockResolvedValue({ password: 'pw' })
})

describe('KeyEditor save', () => {
	it('creates an owner key on the owner route, without re-auth', async () => {
		const { onCreated } = renderEditor(scoped())
		save('Create access key')
		await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created))
		expect(lastArg(api.auth.createApiKey)).toMatchObject({
			name: 'k',
			scopes: 'notifications:read'
		})
		expect(promptReauth).not.toHaveBeenCalled()
		expect(api.auth.createMemberApiKey).not.toHaveBeenCalled()
	})

	it('sends community create and edit to the member routes', async () => {
		community = { idTag: 'ctx.test' }
		const { onCreated } = renderEditor({ ...scoped(), owner: 'community' })
		save('Create access key')
		await waitFor(() => expect(onCreated).toHaveBeenCalled())
		expect(lastArg(api.auth.createMemberApiKey)).toMatchObject({ owner: 'community' })
		expect(api.auth.createApiKey).not.toHaveBeenCalled()
	})

	it('prompts re-auth for a new full key and sends it', async () => {
		const { onCreated } = renderEditor({ ...scoped(), full: true, caps: [] })
		save('Create access key')
		await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created))
		expect(promptReauth).toHaveBeenCalled()
		expect(lastArg(api.auth.createApiKey)).toMatchObject({ reauth: { password: 'pw' } })
	})

	it('hides the traffic tier in a community (member keys cannot be bulk)', () => {
		community = { idTag: 'ctx.test' }
		renderEditor({ ...scoped(), owner: 'community' })
		expect(screen.queryByLabelText('Traffic')).toBeNull()
	})

	it('edits a community key on the member route', async () => {
		community = { idTag: 'ctx.test' }
		const { onDone } = renderEditor(draftFromKey(existingKey, true), existingKey)
		save('Save changes')
		await waitFor(() => expect(onDone).toHaveBeenCalled())
		expect(api.auth.updateMemberApiKey.mock.calls[0]?.[0]).toBe('k1')
		expect(api.auth.updateApiKey).not.toHaveBeenCalled()
	})

	it('prompts re-auth when widening a scoped key to full, and sends it', async () => {
		const { onDone } = renderEditor(draftFromKey(existingKey), existingKey)
		fireEvent.click(screen.getByRole('switch', { name: /Full access/ }))
		save('Save changes')
		await waitFor(() => expect(onDone).toHaveBeenCalled())
		expect(promptReauth).toHaveBeenCalled()
		expect(lastArg(api.auth.updateApiKey)).toMatchObject({
			scopes: null,
			reauth: { password: 'pw' }
		})
	})

	it('sends expiresAt only when the date changed', async () => {
		const { onDone } = renderEditor(draftFromKey(existingKey), existingKey)
		save('Save changes')
		await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
		expect(lastArg(api.auth.updateApiKey)).not.toHaveProperty('expiresAt')

		api.auth.updateApiKey.mockClear()
		fireEvent.change(screen.getByLabelText('Expires'), { target: { value: '30' } })
		save('Save changes')
		await waitFor(() => expect(onDone).toHaveBeenCalledTimes(2))
		expect(lastArg(api.auth.updateApiKey)).toHaveProperty('expiresAt')
	})

	it('words a 403 after re-auth as a failed re-authentication', async () => {
		api.auth.createApiKey.mockRejectedValue(new core.FetchError('E', 'Forbidden', 403))
		renderEditor({ ...scoped(), full: true, caps: [] })
		save('Create access key')
		await screen.findByText(REAUTH_FAILED)
	})

	it('words the MFA validation error as the two-factor refusal', async () => {
		api.auth.createApiKey.mockRejectedValue(
			new core.FetchError(
				'E',
				'unscoped API keys are disabled while MFA is enrolled or required',
				400
			)
		)
		renderEditor({ ...scoped(), full: true, caps: [] })
		save('Create access key')
		await screen.findByText(MFA_REFUSAL)
	})

	it('words the expiry-limit validation error as the full-access limit', async () => {
		api.auth.createApiKey.mockRejectedValue(
			new core.FetchError(
				'E',
				'full-access keys expire at most 30 days after creation',
				400,
				'E-CORE-INVALID',
				{ field: 'expiresAt' }
			)
		)
		renderEditor({ ...scoped(), full: true, caps: [] })
		save('Create access key')
		await screen.findByText(EXPIRY_LIMIT)
	})
})

describe('KeyEditor expiry limit', () => {
	const options = () =>
		Array.from((screen.getByLabelText('Expires') as HTMLSelectElement).options, (o) => o.value)

	it('offers a full key only dates inside auth.remember_days, and says why', async () => {
		renderEditor({ ...scoped(), full: true, caps: [] })
		expect(options()).not.toContain('90')
		expect(options()).not.toContain('365')
		expect(screen.getByText(/^Full-access keys stay valid at most/)).toBeTruthy()
		save('Create access key')
		await waitFor(() => expect(api.auth.createApiKey).toHaveBeenCalled())
		const sent = String(lastArg(api.auth.createApiKey).expiresAt)
		expect(Date.parse(sent)).toBeLessThanOrEqual(Date.now() + 30 * 86400_000)
	})

	it('offers a community key "In 1 year", stored at the limit', async () => {
		community = { idTag: 'ctx.test' }
		renderEditor({ ...scoped(), owner: 'community' })
		expect(options()).toContain('365')
		fireEvent.change(screen.getByLabelText('Expires'), { target: { value: '365' } })
		save('Create access key')
		await waitFor(() => expect(api.auth.createMemberApiKey).toHaveBeenCalled())
		expect(lastArg(api.auth.createMemberApiKey).expiresAt).toBe(
			dateInputToExpiresAt(dateInDays(364))
		)
	})

	it('offers a full key "In 30 days" at remember_days 30, stored at the limit', async () => {
		renderEditor({ ...scoped(), full: true, caps: [] })
		expect(options()).toContain('30')
		fireEvent.change(screen.getByLabelText('Expires'), { target: { value: '30' } })
		expect((screen.getByLabelText('Expires') as HTMLSelectElement).value).toBe('30')
		save('Create access key')
		await waitFor(() => expect(api.auth.createApiKey).toHaveBeenCalled())
		expect(lastArg(api.auth.createApiKey).expiresAt).toBe(dateInputToExpiresAt(dateInDays(29)))
	})

	it('falls back to 30 days for a non-numeric auth.remember_days', () => {
		SETTINGS.settings = { 'auth.remember_days': 'abc' }
		renderEditor({ ...scoped(), full: true, caps: [] })
		expect(options()).toContain('30')
		expect(options()).not.toContain('90')
	})

	it('turns off Full access when auth.remember_days is 0', () => {
		SETTINGS.settings = { 'auth.remember_days': 0 }
		renderEditor(scoped())
		expect(
			(screen.getByRole('switch', { name: /Full access/ }) as HTMLInputElement).disabled
		).toBe(true)
		expect(screen.getByText('Full-access keys are turned off on this server.')).toBeTruthy()
	})

	it('offers a scoped key every preset', () => {
		renderEditor(scoped())
		expect(options()).toEqual(expect.arrayContaining(['30', '90', '365']))
		expect(screen.queryByText(/^Full-access keys stay valid at most/)).toBeNull()
	})
})

describe('KeyEditor roll', () => {
	it('rolls on the owner route and hands back the new secret', async () => {
		const { onCreated } = renderEditor(draftFromKey(existingKey), existingKey)
		save('Roll secret')
		await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created))
		expect(api.auth.rollApiKey.mock.calls[0]?.[0]).toBe('k1')
		// A scoped key rolls without re-auth
		expect(promptReauth).not.toHaveBeenCalled()
	})

	it('words a 403 after re-auth on a full key as a failed re-authentication', async () => {
		api.auth.rollApiKey.mockRejectedValue(new core.FetchError('E', 'Forbidden', 403))
		const fullKey = { ...existingKey, scopes: '' }
		renderEditor(draftFromKey(fullKey), fullKey)
		save('Roll secret')
		await screen.findByText(REAUTH_FAILED)
		expect(promptReauth).toHaveBeenCalled()
	})
})

// vim: ts=4
