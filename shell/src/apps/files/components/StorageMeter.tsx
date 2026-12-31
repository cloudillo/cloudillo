// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { StorageUsage } from '@cloudillo/core'
import { Progress, Text } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { formatBytes } from '../../../utils.js'
import { storageLevel } from '../hooks/useStorageUsage.js'

export interface StorageMeterProps {
	usage: StorageUsage
}

/** The usage bar, the amount, and a warning when almost full. Put it in a `VBox`. */
export function StorageMeter({ usage }: StorageMeterProps) {
	const { t } = useTranslation()
	const { used, quota } = usage
	const level = storageLevel(usage)
	const amount = t('{{used}} of {{quota}}', {
		used: formatBytes(used),
		quota: formatBytes(quota)
	})

	return (
		<>
			<Progress
				value={level === 'full' ? 100 : (used / quota) * 100}
				color={level === 'full' ? 'error' : level === 'warn' ? 'warning' : undefined}
				aria-label={t('Storage')}
				aria-valuetext={amount}
			/>
			<Text size="sm" color="secondary">
				{amount}
			</Text>
			{level !== 'ok' && (
				<Text size="sm" color={level === 'full' ? 'error' : 'warning'}>
					{level === 'full' ? t('Storage is full') : t('Storage is almost full')}
				</Text>
			)}
		</>
	)
}

// vim: ts=4
