// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The URL and load state of a stored image, for a canvas renderer — shared by ideallo's
 * and prezillo's `ImageRenderer`, which draw different SVG around the same state.
 */

import { getFileUrl, getImageVariantForDisplaySize } from '@cloudillo/core'
import * as React from 'react'

export type FileImageState = 'loading' | 'loaded' | 'error'

/**
 * The largest loaded rendition of each file, so that a new mount starts with a picture. Only for the
 * token in its URL: with another one the URL may have expired, or belong to another login.
 *
 * Unbounded, one short entry per image; use an LRU if that ever matters.
 */
const loadedRenditions = new Map<string, { url: string; size: number; token: string | undefined }>()

const knownRendition = (fileKey: string, token: string | undefined) => {
	const known = loadedRenditions.get(fileKey)
	return known?.token === token ? known : undefined
}

/**
 * `url` is a rendition that can be painted: the last loaded one stays until the wanted one has
 * loaded, and also if that fails.
 *
 * @param displayWidth - Already scaled by the canvas zoom; the hook is scale-agnostic.
 * @param displayHeight - Likewise.
 */
export function useFileImage(
	ownerTag: string | undefined,
	fileId: string,
	displayWidth: number,
	displayHeight: number,
	token?: string
): { url: string | undefined; state: FileImageState } {
	// Of the wanted rendition, not of the returned one
	const [loadState, setLoadState] = React.useState<FileImageState>('loading')
	// Which *file* is on screen, as opposed to which rendition of it.
	const fileKey = `${ownerTag ?? ''}|${fileId}`
	const [painted, setPainted] = React.useState(() => {
		const known = knownRendition(fileKey, token)
		return known && { fileKey, url: known.url }
	})

	const variant = React.useMemo(
		() => getImageVariantForDisplaySize(displayWidth, displayHeight),
		[displayWidth, displayHeight]
	)

	// The token in `url` is pinned while the same rendition is on screen: a rotation alone would
	// hand the <image> a fresh, uncached href and refetch every image on the canvas. Re-pin when
	// the rendition changes, when there was no token yet, or to retry a failed load.
	const renditionKey = `${ownerTag ?? ''}|${fileId}|${variant}`
	const [pinned, setPinned] = React.useState({ key: renditionKey, token })
	if (
		pinned.key !== renditionKey ||
		(pinned.token !== token && (pinned.token === undefined || loadState === 'error'))
	) {
		setPinned({ key: renditionKey, token })
	}
	const pinnedToken = pinned.token

	// No owner tag, no URL. A root-relative `/api/files/…` would now resolve against
	// `cl-o.<home idTag>` — a live API on the *viewer's* node, where a node-local fileId
	// can name an unrelated file of theirs. Better a visible error box.
	const wanted = React.useMemo(
		() =>
			ownerTag
				? getFileUrl(
						ownerTag,
						fileId,
						variant,
						pinnedToken ? { token: pinnedToken } : undefined
					)
				: undefined,
		[fileId, ownerTag, pinnedToken, variant]
	)

	const lastFileKey = React.useRef<string | undefined>(undefined)

	// ponytail: the probe and the SVG <image> are two requests for one URL. They share a
	// cache entry, so the second is a hit; if they ever diverged, a probe success with an
	// element failure would paint a blank at opacity 1. Upgrade path: go back to element
	// events plus a per-URL identity token compared inside the handler.
	React.useLayoutEffect(() => {
		const sameFile = lastFileKey.current === fileKey
		lastFileKey.current = fileKey
		if (!wanted) {
			setLoadState('error')
			return
		}
		// The probe IS the load signal. An SVG <image> does not reliably fire onLoad for an
		// already-cached href, and a load event on the shared element cannot be told apart
		// from one for the href it just replaced — both requests hit the same cache entry.
		let live = true
		const loaded = () => {
			const size = Math.max(displayWidth, displayHeight)
			const known = knownRendition(fileKey, pinnedToken)
			if (!known || known.size <= size) {
				loadedRenditions.set(fileKey, { url: wanted, size, token: pinnedToken })
			}
			setPainted({ fileKey, url: wanted })
			setLoadState('loaded')
		}
		const img = new Image()
		img.onload = () => {
			if (live) loaded()
		}
		img.onerror = () => {
			if (live) setLoadState('error')
		}
		img.src = wanted
		if (img.complete && img.naturalWidth > 0) loaded()
		else if (!sameFile) setLoadState('loading')
		return () => {
			live = false
			img.onload = null
			img.onerror = null
		}
	}, [wanted, fileKey])

	if (!wanted) return { url: undefined, state: 'error' }
	const paintable =
		painted?.fileKey === fileKey ? painted.url : knownRendition(fileKey, token)?.url
	return paintable ? { url: paintable, state: 'loaded' } : { url: wanted, state: loadState }
}

// vim: ts=4
