// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { useTaskDoneToast } from './useTaskDoneToast.js'

interface ReindexDoneData {
	ok?: boolean
	willRetry?: boolean
	files?: number
	documents?: number
	profiles?: number
	actions?: number
}

/**
 * Toast the outcome of a user-triggered search index rebuild.
 *
 * Global rather than local to the settings page: a sweep takes minutes and the user
 * will have navigated away long before it lands. Call once, in Layout.
 */
export function useSearchReindexNotifications() {
	useTaskDoneToast<ReindexDoneData>('searchReindexDone', (data, t) => {
		if (data.ok) {
			const count =
				(data.files ?? 0) +
				(data.documents ?? 0) +
				(data.profiles ?? 0) +
				(data.actions ?? 0)
			return {
				variant: 'success',
				title: t('Search index rebuilt'),
				message: t('{{count}} items re-indexed', { count })
			}
		}
		return {
			variant: 'error',
			title: t('Search index rebuild failed'),
			message: data.willRetry
				? t('It will be retried automatically in the background.')
				: t('The rebuild could not be completed.'),
			duration: 8000
		}
	})
}

// vim: ts=4
