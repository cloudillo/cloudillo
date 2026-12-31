// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { useStore } from 'jotai'
import * as React from 'react'

import { documentTitleAtom } from '../title.js'
import {
	type DirtyDocSummary,
	hasNewDirtyDocs,
	listDirtyDocs,
	withOpenDoc
} from './wipe-local-data.js'

/**
 * The state of `LogoutDialog`. `signOut` deletes the local data, so it runs only after the user has
 * confirmed every document that holds unsynced edits.
 */
export function useLogoutDialog(signOut: (everywhere: boolean) => Promise<void>) {
	const store = useStore()
	const [open, setOpen] = React.useState(false)
	const [dirtyDocs, setDirtyDocs] = React.useState<DirtyDocSummary[]>([])
	const [busy, setBusy] = React.useState(false)
	// A second click may come before the state is rendered
	const busyRef = React.useRef(false)

	async function readDirtyDocs() {
		const dirty = await listDirtyDocs().catch((err) => {
			console.error('[Logout] failed to list dirty docs:', err)
			return [] as DirtyDocSummary[]
		})
		return withOpenDoc(dirty, store.get(documentTitleAtom))
	}

	async function request() {
		setDirtyDocs(await readDirtyDocs())
		setOpen(true)
	}

	async function confirm(everywhere: boolean) {
		if (busyRef.current) return
		busyRef.current = true
		setBusy(true)
		try {
			// Edits may have become unsynced while the dialog was open: it then asks again
			const dirty = await readDirtyDocs()
			if (hasNewDirtyDocs(dirtyDocs, dirty)) {
				setDirtyDocs(dirty)
				return
			}
			setOpen(false)
			await signOut(everywhere)
		} finally {
			busyRef.current = false
			setBusy(false)
		}
	}

	return { open, dirtyDocs, busy, request, cancel: () => setOpen(false), confirm }
}

// vim: ts=4
