// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Which bundle the real `ExternalApp` opens a document with, under which name and with what
 * access. The timing of a slow or dead host is in `host-wait.test.tsx`.
 */

import { jest } from '@jest/globals'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

const HOME = 'home.example'

const auth = { idTag: HOME }
let listFiles: () => Promise<unknown[]>
const api = {
	idTag: HOME,
	files: { list: () => listFiles() },
	settings: { update: async () => ({}) },
	// The token never arrives, and does not matter here
	auth: { getAccessToken: () => new Promise(() => {}) }
}

await mockRealCore()
await mockCloudilloReact({ useAuth: () => [auth, () => {}], useApi: () => ({ api }) })
mockI18n()
jest.unstable_mockModule('../../package.json', () => ({ version: '1', default: {} }))
jest.unstable_mockModule('../apps/useDocInfo.js', () => ({ useDocInfo: () => undefined }))

interface Registration {
	appName: string
	access: string
}
let registered: Registration[]
const realBus = await import('../message-bus/shell-bus.js')
jest.unstable_mockModule('../message-bus/shell-bus.js', () => ({
	...realBus,
	getShellBus: () => ({
		setPendingRegistration: (_resId: string, reg: Registration) => registered.push(reg),
		preRegisterApp: () => {},
		initApp: () => {},
		sendNotify: () => {}
	})
}))

let reportError: ((win: Window, code: number, message: string) => void) | undefined
const realIndex = await import('../message-bus/index.js')
jest.unstable_mockModule('../message-bus/index.js', () => ({
	...realIndex,
	onAppError: (_win: Window, callback: typeof reportError) => {
		reportError = callback
	}
}))

const { ExternalApp } = await import('../apps/index.js')
const { applySchemaChoices, clearSchemaChoices } = await import('../doc-schema/choice.js')
const { homeDocSchema } = await import('../doc-schema/index.js')

const ours = homeDocSchema('quillo', 'cloudillo/quillo') ?? Number.NaN
const HOST_VERSION = "Open with {{host}}'s version"

const realFetch = globalThis.fetch
let nr = 0
let host: string

/** Opens a quillo document on `on`, whose node writes our schema + `offset`; ours writes ours */
async function open(offset: number, on = host) {
	globalThis.fetch = (async (url: string | URL) => {
		if (!String(url).includes('/doc-schemas')) return new Promise(() => {})
		const home = String(url).includes(HOME)
		const data = { 'cloudillo/quillo': { docSchema: ours + (home ? 0 : offset) } }
		// jsdom has no `Response`
		return { ok: true, status: 200, text: async () => JSON.stringify({ data }) }
	}) as unknown as typeof fetch
	render(
		<MemoryRouter initialEntries={[`/~/app/quillo/${on}:f1`]}>
			<Routes>
				<Route path="/~/app/:appId/*" element={<ExternalApp />} />
			</Routes>
		</MemoryRouter>
	)
	await act(() => jest.advanceTimersByTimeAsync(0))
}
const iframe = () => document.querySelector('iframe')
const opened = () => registered.map(({ appName, access }) => ({ appName, access }))

beforeEach(() => {
	jest.useFakeTimers()
	localStorage.clear()
	applySchemaChoices([])
	host = `ext${++nr}.example`
	registered = []
	listFiles = async () => [{ contentId: 'f1' }]
})
afterEach(() => {
	cleanup()
	globalThis.fetch = realFetch
	jest.useRealTimers()
})

it('opens our bundle for writing when the host uses our version', async () => {
	await open(0)
	expect(opened()).toEqual([{ appName: 'quillo', access: 'write' }])
	expect(iframe()?.src).toContain(`//cl-o.${HOME}/apps/quillo/`)
})

it('asks first when the host differs', async () => {
	await open(1)
	expect(screen.getByText(HOST_VERSION)).toBeTruthy()
	expect(opened()).toEqual([])
	expect(iframe()).toBeNull()
})

it('opens our bundle read-only when that is saved', async () => {
	applySchemaChoices([{ key: `ui.doc_version.${host}`, value: 'read' }])
	await open(1)
	expect(opened()).toEqual([{ appName: 'quillo', access: 'read' }])
	expect(iframe()?.src).toContain(`//cl-o.${HOME}/apps/quillo/`)
})

it("opens the host's bundle under its own name, untrusted, when that is saved", async () => {
	applySchemaChoices([{ key: `ui.doc_version.${host}`, value: 'host' }])
	await open(1)
	expect(opened()).toEqual([{ appName: `quillo@${host}`, access: 'write' }])
	expect(new URL(iframe()?.src ?? '').origin).toBe(`https://cl-o.${host}`)
	expect(iframe()?.getAttribute('sandbox')).not.toContain('allow-same-origin')
})

it("starts the host's bundle trusted when it is trusted in the prompt", async () => {
	await open(1)
	fireEvent.click(screen.getByText('Trust this app from {{host}}'))
	fireEvent.click(screen.getByText(HOST_VERSION))
	// The button's press delay
	await act(() => jest.advanceTimersByTimeAsync(300))
	expect(opened()).toEqual([{ appName: `quillo@${host}`, access: 'write' }])
	expect(iframe()?.getAttribute('sandbox')).toContain('allow-same-origin')
})

it('reopens a kept original read-only, without asking, when the server denies the write', async () => {
	listFiles = async () => [{ id: 'e1', contentId: 'f1', keptFor: 'f2' }]
	await open(0, HOME)
	expect(opened()).toEqual([{ appName: 'quillo', access: 'write' }])

	fireEvent.load(iframe() as HTMLIFrameElement)
	act(() => reportError?.(window, 4403, 'Write access denied'))
	await act(() => jest.advanceTimersByTimeAsync(0))
	expect(opened()).toEqual([
		{ appName: 'quillo', access: 'write' },
		{ appName: 'quillo', access: 'read' }
	])
	expect(screen.queryByText('Open in read-only mode?')).toBeNull()
})

describe('before the settings are loaded', () => {
	beforeEach(() => clearSchemaChoices())

	it('opens an own document', async () => {
		await open(0, HOME)
		expect(opened()).toEqual([{ appName: 'quillo', access: 'write' }])
	})

	it('does not open a remote one', async () => {
		await open(0)
		expect(opened()).toEqual([])
		expect(iframe()).toBeNull()

		await act(async () => applySchemaChoices([]))
		expect(opened()).toEqual([{ appName: 'quillo', access: 'write' }])
	})
})

// vim: ts=4
