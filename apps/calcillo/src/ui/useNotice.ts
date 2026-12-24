// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { useToast } from '@cloudillo/react'
import { useTranslation } from 'react-i18next'

import type { CommitResult } from '../session/session'

/** Shows the warning or information alert of a value that was stored nevertheless */
export function useNotice(): (notice: CommitResult['notice']) => void {
	const toast = useToast()
	const { t } = useTranslation()
	return (notice) => {
		if (!notice) return
		const text = notice.verbatim ? notice.message : t(notice.message)
		if (notice.style === 'warning') toast.warning(text)
		else toast.info(text)
	}
}

// vim: ts=4
