// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { type ApiClient, FetchError } from '@cloudillo/core'
import { friendlyError, type useDialog, type useToast } from '@cloudillo/react'
import type { TFunction } from 'i18next'

export interface RestoreOriginalDeps {
	confirm: ReturnType<typeof useDialog>['confirm']
	toast: Pick<ReturnType<typeof useToast>, 'success' | 'error'>
	t: TFunction
}

/** Undo an upgrade from the kept original `entryId`, asking first; resolves true once restored */
export async function restoreOriginal(
	api: ApiClient,
	entryId: string,
	{ confirm, toast, t }: RestoreOriginalDeps
): Promise<boolean> {
	const ok = await confirm(
		t('Restore original?'),
		t(
			'Changes made after the upgrade are lost. The upgraded version goes to the trash. You can upgrade the document again later.'
		),
		{ color: 'warning', confirmLabel: t('Restore original') }
	)
	if (!ok) return false

	try {
		try {
			await api.files.restoreOriginal(entryId)
		} catch (err) {
			if (!(err instanceof FetchError)) throw err
			// `force` overrides only a document in use, not a conversion in progress
			if (err.is('E-CRDT-CONVERTING')) {
				toast.error(t('The document is being converted. Try again in a moment.'))
				return false
			}
			if (!err.is('E-CRDT-INUSE')) throw err
			const force = await confirm(
				t('The document is in use'),
				t(
					'Somebody has this document open. If you continue, they are interrupted for a moment and may lose unsent changes.'
				),
				{ color: 'warning', confirmLabel: t('Restore anyway') }
			)
			if (!force) return false
			await api.files.restoreOriginal(entryId, { force: true })
		}
	} catch (err) {
		console.error('[Files] restore original failed', err)
		toast.error(friendlyError(t, err))
		return false
	}
	toast.success(t('Original restored'))
	return true
}

// vim: ts=4
