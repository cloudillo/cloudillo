// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient } from '@cloudillo/core'
import * as React from 'react'

import { useApiContext, useContextRolesFor } from '../context/index.js'

/**
 * `tenant`'s client: through its context token when there is one, else anonymous. Memoized,
 * since the anonymous one is new on every `getClientFor` call; the roles key releases it once
 * a token lands.
 */
export function useTenantClient(tenant: string): ApiClient | null {
	const { getClientFor } = useApiContext()
	const rolesKey = useContextRolesFor(tenant)?.join(',')
	// rolesKey is not read: it is the token-landed signal
	return React.useMemo(
		() => getClientFor(tenant, { auth: 'preferred' }),
		[getClientFor, tenant, rolesKey]
	)
}

/**
 * Loads `load()` per `key`, reloading on `deps`; undefined until `key`'s first load settles,
 * null on failure or without `load`. A reload under the same key keeps the old value on screen.
 */
export function useLoaded<T>(
	load: (() => Promise<T>) | null | undefined,
	what: string,
	key: string,
	deps: React.DependencyList
): T | null | undefined {
	const [loaded, setLoaded] = React.useState<{ key: string; value: T | null }>()
	// `deps` must name everything `load` closes over: kept by hand, as Biome's
	// useExhaustiveDependencies is off repo-wide (biome.jsonc)
	React.useEffect(
		function runLoad() {
			if (!load) {
				setLoaded({ key, value: null })
				return
			}
			let cancelled = false
			load()
				.then((value) => {
					if (!cancelled) setLoaded({ key, value })
				})
				.catch((err) => {
					console.error(`Failed to load ${what}:`, err)
					if (!cancelled) setLoaded({ key, value: null })
				})
			return () => {
				cancelled = true
			}
		},
		[...deps, key]
	)
	return loaded?.key === key ? loaded.value : undefined
}

// vim: ts=4
