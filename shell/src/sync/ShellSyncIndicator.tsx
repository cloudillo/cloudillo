// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { SyncSource } from '@cloudillo/core'
import {
	Button,
	List,
	ListItem,
	SyncIndicator,
	Text,
	useAuth,
	useDialog,
	useSyncIndicator,
	useToast,
	VBox
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { resolveAppId } from '../app-name.js'
import type { DirtyDocSummary } from '../auth/wipe-local-data.js'
import { useCtx } from '../context/index.js'
import { discardUnsynced } from '../message-bus/handlers/crdt.js'
import { appPath } from '../routes.js'
import { useAppConfig } from '../utils.js'
import { useShellSyncState } from './state.js'

/** The shell's link to the server and the documents with unsynced edits. Nothing for a guest. */
export function ShellSyncIndicator() {
	const [auth] = useAuth()
	return auth?.idTag ? <Indicator /> : null
}

function Indicator() {
	const { t } = useTranslation()
	const { base } = useCtx()
	const [appConfig] = useAppConfig()
	const { connected, dirtyDocs } = useShellSyncState()
	const dialog = useDialog()
	const toast = useToast()
	const count = dirtyDocs.length

	// The document bars' hook, for the same delays and texts. The edits are in the local cache, so
	// they are safe on this device.
	const pending = count > 0
	const source = React.useMemo<SyncSource>(() => {
		const state = { connected, pending, safeOnDevice: true }
		return { getSyncState: () => state, onSyncChange: () => () => {} }
	}, [connected, pending])
	const info = useSyncIndicator(source)
	if (!info) return null

	// Here, not in the popover: that may be gone when the dialog is answered
	async function handleDiscard({ docId, name }: DirtyDocSummary) {
		const ok = await dialog.confirm(
			t('Discard unsynced changes?'),
			t(
				'The changes in “{{name}}” that exist only on this device will be lost. This cannot be undone.',
				{ name }
			),
			{ color: 'error', confirmLabel: t('Discard') }
		)
		if (!ok) return
		try {
			if ((await discardUnsynced(docId)) === 'open') {
				toast.error(t('This document is open. Close it first, then try again.'))
			}
		} catch (err) {
			console.error('[Sync] Discarding unsynced changes failed', err)
			toast.error(t('Could not discard the changes'))
		}
	}

	// With the link up nothing is being saved: a document syncs only when opened
	const trouble = info.state === 'offline' || info.state === 'reconnecting'
	const text = trouble
		? info.text
		: pending
			? t('{{count}} unsynced documents', { count })
			: undefined

	return (
		<SyncIndicator state={trouble ? info.state : pending ? 'unsynced' : 'synced'} text={text}>
			{pending ? (
				<VBox gap={1}>
					<strong>{text}</strong>
					<Text>
						{t(
							'Changes in these documents are saved on this device only. Open a document to sync it, or discard its changes.'
						)}
					</Text>
					<List>
						{dirtyDocs.map((doc) => {
							const { docId, name, contentType } = doc
							const appId =
								(contentType && resolveAppId(contentType, appConfig?.mime ?? {})) ||
								doc.appId
							return (
								<ListItem
									key={docId}
									title={name}
									href={appId ? appPath(base, appId, docId) : undefined}
									trailing={
										<Button
											variant="ghost"
											size="sm"
											aria-label={t('Discard changes in “{{name}}”', {
												name
											})}
											onClick={() => handleDiscard(doc)}
										>
											{t('Discard')}
										</Button>
									}
								/>
							)
						})}
					</List>
				</VBox>
			) : undefined}
		</SyncIndicator>
	)
}

// vim: ts=4
