// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { useTaskDoneToast } from './useTaskDoneToast.js'

interface ProfileResyncDoneData {
	ok?: boolean
	refreshed?: number
	notModified?: number
	errors?: number
}

/**
 * Toast the outcome of a leader-triggered profile re-sync.
 *
 * Global like `useSearchReindexNotifications`: the re-sync fetches every related
 * profile and the user will have navigated away before it lands. Call once, in Layout.
 */
export function useProfileResyncNotifications() {
	useTaskDoneToast<ProfileResyncDoneData>('profileResyncDone', (data, t) => {
		if (!data.ok) {
			return {
				variant: 'error',
				title: t('Profile re-sync failed'),
				message: t('The profile list could not be read.'),
				duration: 8000
			}
		}
		return {
			variant: data.errors ? 'warning' : 'success',
			title: t('Profiles re-synced'),
			message: t('{{refreshed}} updated, {{unchanged}} unchanged, {{failed}} failed', {
				refreshed: data.refreshed ?? 0,
				unchanged: data.notModified ?? 0,
				failed: data.errors ?? 0
			})
		}
	})
}

// vim: ts=4
