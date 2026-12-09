// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiKeyListItem, LoginResult } from '@cloudillo/core'

export interface PasswordChangeDeps {
	setApiToken(idTag: string, token: string): void
	setAuth(auth: Omit<LoginResult, 'apiKey'>): void
	installToken(token: string): Promise<void>
	listApiKeys(): Promise<ApiKeyListItem[]>
	deleteApiKey(keyId: string): Promise<unknown>
	storeKey(key: string): Promise<void>
	forgetKey(): Promise<void>
}

/**
 * Install the session a password change returned, and settle this device's key. The change kills
 * older sessions and remembered-kind keys; user keys ("Stay logged in") survive. The key list has
 * no kind, so whether the stored key survived is read from the list afterwards.
 * Returns the device-key prefix to show, or undefined when this device no longer holds a key.
 */
export async function finishPasswordChange(
	res: LoginResult,
	storedKey: string | undefined,
	deps: PasswordChangeDeps
): Promise<string | undefined> {
	// Same order as the login flow: token registry first, then `setAuth`
	const { apiKey, ...authState } = res
	deps.setApiToken(authState.idTag, authState.token)
	deps.setAuth(authState)

	let prefix: string | undefined
	if (!storedKey) {
		// `remember` is only asked for with a stored key; never leave a stray one behind
		if (apiKey) await deleteByPrefix(deps, apiKey.slice(0, 8))
	} else {
		const keys = await deps.listApiKeys().catch(() => null)
		if (keys?.some((k) => k.keyPrefix === storedKey.slice(0, 8))) {
			// A surviving user key: keep it, and drop the remembered key minted alongside
			if (apiKey) await deleteByPrefix(deps, apiKey.slice(0, 8), keys)
			prefix = storedKey.slice(0, 8)
		} else if (apiKey) {
			try {
				await deps.storeKey(apiKey)
				prefix = apiKey.slice(0, 8)
			} catch (err) {
				console.error('Failed to store the new remembered key:', err)
				await deps.forgetKey().catch(() => {})
			}
		} else {
			// A dead remembered key would sign the next reload in with it and fail
			await deps.forgetKey().catch(() => {})
		}
	}

	// Last, as at login: the SW needs the key write (and its swKey cookie) first
	await deps.installToken(authState.token)
	return prefix
}

async function deleteByPrefix(
	deps: PasswordChangeDeps,
	keyPrefix: string,
	keys?: ApiKeyListItem[]
) {
	try {
		const id = (keys ?? (await deps.listApiKeys())).find((k) => k.keyPrefix === keyPrefix)?.id
		if (id) await deps.deleteApiKey(id)
	} catch (err) {
		console.error('Failed to delete the extra API key:', err)
	}
}

// vim: ts=4
