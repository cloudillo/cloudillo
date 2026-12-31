// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient } from '@cloudillo/core'
import { friendlyError, type useDialog, type useToast } from '@cloudillo/react'
import type { TFunction } from 'i18next'

export interface EmptyTrashDeps {
	confirm: ReturnType<typeof useDialog>['confirm']
	toast: Pick<ReturnType<typeof useToast>, 'error'>
	t: TFunction
}

/**
 * Empties the trash, asking first. Resolves false only when cancelled: after a failure some files
 * may be gone already, so the caller has to refresh then too.
 */
export async function emptyTrash(
	api: ApiClient,
	{ confirm, toast, t }: EmptyTrashDeps
): Promise<boolean> {
	const ok = await confirm(
		t('Empty trash'),
		t(
			'Are you sure you want to permanently delete all files in trash? This action cannot be undone.'
		),
		{ color: 'error', confirmLabel: t('Empty trash') }
	)
	if (!ok) return false

	try {
		await api.trash.empty()
	} catch (err) {
		console.error('[Files] empty trash failed', err)
		toast.error(friendlyError(t, err))
	}
	return true
}

// vim: ts=4
