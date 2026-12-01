// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { formatBytes } from '../utils.js'
import { useTaskDoneToast } from './useTaskDoneToast.js'

interface DbMaintenanceDoneData {
	ok?: boolean
	vacuumed?: boolean
	pageSize?: number
	pageCount?: number
	freelistCount?: number
}

/**
 * Toast the outcome of an admin-triggered database optimization.
 *
 * Global rather than local to the settings page, like `useSearchReindexNotifications`:
 * the sweep takes minutes and the admin will have navigated away long before it lands.
 * Call once, in Layout.
 */
export function useDbMaintenanceNotifications() {
	useTaskDoneToast<DbMaintenanceDoneData>('dbMaintenanceDone', (data, t) => {
		if (!data.ok) {
			return {
				variant: 'error',
				title: t('Database optimization failed'),
				message: t('The optimization could not be completed.'),
				duration: 8000
			}
		}
		const size = (data.pageSize ?? 0) * (data.pageCount ?? 0)
		return {
			variant: 'success',
			title: t('Database optimized'),
			message: data.vacuumed
				? t('The database was rewritten and is now {{size}}.', {
						size: formatBytes(size)
					})
				: t(
						'Search index compacted; the file had too little free space to be worth rewriting.'
					)
		}
	})
}

// vim: ts=4
