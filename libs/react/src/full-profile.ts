// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The full public profile (`GET /api/me/full`) a profile card shows: cover, About,
 * partners. Fetched anonymously from the profile's own node — never with a token, so
 * the node itself drops every `extra` section that is not public.
 */

import { fetchRemoteFullProfile, type ProfileKeys } from '@cloudillo/core'
import * as React from 'react'

// lower-cased idTag -> the answer; `null` after an idTag mismatch. A failed fetch is dropped,
// so the next open retries.
// Never expires within a page load; add a TTL/invalidate when cards must see edits live.
const cache = new Map<string, Promise<ProfileKeys | null>>()

function fetchFullProfile(idTag: string): Promise<ProfileKeys | null> {
	const key = idTag.toLowerCase()
	let entry = cache.get(key)
	if (!entry) {
		entry = fetchRemoteFullProfile(idTag).then(
			(profile) => {
				if (profile.idTag.toLowerCase() === key) return profile
				console.warn(
					'[profiles] full profile answered for another idTag',
					idTag,
					profile.idTag
				)
				return null
			},
			(err) => {
				console.warn('[profiles] full profile fetch failed', idTag, err)
				cache.delete(key)
				return null
			}
		)
		cache.set(key, entry)
	}
	return entry
}

/** `undefined` while loading (or without an idTag), `null` after a failure. */
export function useFullProfile(idTag: string | undefined): ProfileKeys | null | undefined {
	const [result, setResult] = React.useState<{ idTag: string; profile: ProfileKeys | null }>()

	React.useEffect(() => {
		if (!idTag) return
		let cancelled = false
		fetchFullProfile(idTag).then((profile) => {
			if (!cancelled) setResult({ idTag, profile })
		})
		return () => {
			cancelled = true
		}
	}, [idTag])

	return idTag && result?.idTag === idTag ? result.profile : undefined
}

/** `extra.about` (markdown) as one line of plain text, for a CSS-clamped excerpt. */
export function aboutExcerpt(extra?: Record<string, string>): string | undefined {
	const md = extra?.about
	if (!md) return undefined
	const text = md
		.replace(/!\[[^\]]*\]\([^)]*\)/g, '') // images
		.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // links -> their text
		.replace(/`+([^`]*)`+/g, '$1') // inline code
		.replace(/^[ \t]*(?:>[ \t]?)*(?:#{1,6}[ \t]+|[-*+][ \t]+|\d+[.)][ \t]+)?/gm, '') // quotes, headings, list markers
		.replace(/[*_~]+/g, '') // emphasis
		.replace(/\s+/g, ' ')
		.trim()
	return text || undefined
}

// vim: ts=4
