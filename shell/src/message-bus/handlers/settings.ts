// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Settings Message Handlers for Shell
 *
 * Proxies settings requests from sandboxed apps to the server API.
 * Enforces scope filtering: apps can only access settings under
 * their own `appSettingsPrefix()`, `app.<appName>.*`.
 */

import type { SettingsGetReq, SettingsListReq, SettingsSetReq } from '@cloudillo/core'

// The leaf modules, not manifest-registry.ts (icon registry + React)
import { isUntrustedHostBundle } from '../../app-trust.js'
import { bundledManifests } from '../../bundled-manifests.js'
import type { ShellMessageBus } from '../shell-bus.js'

/**
 * Keys the backend registers `readable_by_all`. The shell's token is unscoped, so nothing
 * admin-only may ever go here, whatever a manifest's `readSettings` asks for.
 */
const PUBLIC_SETTING_KEYS: readonly string[] = ['map.tile_sources']

/**
 * A key outside the app's scope that its manifest's `readSettings` grants read access to.
 * Bundled manifests only: they ship with the shell, so an installed app cannot grant itself
 * a read of server settings the shell's unscoped token can see.
 */
export function readGrant(appName: string, key: string): string | undefined {
	if (!PUBLIC_SETTING_KEYS.includes(key)) return undefined
	const m = bundledManifests.find((b) => b.id === appName && b.kind === 'bundled')
	return m?.readSettings?.includes(key) ? key : undefined
}

/**
 * What every settings key of `appName` starts with. In a host bundle's name (`quillo@foo.co`) the
 * dots become `_`, which no idTag contains: else it would also match `quillo@foo.co.uk`'s keys.
 */
export function appSettingsPrefix(appName: string): string {
	return `app.${appName.replaceAll('.', '_')}.`
}

/**
 * Dot-separated, non-empty segments. The name ends up in a URL path, and the server splits a list
 * prefix on commas and matches it with LIKE, so `/`, `..`, `,` and `%` would leave the app's scope.
 */
const APP_KEY = /^[\w-]+(\.[\w-]+)*$/

/**
 * Validate and scope a key (or a list prefix) for the given app.
 * Returns the full server key (with `appSettingsPrefix`) or undefined if invalid.
 */
export function scopeKey(appName: string, key: string): string | undefined {
	const prefix = appSettingsPrefix(appName)
	const name = key.startsWith(prefix) ? key.slice(prefix.length) : key
	// The full key of another app
	if (name === key && key.startsWith('app.')) return undefined
	return APP_KEY.test(name) ? prefix + name : undefined
}

/**
 * Initialize settings message handlers on the shell bus
 */
export function initSettingsHandlers(bus: ShellMessageBus): void {
	// Handle settings:get.req
	bus.on('settings:get.req', async (msg: SettingsGetReq, source) => {
		const appWindow = source as Window
		if (!appWindow) {
			console.error('[Settings] Request with no source window')
			return
		}

		const connection = bus.getAppTracker().validateSource(source, true)
		if (!connection) {
			console.warn('[Settings] Request from uninitialized/unknown app')
			bus.sendResponse(
				appWindow,
				'settings:get.res',
				msg.id,
				false,
				undefined,
				'App not initialized'
			)
			return
		}

		const api = bus.getApi()
		if (!api) {
			bus.sendResponse(
				appWindow,
				'settings:get.res',
				msg.id,
				false,
				undefined,
				'Not authenticated'
			)
			return
		}

		const appName = connection.appName
		if (!appName) {
			bus.sendResponse(
				appWindow,
				'settings:get.res',
				msg.id,
				false,
				undefined,
				'App name not set'
			)
			return
		}

		const scopedKey = readGrant(appName, msg.payload.key) ?? scopeKey(appName, msg.payload.key)
		if (!scopedKey) {
			bus.sendResponse(
				appWindow,
				'settings:get.res',
				msg.id,
				false,
				undefined,
				'Access denied: key outside app scope'
			)
			return
		}

		try {
			const result = await api.settings.get(scopedKey)
			bus.sendResponse(appWindow, 'settings:get.res', msg.id, true, result?.value)
		} catch (err) {
			// 404 means setting not found - return undefined (success with no data)
			if ((err as { httpStatus?: number }).httpStatus === 404) {
				bus.sendResponse(appWindow, 'settings:get.res', msg.id, true, undefined)
				return
			}
			console.error('[Settings] Get failed:', err)
			bus.sendResponse(
				appWindow,
				'settings:get.res',
				msg.id,
				false,
				undefined,
				(err as Error).message || 'Settings get failed'
			)
		}
	})

	// Handle settings:set.req
	bus.on('settings:set.req', async (msg: SettingsSetReq, source) => {
		const appWindow = source as Window
		if (!appWindow) {
			console.error('[Settings] Request with no source window')
			return
		}

		const connection = bus.getAppTracker().validateSource(source, true)
		if (!connection) {
			console.warn('[Settings] Request from uninitialized/unknown app')
			bus.sendResponse(
				appWindow,
				'settings:set.res',
				msg.id,
				false,
				undefined,
				'App not initialized'
			)
			return
		}

		const api = bus.getApi()
		if (!api) {
			bus.sendResponse(
				appWindow,
				'settings:set.res',
				msg.id,
				false,
				undefined,
				'Not authenticated'
			)
			return
		}

		const appName = connection.appName
		if (!appName) {
			bus.sendResponse(
				appWindow,
				'settings:set.res',
				msg.id,
				false,
				undefined,
				'App name not set'
			)
			return
		}

		// Another node's code must not store anything in the user's settings
		if (isUntrustedHostBundle(appName)) {
			bus.sendResponse(appWindow, 'settings:set.res', msg.id, false, undefined, 'Not allowed')
			return
		}

		const scopedKey = scopeKey(appName, msg.payload.key)
		if (!scopedKey) {
			bus.sendResponse(
				appWindow,
				'settings:set.res',
				msg.id,
				false,
				undefined,
				'Access denied: key outside app scope'
			)
			return
		}

		try {
			await api.settings.update(scopedKey, { value: msg.payload.value })
			bus.sendResponse(appWindow, 'settings:set.res', msg.id, true)
		} catch (err) {
			console.error('[Settings] Set failed:', err)
			bus.sendResponse(
				appWindow,
				'settings:set.res',
				msg.id,
				false,
				undefined,
				(err as Error).message || 'Settings set failed'
			)
		}
	})

	// Handle settings:list.req
	bus.on('settings:list.req', async (msg: SettingsListReq, source) => {
		const appWindow = source as Window
		if (!appWindow) {
			console.error('[Settings] Request with no source window')
			return
		}

		const connection = bus.getAppTracker().validateSource(source, true)
		if (!connection) {
			console.warn('[Settings] Request from uninitialized/unknown app')
			bus.sendResponse(
				appWindow,
				'settings:list.res',
				msg.id,
				false,
				undefined,
				'App not initialized'
			)
			return
		}

		const api = bus.getApi()
		if (!api) {
			bus.sendResponse(
				appWindow,
				'settings:list.res',
				msg.id,
				false,
				undefined,
				'Not authenticated'
			)
			return
		}

		const appName = connection.appName
		if (!appName) {
			bus.sendResponse(
				appWindow,
				'settings:list.res',
				msg.id,
				false,
				undefined,
				'App name not set'
			)
			return
		}

		// Without a trailing dot: the server matches `<prefix>.%`, which keeps out `<appName>@<host>`
		const { prefix } = msg.payload
		const scopedPrefix = prefix
			? scopeKey(appName, prefix)
			: appSettingsPrefix(appName).slice(0, -1)
		if (!scopedPrefix) {
			bus.sendResponse(
				appWindow,
				'settings:list.res',
				msg.id,
				false,
				undefined,
				'Access denied: key outside app scope'
			)
			return
		}

		try {
			const results = await api.settings.list({ prefix: scopedPrefix })
			const mapped = results.map((s) => ({ key: s.key, value: s.value }))
			bus.sendResponse(appWindow, 'settings:list.res', msg.id, true, mapped)
		} catch (err) {
			console.error('[Settings] List failed:', err)
			bus.sendResponse(
				appWindow,
				'settings:list.res',
				msg.id,
				false,
				undefined,
				(err as Error).message || 'Settings list failed'
			)
		}
	})
}

// vim: ts=4
