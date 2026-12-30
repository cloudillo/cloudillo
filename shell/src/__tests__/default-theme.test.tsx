// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The pre-paint script, the settings and the app bus agree on the theme, Opaque by default. */

import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

// The shell has no Node types
declare const process: {
	cwd(): string
	getBuiltinModule(id: 'node:fs'): { readFileSync(path: string, encoding: 'utf8'): string }
}

await mockRealCore()
await mockCloudilloReact()
mockI18n()

const { applyTheme } = await import('../settings/appearance.js')
const { createShellBusConfig } = await import('../message-bus/shell-bus-config.js')

// Jest runs with the package as its working directory
const boot = process
	.getBuiltinModule('node:fs')
	.readFileSync(`${process.cwd()}/src/boot.js`, 'utf8')
const { getThemeState } = createShellBusConfig({
	apiRef: { current: null },
	authRef: { current: null }
})
const themeClasses = () => [...document.body.classList].filter((c) => c.startsWith('theme-'))

it.each([
	[undefined, 'opaque'],
	['neon', 'opaque'],
	['opaque', 'opaque'],
	['glass', 'glass']
])('the stored theme %s gives %s everywhere', (stored, expected) => {
	localStorage.clear()
	if (stored) localStorage.setItem('cloudillo.theme', stored)

	document.body.className = ''
	new Function(boot)()
	expect(themeClasses()).toEqual([`theme-${expected}`])
	expect(getThemeState().theme).toBe(expected)

	document.body.className = ''
	applyTheme(stored, 'light')
	expect(themeClasses()).toEqual([`theme-${expected}`])
	expect(getThemeState().theme).toBe(expected)
})

// vim: ts=4
