// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { formatFileSize, isLiveDoc } from '@cloudillo/core'
import { Text, VisuallyHidden } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type { File } from '../types.js'

/** The size of a file. That of a live document is approximate, which is explained on hover and to
 *  screen readers. Renders nothing if the size is not known. */
export function FileSize({ file, className }: { file: File; className?: string }) {
	const { t } = useTranslation()
	const label = formatFileSize(file)
	if (!label) return null
	const note = isLiveDoc(file) ? t('Approximate, updated after editing') : undefined
	return (
		<Text className={className} title={note}>
			{label}
			{note && <VisuallyHidden> {note}</VisuallyHidden>}
		</Text>
	)
}

// vim: ts=4
