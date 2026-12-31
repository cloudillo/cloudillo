// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * What a real pointer produces: jsdom's constructed events are `isTrusted === false`, and
 * even `el.click()` is. The flag is a non-configurable own getter over the event's internal
 * impl object, so it cannot be redefined — it has to be flipped on the impl itself.
 */
export function trustedClick(target: Element) {
	const evt = new MouseEvent('click', { bubbles: true, cancelable: true })
	// `dispatchEvent()` stamps isTrusted=false per spec, so the flag has to be flipped back
	// mid-flight: `window` is the first hop of the capture path, ahead of the `document`
	// listener under test.
	const forge = (e: Event) => {
		const implSym = Object.getOwnPropertySymbols(e).find((s) => String(s) === 'Symbol(impl)')
		if (!implSym) throw new Error('jsdom event impl not found')
		;(e as unknown as Record<symbol, { isTrusted: boolean }>)[implSym].isTrusted = true
	}
	window.addEventListener('click', forge, true)
	try {
		target.dispatchEvent(evt)
	} finally {
		window.removeEventListener('click', forge, true)
	}
}

/** The real `@cloudillo/core` submodules the jsdom mocks build on; spread first, override after. */
export async function coreSubmodules() {
	return {
		...(await import('../../../core/lib/close-codes.js')),
		...(await import('../../../core/lib/format.js')),
		...(await import('../../../core/lib/urls.js')),
		...(await import('../../../core/lib/utils.js')),
		...(await import('../../../core/lib/api-registry.js')),
		...(await import('../../../core/lib/file-utils.js')),
		...(await import('../../../core/lib/presence.js')),
		...(await import('../../../core/lib/sync-state.js')),
		...(await import('../../../core/lib/unsaved-guard.js')),
		...(await import('../../../core/lib/app-visuals.js')),
		decodeBadges: (await import('../../../core/lib/api-types.js')).decodeBadges,
		decodePartners: (await import('../../../core/lib/api-types.js')).decodePartners,
		// A profile card's full profile: never answers, so the card stays on the cached one
		fetchRemoteFullProfile: () => new Promise(() => {})
	}
}

// vim: ts=4
