// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient } from '@cloudillo/core'

type DraftApi = { actions: Pick<ApiClient['actions'], 'get' | 'cancel' | 'delete'> }

/**
 * Deletes a draft or a scheduled post. The backend's delete answers 204 but removes nothing
 * unless the row is a plain draft: a scheduled post is unscheduled first, a published one throws.
 * Status is read fresh: the caller's may be stale, and a retry may follow a lone cancel.
 */
export async function deleteDraft(api: DraftApi, id: string): Promise<void> {
	const { status } = await api.actions.get(id)
	if (status === 'scheduled') await api.actions.cancel(id)
	else if (status !== 'draft') throw new Error(`Not a draft any more: ${id} (${status})`)
	await api.actions.delete(id)
}

// vim: ts=4
