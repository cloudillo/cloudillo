// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient, DocSchemas } from '@cloudillo/core'
import {
	ActionBar,
	Alert,
	Button,
	Checkbox,
	Dialog,
	Disclosure,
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

import {
	forgetNoOutdated,
	hasNoOutdated,
	rememberNoOutdated
} from '../../../doc-schema/host-schemas-store.js'
import { canUpgrade } from '../../../doc-schema/index.js'
import { type MigrateResult, runMigrations } from '../../../doc-schema/migrate-runner.js'
import { convertFileView } from '../file-view.js'
import type { File } from '../types.js'

export interface OutdatedNoticeProps {
	/** Client of `host`, null while it is not ready */
	api: ApiClient | null
	/** The node whose documents are listed. Mount with `key={host}`: a run belongs to one node. */
	host: string
	/** What `host` supports; undefined while loading, or when it cannot tell */
	hostSchemas: DocSchemas | undefined
	/** Roles held on `host`; undefined while they are not loaded */
	roles: string[] | undefined
	/** The list on screen has an outdated document the user may upgrade */
	seen: boolean
	/** The list shows only outdated documents */
	showing: boolean
	onShow: (show: boolean) => void
	/** Opens the list of the originals kept by upgrades */
	onShowKept: () => void
	/** Changes when an original was restored: the count is stale */
	restoreVersion: number
	/** Documents were upgraded: the list is stale */
	onUpgraded: () => void
}

/**
 * The outcome of `prev` and of its repetition `res` over `retried`, for the documents `res`
 * reached. When the run was `complete`, a retried id it did not reach has left the outdated list
 * (it was upgraded after all, e.g. past a timeout), so it is dropped from every list.
 */
export function mergeResults(
	prev: MigrateResult,
	res: MigrateResult,
	retried: ReadonlySet<string>,
	complete: boolean
): MigrateResult {
	const reached = new Set(res.handled)
	const gone = (id: string) => reached.has(id) || (complete && retried.has(id))
	const merge = (key: 'failed' | 'inUse' | 'skipped' | 'undecided' | 'untrusted') => [
		...prev[key].filter((id) => !gone(id)),
		...res[key]
	]
	return {
		done: prev.done + res.done,
		failed: merge('failed'),
		inUse: merge('inUse'),
		skipped: merge('skipped'),
		undecided: merge('undecided'),
		untrusted: merge('untrusted'),
		warnings: [...prev.warnings, ...res.warnings],
		// The repetition is the list as it is now
		listError: res.listError,
		handled: [...prev.handled, ...res.handled]
	}
}

/** "N documents use an old format", with the mass upgrade. Only for those who can upgrade. */
export function OutdatedNotice({
	api,
	host,
	hostSchemas,
	roles,
	seen,
	showing,
	onShow,
	onShowKept,
	restoreVersion,
	onUpgraded
}: OutdatedNoticeProps) {
	const { t } = useTranslation()
	const toast = useToast()
	const [auth] = useAuth()
	const { api: homeApi } = useApi()
	const homeIdTag = homeApi?.idTag
	const [found, setFound] = React.useState<{
		files: File[]
		more: boolean
		/** What the count was made for */
		schemas: DocSchemas
		/** The access levels in `files` were judged for these roles */
		rolesKey: string | undefined
	}>()
	const [countVersion, setCountVersion] = React.useState(0)
	const [handled, setHandled] = React.useState<number>()
	const [cancelling, setCancelling] = React.useState(false)
	const [result, setResult] = React.useState<MigrateResult>()
	/** Documents of the running repetition; undefined when all are upgraded */
	const [only, setOnly] = React.useState<ReadonlySet<string>>()
	/** The dialog before a run is open, with its switch on or off */
	const [confirm, setConfirm] = React.useState<{ force: boolean }>()

	// Progress is component state, so leaving Files cancels the run; a rerun resumes
	// from the server's list. Move it to an atom if runs get long enough to matter.
	const runRef = React.useRef<AbortController | undefined>(undefined)
	React.useEffect(() => () => runRef.current?.abort(), [])

	const ready = !!api
	const rolesKey = roles?.join()
	// An earlier count found nothing to upgrade, and nothing on screen says otherwise
	const skip = !showing && !seen && !!hostSchemas && hasNoOutdated(host, hostSchemas, roles)
	React.useEffect(
		function countOutdated() {
			// A node without the endpoint also ignores `outdated` and would list every file
			if (!api || !hostSchemas || skip) return
			let live = true
			;(async () => {
				const { data, meta } = await api.files.listPaginated({ outdated: true, limit: 100 })
				if (!live) return
				setFound({
					files: data.map(convertFileView),
					more: !!meta.next,
					schemas: hostSchemas,
					rolesKey
				})
			})().catch((err) => console.warn('[Files] outdated count failed', err))
			return () => {
				live = false
			}
		},
		// `ready`, not `api`: a renewed token is no reason to count again. Nor are `seen` and
		// `showing`, unless they end a `skip`.
		[host, hostSchemas, rolesKey, ready, skip, countVersion, restoreVersion]
	)

	// Only the first 100 documents are judged, so a user who can upgrade only later ones
	// sees no notice. Ask the server for an upgradable count if that matters.
	const files = found?.files ?? []
	const scope = { host, authIdTag: auth?.idTag, roles: roles ?? [] }
	const upgradable = files.filter((f) => canUpgrade(f, scope))
	const nothing = upgradable.length === 0
	// Until the roles are loaded, a leader looks like one who can upgrade nothing
	const rolesKnown = !!roles || host === auth?.idTag
	React.useEffect(
		function recordOutcome() {
			if (!found || found.schemas !== hostSchemas || !rolesKnown) return
			// Counted for other roles: recording it for these would `skip` the new count
			if (found.rolesKey !== rolesKey) return
			// With a next page, later documents were not judged
			if (nothing && !found.more) rememberNoOutdated(host, found.schemas, roles ?? [])
			else forgetNoOutdated(host)
		},
		[host, hostSchemas, found, nothing, roles, rolesKey, rolesKnown]
	)

	/** Upgrades all the documents, or repeats the last run for those in `ids` */
	async function upgrade(force: boolean, ids?: string[]) {
		if (!api || !homeIdTag || !hostSchemas || runRef.current) return
		const run = new AbortController()
		runRef.current = run
		const retried = ids && new Set(ids)
		setOnly(retried)
		setConfirm(undefined)
		setHandled(0)
		try {
			const res = await runMigrations({
				api,
				contextIdTag: host,
				homeIdTag,
				hostSchemas,
				authIdTag: auth?.idTag,
				scopeRoles: roles ?? [],
				signal: run.signal,
				force,
				only: retried,
				onProgress: setHandled
			})
			const { done, failed, inUse, skipped, undecided, untrusted, listError } = res
			const notDone = [failed, inUse, skipped, undecided, untrusted].flat().length
			if (listError) {
				// Nothing to report about: show it as the failure it is
				if (!(done + notDone)) throw listError
				console.error('[Files] upgrade list could not be read to the end', listError)
			}
			setResult(
				result && retried
					? mergeResults(result, res, retried, !run.signal.aborted && !listError)
					: res
			)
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
		const total = Math.max(only?.size ?? found?.files.length ?? 0, handled)
		const more = !only && found?.more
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
									total: more ? `${total}+` : total
								})}
					</Text>
					{more ? (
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
		const { done, failed, inUse, skipped, undecided, untrusted, warnings, listError } = result
		const warn = [failed, inUse, undecided, untrusted, warnings].flat().length || listError
		const left = [...failed, ...inUse]
		return (
			<Alert
				compact
				color={warn ? 'warning' : 'success'}
				actions={
					<>
						{left.length > 0 && (
							<Button size="sm" onClick={() => upgrade(false, left)}>
								{t('Try again')}
							</Button>
						)}
						{inUse.length > 0 && (
							<Button size="sm" onClick={() => upgrade(true, inUse)}>
								{t('Upgrade them anyway')}
							</Button>
						)}
						{done > 0 && (
							<Button size="sm" onClick={onShowKept}>
								{t('Show originals')}
							</Button>
						)}
					</>
				}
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
					{inUse.length > 0 && (
						<Text>
							{t(
								'In use by others: {{n}}. If you upgrade them anyway, those people are interrupted for a moment and may lose unsent changes.',
								{ n: inUse.length }
							)}
						</Text>
					)}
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
					{warnings.length > 0 && (
						<Disclosure
							summary={t('Documents with content that could not be kept: {{n}}', {
								n: warnings.length
							})}
						>
							<VBox gap={2}>
								{warnings.map(({ file, lines }, i) => (
									// Names repeat, and the list only grows at its end
									<VBox key={i}>
										<Text weight="semibold">{file}</Text>
										{lines.map((line, j) => (
											<Text key={j}>{line}</Text>
										))}
									</VBox>
								))}
							</VBox>
						</Disclosure>
					)}
				</VBox>
			</Alert>
		)
	}

	const mayUpgrade = !!homeIdTag && !nothing
	if (!mayUpgrade && !showing) return null
	// While `showing`, the list has every outdated document
	const count = (showing ? files : upgradable).length

	return (
		<>
			<Alert
				compact
				actions={
					<>
						{mayUpgrade && (
							<Button
								size="sm"
								color="primary"
								onClick={() => setConfirm({ force: false })}
							>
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
			{confirm && (
				<Dialog
					open
					size="sm"
					title={t('Upgrade all documents?')}
					description={t(
						'The documents are converted to the current format. The original is kept only for some document types, such as spreadsheets. The upgrade of other documents cannot be undone.'
					)}
					onClose={() => setConfirm(undefined)}
					onSubmit={() => upgrade(confirm.force)}
					footer={
						<ActionBar>
							<Button onClick={() => setConfirm(undefined)}>{t('Cancel')}</Button>
							<Button type="submit" color="primary">
								{t('Upgrade')}
							</Button>
						</ActionBar>
					}
				>
					<Checkbox
						label={t('Also upgrade documents that others have open')}
						description={t(
							'Those people are interrupted for a moment and may lose unsent changes.'
						)}
						checked={confirm.force}
						onChange={(evt) => setConfirm({ force: evt.target.checked })}
					/>
				</Dialog>
			)}
		</>
	)
}

// vim: ts=4
