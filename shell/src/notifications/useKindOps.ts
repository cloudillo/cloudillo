// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { useAuth } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'

import { useDocumentPicker } from '../components/DocumentPicker/useDocumentPicker.js'
import { useContextSwitch, useCtx } from '../context/index.js'
import type { KindOps } from './kinds.js'
import { useNotifications } from './state.js'

/** `KindOps` bound to the store, the router, the context switcher and the folder picker. */
export function useKindOps(): KindOps {
	const { t } = useTranslation()
	const navigate = useNavigate()
	const { base } = useCtx()
	// Accept goes through the home client, so the picker browses home too
	const [auth] = useAuth()
	const idTag = auth?.idTag
	const { switchTo } = useContextSwitch()
	const { pickDocument } = useDocumentPicker()
	const { accept, reject, archive } = useNotifications()

	return React.useMemo(
		() => ({
			accept,
			reject,
			archive,
			navigate: (path: string) => navigate(path),
			switchTo,
			pickFolder: async () =>
				(await pickDocument({ folderOnly: true, title: t('Choose folder'), idTag }))
					?.fileId,
			base,
			t
		}),
		[accept, reject, archive, navigate, switchTo, pickDocument, base, idTag, t]
	)
}

// vim: ts=4
