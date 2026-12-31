// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { StorageUsage } from '@cloudillo/core'
import { Alert, Button } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { useCtx } from '../../../context/index.js'
import { settingsPath } from '../../../routes.js'
import { storageLevel } from '../hooks/useStorageUsage.js'
import { STORAGE_NOTICE_PREFIX } from '../storage-notice-key.js'

function readDismissed(idTag: string): boolean {
	try {
		return localStorage.getItem(STORAGE_NOTICE_PREFIX + idTag) !== null
	} catch {
		return false
	}
}

function writeDismissed(idTag: string, dismissed: boolean) {
	try {
		if (dismissed) localStorage.setItem(STORAGE_NOTICE_PREFIX + idTag, '1')
		else localStorage.removeItem(STORAGE_NOTICE_PREFIX + idTag)
	} catch {
		// No storage: the notice comes back on the next visit
	}
}

export interface StorageNoticeProps {
	/** The tenant whose usage this is. Use it as `key` too: the dismissal is per tenant. */
	idTag: string
	usage: StorageUsage
}

/** Banner in Files from 90% usage. Render it at every level: below 90% it forgets the dismissal. */
export function StorageNotice({ idTag, usage }: StorageNoticeProps) {
	const { t } = useTranslation()
	const base = useCtx().base
	const level = storageLevel(usage)
	const [dismissed, setDismissed] = React.useState(() => readDismissed(idTag))

	React.useEffect(
		function forgetDismissal() {
			if (level !== 'ok') return
			writeDismissed(idTag, false)
			setDismissed(false)
		},
		[idTag, level]
	)

	if (level === 'ok' || (level === 'warn' && dismissed)) return null

	return (
		<Alert
			compact
			color={level === 'full' ? 'error' : 'warning'}
			actions={
				usage.breakdown && (
					<Button size="sm" href={settingsPath(base, 'files')}>
						{t('Show storage')}
					</Button>
				)
			}
			onDismiss={
				level === 'full'
					? undefined
					: () => {
							writeDismissed(idTag, true)
							setDismissed(true)
						}
			}
		>
			{level === 'full'
				? t(
						"Storage is full. You can keep editing documents, but you can't upload files or create new ones."
					)
				: t('Storage is almost full')}
			{!usage.breakdown && <> {t('Ask a community leader to free up space.')}</>}
		</Alert>
	)
}

// vim: ts=4
