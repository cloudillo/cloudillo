// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { useTaskDoneToast } from './useTaskDoneToast.js'

interface GcDoneData {
	ok?: boolean
	skipped?: boolean
	filesDeleted?: number
	blobsDeleted?: number
	scratchDeleted?: number
}

/**
 * Toast the outcome of an admin-triggered garbage collection.
 *
 * Global like `useDbMaintenanceNotifications`: the sweep can outlast the admin's
 * visit to the Site Admin page. Call once, in Layout.
 */
export function useGcNotifications() {
	useTaskDoneToast<GcDoneData>('gcDone', (data, t) => {
		if (!data.ok) {
			return {
				variant: 'error',
				title: t('Garbage collection failed'),
				message: t('The garbage collection could not be completed.'),
				duration: 8000
			}
		}
		if (data.skipped) {
			return {
				variant: 'info',
				title: t('Garbage collection already running'),
				message: t('Another garbage collection is in progress; this run was skipped.')
			}
		}
		return {
			variant: 'success',
			title: t('Garbage collection finished'),
			message: t('Deleted {{files}} files, {{blobs}} blobs and {{scratch}} scratch files.', {
				files: data.filesDeleted ?? 0,
				blobs: data.blobsDeleted ?? 0,
				scratch: data.scratchDeleted ?? 0
			})
		}
	})
}

// vim: ts=4
