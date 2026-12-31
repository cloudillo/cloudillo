// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { useAuth, useDialog } from '@cloudillo/react'
import { useStore } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useBlocker } from 'react-router-dom'

import { documentTitleAtom } from '../title.js'

/**
 * Asks before the shell navigates away from a document whose edits exist only in memory. Closing
 * the tab is guarded in `apps/index.tsx`. Mount it once, in a data router: that allows one blocker.
 */
export function LeaveGuard() {
	const { t } = useTranslation()
	const { ask } = useDialog()
	const store = useStore()
	const [auth] = useAuth()
	// Signing out must not be blocked: the local data is wiped by then, and the redirect may come
	// from any route guard. This has to be mounted before `Layout`, so that the blocker is updated
	// ahead of a redirect in the same commit.
	// After a sign-out, a guest document opened in the same page load is not guarded on in-shell
	// navigation (closing the tab still is); reset the ref on such an open if it matters.
	const wasSignedIn = React.useRef(false)
	if (auth?.idTag) wasSignedIn.current = true
	const signedOut = wasSignedIn.current && !auth?.idTag
	// The flag is read here, not in render: a closing document clears it in the commit whose
	// effects may already redirect
	const blocker = useBlocker(
		({ currentLocation, nextLocation }) =>
			!!store.get(documentTitleAtom).dirty &&
			!signedOut &&
			currentLocation.pathname !== nextLocation.pathname
	)

	React.useEffect(() => {
		if (blocker.state !== 'blocked') return
		// A second navigation while the dialog is open replaces both the blocker and the dialog;
		// the answer to the first must then not touch the blocker
		let current = true
		void ask(
			t("Changes in this document aren't saved yet"),
			t('If you leave now, they may be lost.'),
			{ confirmLabel: t('Leave anyway'), cancelLabel: t('Stay'), color: 'error' }
		).then((leave) => {
			if (!current) return
			if (leave) blocker.proceed()
			else blocker.reset()
		})
		return () => {
			current = false
		}
	}, [blocker])

	return null
}

// vim: ts=4
