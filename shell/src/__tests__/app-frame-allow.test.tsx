// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * `window-management` (screen enumeration) is only delegated to a trusted frame whose
 * manifest asks for presentation — never to every app. Another node's bundle that the user does
 * not trust gets no sensors and cannot read the clipboard.
 */

import { jest } from '@jest/globals'
import { cleanup, render } from '@testing-library/react'
import * as React from 'react'

import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

await mockRealCore()
await mockCloudilloReact()
mockI18n()

jest.unstable_mockModule('../../package.json', () => ({ version: '1', default: {} }))
// Neither a token nor the file row matters here
jest.unstable_mockModule('../apps/useDocInfo.js', () => ({ useDocInfo: () => undefined }))

const { AppFrame } = await import('../ui/AppFrame.js')
const { MicrofrontendContainer } = await import('../apps/index.js')
const { applySchemaChoices } = await import('../doc-schema/choice.js')

const ALLOW = 'clipboard-read; fullscreen'

function allowOf(el: HTMLElement): string | null {
	return el.querySelector('iframe')?.getAttribute('allow') ?? null
}

describe('AppFrame allow', () => {
	it('an untrusted frame does not get window-management, even with presentation', () => {
		const { container } = render(<AppFrame trust="untrusted" allowPresentation allow={ALLOW} />)
		expect(allowOf(container)).toBe(ALLOW)
	})

	it('a trusted frame without presentation does not get it', () => {
		const { container } = render(<AppFrame trust="trusted" allow={ALLOW} />)
		expect(allowOf(container)).toBe(ALLOW)
	})

	it('a trusted presentation frame gets it', () => {
		const { container } = render(<AppFrame trust="trusted" allowPresentation allow={ALLOW} />)
		expect(allowOf(container)).toBe(`${ALLOW}; window-management`)
	})
})

describe('the permissions of an app', () => {
	const HOST = 'host.example'
	function open(bundleIdTag?: string) {
		cleanup()
		const { container } = render(
			<MicrofrontendContainer
				app="quillo"
				resId={`${HOST}:f1`}
				appUrl="/apps/quillo/index.html"
				bundleIdTag={bundleIdTag}
			/>
		)
		const sandbox = container.querySelector('iframe')?.getAttribute('sandbox')
		return { allow: allowOf(container), trusted: sandbox?.includes('allow-same-origin') }
	}
	afterEach(() => applySchemaChoices([]))

	it("are reduced for an untrusted host's version, and full once it is trusted", () => {
		const own = open()
		expect(own.trusted).toBe(true)
		expect(own.allow).toContain('geolocation')
		expect(open(HOST)).toEqual({ allow: 'clipboard-write; fullscreen', trusted: false })

		applySchemaChoices([{ key: `ui.app_trust.${HOST}:quillo`, value: true }])
		expect(open(HOST)).toEqual(own)
	})

	it('do not change for an open app when its trust is revoked', () => {
		applySchemaChoices([{ key: `ui.app_trust.${HOST}:quillo`, value: true }])
		const ui = (
			<MicrofrontendContainer
				app="quillo"
				resId={`${HOST}:f1`}
				appUrl="/a"
				bundleIdTag={HOST}
			/>
		)
		const { container, rerender } = render(ui)
		const sandbox = () => container.querySelector('iframe')?.getAttribute('sandbox')
		const before = sandbox()
		applySchemaChoices([])
		rerender(React.cloneElement(ui, { access: 'read' }))
		expect(sandbox()).toBe(before)
	})
})

// vim: ts=4
