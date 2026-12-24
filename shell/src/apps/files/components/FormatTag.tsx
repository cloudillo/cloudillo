// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { Icon, Text, Tooltip } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { IcKeptOriginal, IcOldFormat } from '../../../icons.js'

/** Status icon for the format a document is in: `Old format` below what its node writes,
 *  `Original` when kept by an upgrade. The tooltip names and explains it. */
export function FormatTag({ kept }: { kept?: boolean }) {
	const { t } = useTranslation()
	const label = kept ? t('Original') : t('Old format')
	return (
		<Tooltip
			content={
				<>
					<Text weight="bold">{label}</Text>
					<br />
					{kept
						? t(
								'This is a document as it was before its upgrade. It can only be read; restore it to undo the upgrade.'
							)
						: t(
								'This document uses an old format. It is upgraded when someone who can edit it opens it.'
							)}
				</>
			}
		>
			{/* Focusable, so the explanation is reachable by keyboard */}
			<Icon
				as={kept ? IcKeptOriginal : IcOldFormat}
				color={kept ? undefined : 'warning'}
				label={label}
				className="files-format-icon"
				tabIndex={0}
			/>
		</Tooltip>
	)
}

// vim: ts=4
