// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** Which hosts the App versions page lists, and what its controls save. */

import { jest } from '@jest/globals'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import * as React from 'react'

import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

const HOME = 'me.example'
const HOST = 'host.example'
const QUILLO = 'cloudillo/quillo'
const TENANT = { level: 'tenant' }

const settings = {
	update: jest.fn(async (..._args: unknown[]) => {}),
	delete: jest.fn(async (..._args: unknown[]) => {})
}
const api = { idTag: HOME, settings }
const toast = { error: jest.fn() }

await mockRealCore()
await mockCloudilloReact({ useApi: () => ({ api }), useToast: () => toast })
mockI18n(true)

const { applySchemaChoices, getSchemaChoice } = await import('../doc-schema/choice.js')
const {
	forgetHostSchemas,
	hasNoOutdated,
	rememberedHosts,
	rememberHostSchemas,
	rememberNoOutdated
} = await import('../doc-schema/host-schemas-store.js')
const { bundledManifests } = await import('../bundled-manifests.js')
const { AppVersionSettings } = await import('../settings/app-versions.js')

/** What this shell's own apps write, with quillo's schema off by `quilloDiff` */
function schemas(quilloDiff = 0) {
	const all: Record<string, { docSchema: number }> = {}
	for (const { mimeType, docSchema } of bundledManifests.flatMap((m) => m.contentTypes ?? [])) {
		if (docSchema == null) continue
		all[mimeType] = { docSchema: docSchema + (mimeType === QUILLO ? quilloDiff : 0) }
	}
	return all
}

const listed = (host: string) => screen.queryByText(`@${host}`) !== null
function quilloBox(): HTMLInputElement {
	const group = screen.getByLabelText(`Trusted apps from ${HOST}`)
	return within(group).getByLabelText('Quillo') as HTMLInputElement
}
/** Clicks, and lets the save finish */
const click = (el: HTMLElement) =>
	act(async () => {
		fireEvent.click(el)
	})

beforeEach(() => {
	jest.clearAllMocks()
	localStorage.clear()
	applySchemaChoices([])
})
afterEach(() => jest.restoreAllMocks())

it('lists the remembered hosts that run another version, but not our own node', () => {
	rememberHostSchemas(HOST, schemas(1))
	rememberHostSchemas('same.example', schemas())
	rememberHostSchemas(HOME, schemas(1))
	render(<AppVersionSettings />)
	expect(listed(HOST)).toBe(true)
	expect(listed('same.example')).toBe(false)
	expect(listed(HOME)).toBe(false)
})

it('forgets the remembered hosts, and nothing else', () => {
	rememberHostSchemas(HOST, schemas())
	rememberHostSchemas('same.example', schemas())
	rememberNoOutdated('counted.example', schemas(), [])
	expect(rememberedHosts()).not.toContain('counted.example')
	expect(hasNoOutdated('counted.example', schemas(), [])).toBe(true)
	localStorage.setItem('other', '1')
	forgetHostSchemas()
	expect(rememberedHosts()).toEqual([])
	expect(hasNoOutdated('counted.example', schemas(), [])).toBe(false)
	expect(localStorage.getItem('other')).toBe('1')
})

it('lists a host known only from a trusted app, with that app ticked', () => {
	applySchemaChoices([{ key: `ui.app_trust.${HOST}:quillo`, value: true }])
	render(<AppVersionSettings />)
	expect(listed(HOST)).toBe(true)
	expect(quilloBox().checked).toBe(true)
	expect(screen.getAllByRole('checkbox', { checked: true, hidden: true })).toHaveLength(1)
})

it('saves and revokes the trust of an app', async () => {
	rememberHostSchemas(HOST, schemas(1))
	render(<AppVersionSettings />)
	const key = `ui.app_trust.${HOST}:quillo`

	await click(quilloBox())
	expect(settings.update.mock.calls).toEqual([[key, { value: true }, TENANT]])
	expect(quilloBox().checked).toBe(true)

	await click(quilloBox())
	expect(settings.delete.mock.calls).toEqual([[key, TENANT]])
	expect(quilloBox().checked).toBe(false)
})

it('keeps the focus on a control while its save is pending', async () => {
	rememberHostSchemas(HOST, schemas(1))
	render(<AppVersionSettings />)
	const radio = screen.getByText('Their version').closest('button') as HTMLButtonElement
	for (const el of [quilloBox(), radio]) {
		let saved = () => {}
		settings.update.mockReturnValueOnce(new Promise<void>((resolve) => (saved = resolve)))
		el.focus()
		await click(el)
		expect(el.disabled).toBe(false)
		expect(document.activeElement).toBe(el)
		await act(async () => saved())
	}
	expect(settings.update).toHaveBeenCalledTimes(2)
})

it('keeps a host listed after going back to "Ask"', async () => {
	applySchemaChoices([{ key: `ui.doc_version.${HOST}`, value: 'host' }])
	render(<AppVersionSettings />)
	await click(screen.getByText('Ask'))
	expect(settings.delete.mock.calls).toEqual([[`ui.doc_version.${HOST}`, TENANT]])
	expect(getSchemaChoice(HOST)).toBeUndefined()
	expect(listed(HOST)).toBe(true)
})

it('undoes a change that could not be saved, and says so', async () => {
	jest.spyOn(console, 'error').mockImplementation(() => {})
	settings.update.mockRejectedValueOnce(new Error('offline'))
	rememberHostSchemas(HOST, schemas(1))
	render(<AppVersionSettings />)
	await click(quilloBox())
	expect(settings.update).toHaveBeenCalledTimes(1)
	expect(quilloBox().checked).toBe(false)
	expect(toast.error).toHaveBeenCalledWith('Failed to save setting. Please try again.')
})

// vim: ts=4
