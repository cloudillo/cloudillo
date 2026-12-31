// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type ApiClient, FetchError, type StorageUsage } from '@cloudillo/core'
import * as React from 'react'

import { useContextAwareApi } from '../../../context/index.js'
import { useWsBus } from '../../../ws-bus.js'

export type StorageLevel = 'ok' | 'warn' | 'full'

/** Compares the raw ratio, not a rounded percent; a quota of 0 counts as full. */
export function storageLevel({ used, quota }: Pick<StorageUsage, 'used' | 'quota'>): StorageLevel {
	if (used >= quota) return 'full'
	return used / quota >= 0.9 ? 'warn' : 'ok'
}

/**
 * Storage usage of the current context's tenant. `usage` is undefined when `enabled` is false, and
 * when the server does not tell (an older server, or a caller who cannot create content). Loaded
 * again each time `uploading` ends.
 */
export function useStorageUsage(
	enabled: boolean,
	uploading = false
): {
	usage: StorageUsage | undefined
	refresh: () => void
} {
	// `authenticated` is an effect dep: `api` keeps its identity when a context token lands
	const { api, authenticated } = useContextAwareApi()
	// Kept with its client, so a tenant's usage never shows under another one
	const [loaded, setLoaded] = React.useState<{ api: ApiClient; usage: StorageUsage }>()
	const [version, setVersion] = React.useState(0)
	const refresh = React.useCallback(() => setVersion((v) => v + 1), [])

	React.useEffect(
		function loadUsage() {
			if (!enabled || !api || !authenticated) return
			let cancelled = false
			;(async function () {
				try {
					const usage = await api.profile.storage()
					if (!cancelled) setLoaded({ api, usage })
				} catch (err) {
					// 403 or 404: nothing to show. Any other failure keeps the last known usage.
					const denied =
						err instanceof FetchError &&
						(err.httpStatus === 403 || err.httpStatus === 404)
					if (!cancelled && denied) setLoaded(undefined)
				}
			})()
			return () => {
				cancelled = true
			}
		},
		[api, authenticated, enabled, version]
	)

	const wasUploadingRef = React.useRef(false)
	React.useEffect(
		function refreshAfterUploads() {
			if (wasUploadingRef.current && !uploading) refresh()
			wasUploadingRef.current = uploading
		},
		[uploading, refresh]
	)

	useWsBus({ types: ['notification'] }, (msg) => {
		if ((msg.data as { kind?: unknown } | undefined)?.kind === 'system.quota') refresh()
	})

	const usage = enabled && authenticated && loaded?.api === api ? loaded?.usage : undefined
	return { usage, refresh }
}

// vim: ts=4
