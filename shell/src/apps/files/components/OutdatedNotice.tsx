// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient, DocSchemas } from '@cloudillo/core'
import {
	Alert,
	Button,
	friendlyError,
	Progress,
	Text,
	useApi,
	useAuth,
	useToast,
	VBox
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { type MigrateResult, runMigrations } from '../../../doc-schema/migrate-runner.js'
import { convertFileView } from '../file-view.js'
import type { File } from '../types.js'
import { canWrite, resolveAccessLevel } from '../utils.js'

export interface OutdatedNoticeProps {
	/** Client of `host`, null while it is not ready */
	api: ApiClient | null
	/** The node whose documents are listed. Mount with `key={host}`: a run belongs to one node. */
	host: string
	/** What `host` supports; undefined while loading, or when it cannot tell */
	hostSchemas: DocSchemas | undefined
	/** Roles held on `host` */
	roles: string[]
	/** The list shows only outdated documents */
	showing: boolean
	onShow: (show: boolean) => void
	/** Documents were upgraded: the list is stale */
	onUpgraded: () => void
}

/** "N documents use an old format", with the mass upgrade. Only for those who can upgrade. */
export function OutdatedNotice({
	api,
	host,
	hostSchemas,
	roles,
	showing,
	onShow,
	onUpgraded
}: OutdatedNoticeProps) {
	const { t } = useTranslation()
	const toast = useToast()
	const [auth] = useAuth()
	const { api: homeApi } = useApi()
	const homeIdTag = homeApi?.idTag
	const [found, setFound] = React.useState<{ files: File[]; more: boolean }>()
	const [countVersion, setCountVersion] = React.useState(0)
	const [handled, setHandled] = React.useState<number>()
	const [cancelling, setCancelling] = React.useState(false)
	const [result, setResult] = React.useState<MigrateResult>()

	// Progress is component state, so leaving Files cancels the run; a rerun resumes
	// from the server's list. Move it to an atom if runs get long enough to matter.
	const runRef = React.useRef<AbortController | undefined>(undefined)
	React.useEffect(() => () => runRef.current?.abort(), [])

	const ready = !!api
	React.useEffect(
		function countOutdated() {
			// A node without the endpoint also ignores `outdated` and would list every file
			if (!api || !hostSchemas) return
			let live = true
			;(async () => {
				const { data, meta } = await api.files.listPaginated({ outdated: true, limit: 100 })
				if (live) setFound({ files: data.map(convertFileView), more: !!meta.next })
			})().catch((err) => console.warn('[Files] outdated count failed', err))
			return () => {
				live = false
			}
		},
		// `ready`, not `api`: a renewed token is no reason to count again
		[host, hostSchemas, ready, countVersion]
	)

	async function upgradeAll() {
		if (!api || !homeIdTag || !hostSchemas || runRef.current) return
		const run = new AbortController()
		runRef.current = run
		setHandled(0)
		try {
			const res = await runMigrations({
				api,
				contextIdTag: host,
				homeIdTag,
				hostSchemas,
				authIdTag: auth?.idTag,
				scopeRoles: roles,
				signal: run.signal,
				onProgress: setHandled
			})
			const { done, failed, skipped, undecided, untrusted, listError } = res
			const notDone = [failed, skipped, undecided, untrusted].flat().length
			if (listError) {
				// Nothing to report about: show it as the failure it is
				if (!(done + notDone)) throw listError
				console.error('[Files] upgrade list could not be read to the end', listError)
			}
			setResult(res)
			if (done > 0) onUpgraded()
		} catch (err) {
			console.error('[Files] document upgrade failed', err)
			toast.error(friendlyError(t, err))
			setCountVersion((v) => v + 1)
		} finally {
			runRef.current = undefined
			setHandled(undefined)
			setCancelling(false)
		}
	}

	if (handled !== undefined) {
		const total = Math.max(found?.files.length ?? 0, handled)
		return (
			<Alert
				compact
				actions={
					<Button
						size="sm"
						disabled={cancelling}
						onClick={() => {
							setCancelling(true)
							runRef.current?.abort()
						}}
					>
						{t('Cancel')}
					</Button>
				}
			>
				<VBox gap={1}>
					<Text>
						{cancelling
							? t('Finishing the documents in progress…')
							: t('Upgrading documents: {{done}} of {{total}}', {
									done: handled,
									total: found?.more ? `${total}+` : total
								})}
					</Text>
					{found?.more ? (
						<Progress indeterminate aria-label={t('Upgrading documents')} />
					) : (
						<Progress
							value={total ? (handled / total) * 100 : 0}
							aria-label={t('Upgrading documents')}
						/>
					)}
				</VBox>
			</Alert>
		)
	}

	if (result) {
		const { done, failed, skipped, undecided, untrusted, listError } = result
		const warn = failed.length || undecided.length || untrusted.length || listError
		return (
			<Alert
				compact
				color={warn ? 'warning' : 'success'}
				onDismiss={() => {
					setResult(undefined)
					setFound(undefined)
					// Only now: the server re-reads upgraded documents with a delay
					setCountVersion((v) => v + 1)
				}}
			>
				<VBox gap={1}>
					<Text>{t('Documents upgraded: {{n}}', { n: done })}</Text>
					{failed.length > 0 && <Text>{t('Failed: {{n}}', { n: failed.length })}</Text>}
					{skipped.length > 0 && (
						<Text>
							{t('Skipped, cannot be upgraded by you: {{n}}', { n: skipped.length })}
						</Text>
					)}
					{undecided.length > 0 && (
						<Text>
							{t(
								'Need a decision: {{n}}. Choose the app version for {{host}} in Settings, then upgrade again.',
								{ n: undecided.length, host }
							)}
						</Text>
					)}
					{untrusted.length > 0 && (
						<Text>
							{t(
								'Need your trust: {{n}}. Trust the app from {{host}} in Settings, then upgrade again.',
								{ n: untrusted.length, host }
							)}
						</Text>
					)}
					{!!listError && (
						<Text>
							{t('The list could not be read to the end. Upgrade again to continue.')}
						</Text>
					)}
				</VBox>
			</Alert>
		)
	}

	const count = found?.files.length ?? 0
	// Only the first 100 documents are judged, so a user who can write only later ones
	// sees no notice. Ask the server for a writable count if that matters.
	const canUpgrade =
		!!homeIdTag &&
		!!found?.files.some((f) => canWrite(resolveAccessLevel(f, auth?.idTag, roles)))
	if (!canUpgrade && !showing) return null

	return (
		<Alert
			compact
			actions={
				<>
					{canUpgrade && (
						<Button size="sm" color="primary" onClick={upgradeAll}>
							{t('Upgrade all')}
						</Button>
					)}
					<Button size="sm" onClick={() => onShow(!showing)}>
						{showing ? t('Show all files') : t('Show')}
					</Button>
				</>
			}
		>
			{count === 0
				? t('Showing documents in an old format')
				: found?.more
					? t('More than {{count}} documents use an old format', { count })
					: t('{{count}} documents use an old format', { count })}
		</Alert>
	)
}

// vim: ts=4
