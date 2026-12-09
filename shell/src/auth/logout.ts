// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient } from '@cloudillo/core'

/** Server half of logout. Resolves false when the server call could not be made or failed; never throws. */
export async function serverLogout(
	api: ApiClient | null | undefined,
	getApiKey: () => Promise<string | undefined>,
	everywhere: boolean
): Promise<boolean> {
	if (!api) return false
	try {
		const apiKey = await getApiKey()
		await api.auth.logout({ apiKey, everywhere: everywhere || undefined })
		return true
	} catch (err) {
		console.error('[Logout] server logout failed:', err)
		return false
	}
}

// vim: ts=4
