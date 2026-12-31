// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { Button, List, ListItem, Panel, useDialog, useToast, VBox } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { StorageMeter } from '../apps/files/components/StorageMeter.js'
import { emptyTrash } from '../apps/files/empty-trash.js'
import { useStorageUsage } from '../apps/files/hooks/useStorageUsage.js'
import { useContextAwareApi } from '../context/index.js'
import { formatBytes } from '../utils.js'

/** Storage use of the current context; renders nothing unless the server sends a breakdown. */
export function StoragePanel() {
	const { t } = useTranslation()
	const { api } = useContextAwareApi()
	const dialog = useDialog()
	const toast = useToast()
	const { usage, refresh } = useStorageUsage(true)
	const [busy, setBusy] = React.useState(false)

	if (!usage?.breakdown) return null

	const { breakdown } = usage

	async function handleEmptyTrash() {
		if (!api) return
		setBusy(true)
		try {
			if (await emptyTrash(api, { confirm: dialog.confirm, toast, t })) refresh()
		} finally {
			setBusy(false)
		}
	}

	return (
		<Panel
			title={t('Storage')}
			description={t("A shared document counts toward its owner's storage only.")}
		>
			<VBox gap={1}>
				<StorageMeter usage={usage} />
			</VBox>
			<List variant="divided">
				<ListItem title={t('Files')} meta={formatBytes(breakdown.files)} />
				<ListItem title={t('Live documents')} meta={formatBytes(breakdown.documents)} />
				<ListItem title={t('Old versions')} meta={formatBytes(breakdown.versions)} />
				<ListItem
					title={t('Trash')}
					meta={formatBytes(breakdown.trash)}
					trailing={
						<Button variant="soft" size="sm" disabled={busy} onClick={handleEmptyTrash}>
							{t('Empty trash')}
						</Button>
					}
				/>
			</List>
		</Panel>
	)
}

// vim: ts=4
