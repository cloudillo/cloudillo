// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { roomTitleHint } from '@cloudillo/react'
import { atom } from 'jotai'
import { atomWithStorage } from 'jotai/utils'

import type { DisplayMode } from './components/index.js'
import type { ViewMode } from './types.js'

export interface NavigationEntry {
	parentId: string | null
	remoteOwner: string | null
	shareRoot: string | null
	/** Bare room name; absent/null = main room */
	room?: string | null
	view?: ViewMode
	/** Filter params as a query string (`useFilesFilters` keys); absent = none */
	filters?: string
}

/** A room root's label: `~name[ · Title]` (title only when distinct), or the context's name for
 *  the main room */
export function roomLabel(room: string | null | undefined, contextName: string, title?: string) {
	const hint = room && title && roomTitleHint({ name: room, title })
	return room ? `~${room}${hint ? ` · ${hint}` : ''}` : contextName
}

/** The Files query string for a location; `remoteOwner`/`shareRoot` only count inside a folder.
 *  `filters` passes filter params through; omitted, the location opens unfiltered. */
export function navSearch(entry: Partial<NavigationEntry>): string {
	const params = new URLSearchParams()
	if (entry.room) params.set('room', entry.room)
	if (entry.view && entry.view !== 'browse') params.set('view', entry.view)
	if (entry.parentId) {
		params.set('parentId', entry.parentId)
		if (entry.remoteOwner) {
			params.set('remoteOwner', entry.remoteOwner)
			if (entry.shareRoot) params.set('shareRoot', entry.shareRoot)
		}
	}
	new URLSearchParams(entry.filters).forEach((value, key) => {
		params.set(key, value)
	})
	return params.toString()
}

export const fileNavStackAtom = atom<NavigationEntry[]>([])

/** Last Files URL seen (pathname + search), so a doc's Close can return to it. */
export const lastFilesUrlAtom = atom({ pathname: '', search: '' })

/** The file last opened from Files (and the Files query it was opened at), so returning
 *  there reselects it. */
export const lastOpenedFileAtom = atom<{ search: string; entryId: string; key: string } | null>(
	null
)

export const displayModeAtom = atomWithStorage<DisplayMode>('cloudillo:files-display-mode', 'list')

export type FilesSortField = 'name' | 'modified' | 'created' | 'size'
export interface FilesSort {
	field: FilesSortField
	dir: 'asc' | 'desc'
}
/** Per-user list sort; the Recent finder overrides it with `recent`/`desc` */
export const sortAtom = atomWithStorage<FilesSort>('cloudillo:files-sort', {
	field: 'name',
	dir: 'asc'
})

/** Sorting by `field`: the same field flips the direction, a new one starts at its default
 *  (names A→Z, dates and sizes newest/largest first) */
export function nextSort(sort: FilesSort, field: FilesSortField): FilesSort {
	if (sort.field === field) return { field, dir: sort.dir === 'asc' ? 'desc' : 'asc' }
	return { field, dir: field === 'name' ? 'asc' : 'desc' }
}

// vim: ts=4
