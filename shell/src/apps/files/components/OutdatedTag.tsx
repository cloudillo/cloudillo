// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { Tag, Tooltip } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

/** Marks a document in a format below the one its node writes */
export function OutdatedTag() {
	const { t } = useTranslation()
	return (
		<Tooltip
			content={t(
				'This document uses an old format. It is upgraded when someone who can edit it opens it.'
			)}
		>
			{/* Focusable, so the explanation is reachable by keyboard */}
			<Tag size="sm" tabIndex={0}>
				{t('Old format')}
			</Tag>
		</Tooltip>
	)
}

// vim: ts=4
