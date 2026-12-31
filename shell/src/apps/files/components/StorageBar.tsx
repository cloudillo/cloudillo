// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { StorageUsage } from '@cloudillo/core'
import { Link, Text, VBox } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { useCtx } from '../../../context/index.js'
import { settingsPath } from '../../../routes.js'
import { StorageMeter } from './StorageMeter.js'

export interface StorageBarProps {
	usage: StorageUsage
}

/** Storage usage at the bottom of the Files sidebar. */
export function StorageBar({ usage }: StorageBarProps) {
	const { t } = useTranslation()
	const base = useCtx().base

	return (
		<VBox gap={1}>
			{/* Only those who get a breakdown have a Storage panel to open */}
			{usage.breakdown ? (
				<Link href={settingsPath(base, 'files')}>{t('Storage')}</Link>
			) : (
				<Text>{t('Storage')}</Text>
			)}
			<StorageMeter usage={usage} />
		</VBox>
	)
}

// vim: ts=4
