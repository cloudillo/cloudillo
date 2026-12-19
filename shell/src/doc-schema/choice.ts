// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * What the user decided about the app versions of other nodes, for documents whose host uses
 * another format version. React-free, and free of `app-trust.ts`, which imports it. Synced, one
 * setting per decision, so two devices never overwrite each other's:
 * - `ui.doc_version.<host>`: which version opens the host's documents; no row means "ask".
 * - `ui.app_trust.<host>:<app>` = true: the host's version of `app` runs trusted.
 */

import { type ApiClient, delay } from '@cloudillo/core'
import { atom, getDefaultStore } from 'jotai'

/** Which version opens a host's documents: the host's own bundle, or ours read-only */
export type SchemaChoice = 'host' | 'read'

const PREFIX = 'ui.doc_version.'
const TRUST_PREFIX = 'ui.app_trust.'

/** Choice by host idTag; a host without one is asked about. `undefined` = not loaded yet. */
export const schemaChoicesAtom = atom<Record<string, SchemaChoice> | undefined>(undefined)

/** The apps trusted in a host's version, keyed `<host>:<app>` */
export const hostAppTrustAtom = atom<Record<string, true>>({})

/**
 * The name a host-served bundle is registered under on the message bus. The bus grants rights by
 * `connection.appName` (shell navigation, trusted embeds, `app.<name>.*` settings, storage), so
 * another node's code must never be registered under the plain app id: no manifest matches this
 * one, and `appTrust()` trusts it only when the user does.
 */
export function hostBundleAppName(app: string, host: string): string {
	return `${app}@${host}`
}

/** Replaces all decisions with the ones in a settings list; unknown values are ignored. */
export function applySchemaChoices(rows: { key: string; value?: unknown }[]) {
	const choices: Record<string, SchemaChoice> = {}
	const trusted: Record<string, true> = {}
	for (const { key, value } of rows) {
		if (key.startsWith(PREFIX) && (value === 'host' || value === 'read')) {
			choices[key.slice(PREFIX.length)] = value
		} else if (key.startsWith(TRUST_PREFIX) && value === true) {
			trusted[key.slice(TRUST_PREFIX.length)] = true
		}
	}
	getDefaultStore().set(schemaChoicesAtom, choices)
	getDefaultStore().set(hostAppTrustAtom, trusted)
}

/** Counts the calls of `clearSchemaChoices`, so a retry started before one applies nothing */
let generation = 0

/** Back to "not loaded": another user may sign in next */
export function clearSchemaChoices() {
	generation++
	getDefaultStore().set(schemaChoicesAtom, undefined)
	getDefaultStore().set(hostAppTrustAtom, {})
}

/** Delays before the two retries of `retrySchemaChoices` */
const RETRY_MS = [1000, 3000]

/**
 * Loads the decisions again after the settings read at boot failed. They stay "not loaded"
 * meanwhile. Never rejects; stops without applying anything after `clearSchemaChoices`.
 */
export async function retrySchemaChoices(api: ApiClient): Promise<void> {
	const started = generation
	for (const ms of RETRY_MS) {
		await delay(ms)
		if (generation !== started) return
		try {
			const rows = await api.settings.list({ prefix: 'ui' })
			if (generation === started) applySchemaChoices(rows)
			return
		} catch (err) {
			console.warn('Failed to load the app version choices:', err)
			if (generation !== started) return
		}
	}
	// A longer outage still reads as "nothing chosen", so that opening a document never
	// waits forever; retry on `online` if that matters.
	applySchemaChoices([])
}

/** Resolves once the decisions are loaded. A guest has none: do not wait for them there. */
export function schemaChoicesLoaded(): Promise<void> {
	const store = getDefaultStore()
	if (store.get(schemaChoicesAtom)) return Promise.resolve()
	return new Promise((resolve) => {
		const unsubscribe = store.sub(schemaChoicesAtom, () => {
			if (!store.get(schemaChoicesAtom)) return
			unsubscribe()
			resolve()
		})
	})
}

export function getSchemaChoice(host: string): SchemaChoice | undefined {
	return getDefaultStore().get(schemaChoicesAtom)?.[host]
}

/** Whether the user trusts `host`'s version of `app` like our own apps */
export function isHostAppTrusted(host: string, app: string): boolean {
	return Object.hasOwn(getDefaultStore().get(hostAppTrustAtom), `${host}:${app}`)
}

function setLocal(host: string, choice: SchemaChoice | undefined) {
	getDefaultStore().set(schemaChoicesAtom, (prev) => {
		// Not loaded: one saved choice must not pass for the whole set
		if (!prev) return prev
		const { [host]: _old, ...rest } = prev
		return choice ? { ...rest, [host]: choice } : rest
	})
}

function setLocalTrust(key: string, trusted: boolean) {
	getDefaultStore().set(hostAppTrustAtom, ({ [key]: _old, ...rest }) =>
		trusted ? { ...rest, [key]: true as const } : rest
	)
}

/** The last request of each setting key that has one pending */
const lastSave = new Map<string, Promise<void>>()

/**
 * Sends `request` once the earlier ones for `key` are done, so quick changes reach the server in
 * order. A failure is rethrown, after `undo` unless a later save of `key` was made meanwhile.
 */
// If two overlapping saves both fail, `undo` restores the first one's unsaved value, so
// the local value may be wrong until a reload. Keep the last saved value per key if that matters.
async function saveInOrder(key: string, request: () => Promise<unknown>, undo: () => void) {
	const earlier = lastSave.get(key)?.catch(() => {}) ?? Promise.resolve()
	const saving = earlier.then(async () => {
		await request()
	})
	lastSave.set(key, saving)
	try {
		await saving
	} catch (err) {
		if (lastSave.get(key) === saving) undo()
		throw err
	} finally {
		if (lastSave.get(key) === saving) lastSave.delete(key)
	}
}

/**
 * Stores the choice for `host`; `undefined` goes back to asking. Applied at once, undone and
 * rethrown when saving fails. `api` must be the home client: the setting is the user's own.
 */
export async function saveSchemaChoice(
	api: ApiClient,
	host: string,
	choice: SchemaChoice | undefined
): Promise<void> {
	const previous = getSchemaChoice(host)
	setLocal(host, choice)
	const key = PREFIX + host
	await saveInOrder(
		key,
		() =>
			choice
				? api.settings.update(key, { value: choice }, { level: 'tenant' })
				: api.settings.delete(key, { level: 'tenant' }),
		() => setLocal(host, previous)
	)
}

/** Trusts `host`'s version of `app`, or revokes that. Applied, undone and rethrown like
 *  `saveSchemaChoice`; an app already open keeps the level it was started with. */
export async function saveHostAppTrust(
	api: ApiClient,
	host: string,
	app: string,
	trusted: boolean
): Promise<void> {
	const name = `${host}:${app}`
	const previous = isHostAppTrusted(host, app)
	setLocalTrust(name, trusted)
	const key = TRUST_PREFIX + name
	await saveInOrder(
		key,
		() =>
			trusted
				? api.settings.update(key, { value: true }, { level: 'tenant' })
				: api.settings.delete(key, { level: 'tenant' }),
		() => setLocalTrust(name, previous)
	)
}

// vim: ts=4
