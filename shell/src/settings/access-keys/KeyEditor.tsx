// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	type ApiKeyListItem,
	type AuditEvent,
	type CreateApiKeyResult,
	FetchError,
	type ReauthRequest
} from '@cloudillo/core'
import {
	ActionBar,
	Alert,
	Button,
	Checkbox,
	Field,
	HBox,
	Input,
	List,
	ListItem,
	Menu,
	MenuItem,
	NativeSelect,
	Panel,
	RadioGroup,
	Segmented,
	SegmentedItem,
	Text,
	Toggle,
	useApi,
	useDialog,
	VBox
} from '@cloudillo/react'
import * as React from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { roomLabel } from '../../apps/files/atoms.js'
import { useEnterableRooms } from '../../apps/shared/RoomPicker.js'
import { useDocumentPicker } from '../../components/DocumentPicker/useDocumentPicker.js'
import {
	useActiveCommunity,
	useContextAwareApi,
	useContextName,
	useCurrentContextIdTag
} from '../../context/index.js'
import { useSettingsDetails } from '../details-slot.js'
import { useReauth } from '../reauth.js'
import { useSettings } from '../settings.js'
import { GrantSummary } from './GrantSummary.js'
import {
	COMMUNITY_MAX_DAYS,
	type DriveId,
	dateInDays,
	dateInputToExpiresAt,
	defaultExpiry,
	draftToRequest,
	expiresAtToDateInput,
	getAvailableScopes,
	IMPLIED,
	isEmptyGrant,
	type KeyDraft,
	type KeyOwner,
	type KeyTarget,
	MAX_POST_CHANNELS,
	MAX_TARGETS,
	TEMPLATES,
	targetId
} from './model.js'

export interface KeyEditorProps {
	/** Starting value; read once on mount (remount with a `key` to reset) */
	initial: KeyDraft
	/** The key being edited; absent = create a new one */
	existing?: ApiKeyListItem
	/** Create, or a rolled secret: the key, plaintext included */
	onCreated?: (result: CreateApiKeyResult) => void
	/** Edit saved, or cancelled */
	onDone: () => void
}

const PRESET_DAYS = [30, 90, 365] as const
const IMPLIED_BY: Record<string, string> = Object.fromEntries(
	Object.entries(IMPLIED).map(([w, r]) => [r, w])
)

/**
 * The backend (`refuse_unscoped_under_mfa` in cloudillo-auth `api_key.rs`) refuses unscoped keys
 * under MFA with a plain ValidationError and no dedicated code, so match its message
 */
const UNSCOPED_UNDER_MFA = 'unscoped API keys are disabled while MFA'

/**
 * The client the keys pages talk to: home, or in a community the community's client, where
 * the leader (member) routes manage its keys.
 */
export function useKeysApi() {
	const community = useActiveCommunity()
	const { api: homeApi } = useApi()
	const { api: contextApi } = useContextAwareApi()
	return { community, api: community ? contextApi : homeApi }
}

/** Full-page key editor: Identity → Files → Capabilities → Expiry, with a live summary */
export function KeyEditor({ initial, existing, onCreated, onDone }: KeyEditorProps) {
	const { t } = useTranslation()
	const { api, community } = useKeysApi()
	const { pickDocument } = useDocumentPicker()
	const contextName = useContextName()
	const rooms = useEnterableRooms(useCurrentContextIdTag())
	const [reauthDialog, promptReauth] = useReauth()
	const detailsTarget = useSettingsDetails()
	const [draft, setDraft] = React.useState(initial)
	const [customExpiry, setCustomExpiry] = React.useState(false)
	const [submitting, setSubmitting] = React.useState(false)
	const [error, setError] = React.useState<string>()
	const [duplicate, setDuplicate] = React.useState(false)
	const dialog = useDialog()
	// Full-access keys live at most `auth.remember_days` from creation (the server refuses more)
	const { settings } = useSettings('auth.remember_days')
	// Edit mode: the key's audit events, newest first (undefined = loading, null = failed)
	const [events, setEvents] = React.useState<AuditEvent[] | null>()

	const existingId = existing?.id
	React.useEffect(
		function loadKeyEvents() {
			if (!api || !existingId) return
			let cancelled = false
			const load = community
				? api.auth.listMemberApiKeyAudit(existingId, { limit: 50 }).then((r) => r.data)
				: api.auth.listAudit({ keyId: existingId, limit: 50 }).then((r) => r.data.events)
			load.then(
				(list) => {
					if (!cancelled) setEvents([...list].sort((a, b) => b.ts.localeCompare(a.ts)))
				},
				(err) => {
					console.error('Failed to load key events:', err)
					if (!cancelled) setEvents(null)
				}
			)
			return () => {
				cancelled = true
			}
		},
		[api, community, existingId]
	)

	const update = (patch: Partial<KeyDraft>) => setDraft((d) => ({ ...d, ...patch }))
	const placeholder = TEMPLATES(t).find((tpl) => tpl.id === draft.template)?.label
	const empty = isEmptyGrant(draft)
	const hasTarget = draft.targets.length > 0
	const hasPost = draft.postChannels.length > 0
	const postFull = draft.postChannels.length >= MAX_POST_CHANNELS
	// Enterable rooms, plus any listed room the viewer cannot see (so it can be removed)
	const postRooms = [
		...rooms.map((r) => ({ name: r.name, title: r.title ?? undefined })),
		...draft.postChannels
			.filter((name) => !rooms.some((r) => r.name === name))
			.map((name) => ({ name, title: undefined }))
	]
	const targetsFull = draft.targets.length >= MAX_TARGETS
	const hasFileTarget = draft.targets.some((x) => x.target.kind === 'file')
	const hasDriveTarget = draft.targets.some((x) => x.target.kind === 'drive')
	const owned = draft.owner === 'community'
	// Community keys: at most a year; full-access keys: `auth.remember_days` (unknown until
	// loaded, then the server's refusal is the backstop). From creation (`createdAt` when editing).
	// N - 1 days: the expiry lands at the end of the picked day, up to a day past its start
	const rawRemember = Number(settings?.['auth.remember_days'] ?? 30)
	const rememberDays = settings
		? Number.isFinite(rawRemember) && rawRemember > 0
			? rawRemember
			: 30
		: undefined
	// The server refuses full-access keys when it is 0 or below
	const fullDisabled = !!settings && Number.isFinite(rawRemember) && rawRemember <= 0
	const fullMaxDate =
		rememberDays !== undefined ? dateInDays(rememberDays - 1, existing?.createdAt) : undefined
	const maxDate = community
		? dateInDays(COMMUNITY_MAX_DAYS - 1, existing?.createdAt)
		: draft.full
			? fullMaxDate
			: undefined
	// A preset at exactly the limit is offered, and stored clamped to it
	const presetFits = (n: number) => !maxDate || dateInDays(n - 1) <= maxDate
	const presetDate = (n: number) => {
		const d = dateInDays(n)
		return maxDate && d > maxDate ? maxDate : d
	}

	function driveLabel(drive: DriveId): string {
		// '' lets GrantSummary say "all your drives"
		if (drive === '*') return ''
		if (drive === '__root__') return roomLabel(null, contextName)
		const name = drive.slice(1)
		const room = rooms.find((r) => r.name === name)
		return roomLabel(name, contextName, room?.title ?? undefined)
	}

	const summaryDraft: KeyDraft = {
		...draft,
		targets: draft.targets.map((x) =>
			x.target.kind === 'drive'
				? { ...x, target: { ...x.target, label: driveLabel(x.target.drive) } }
				: x
		)
	}

	// --- Files ---
	const has = (id: string) => draft.targets.some((x) => targetId(x.target) === id)

	function addTarget(target: KeyTarget) {
		const id = targetId(target)
		// The backend refuses the same target twice
		setDuplicate(has(id))
		setDraft((d) =>
			d.targets.length >= MAX_TARGETS || d.targets.some((x) => targetId(x.target) === id)
				? d
				: {
						...d,
						targets: [
							...d.targets,
							{ target, level: d.template === 'folder' ? 'W' : 'R' }
						]
					}
		)
	}

	function removeTarget(id: string) {
		setDuplicate(false)
		setDraft((d) => ({ ...d, targets: d.targets.filter((x) => targetId(x.target) !== id) }))
	}

	function setTargetLevel(id: string, level: 'R' | 'W') {
		setDraft((d) => ({
			...d,
			targets: d.targets.map((x) => (targetId(x.target) === id ? { ...x, level } : x))
		}))
	}

	async function pick(folderOnly: boolean) {
		const res = await pickDocument(
			folderOnly ? { folderOnly: true, title: t('Choose folder') } : {}
		)
		if (!res) return
		// `fileId` is the content id; scopes go by the entry id
		const id = res.entryId ?? res.fileId
		addTarget(
			id === '__root__'
				? { kind: 'drive', drive: '__root__', label: '' }
				: { kind: 'file', fileId: id, name: res.fileName, fileType: res.fileType }
		)
	}

	// --- Identity ---
	function onOwnerChange(owner: KeyOwner) {
		setDraft((d) => {
			const expiry =
				owner === 'community' &&
				(d.expiry.kind === 'never' || (maxDate !== undefined && d.expiry.date > maxDate))
					? defaultExpiry(d.template)
					: d.expiry
			return {
				...d,
				owner,
				expiry,
				// Community-owned keys never reach every drive
				targets:
					owner === 'community'
						? d.targets.filter((x) => targetId(x.target) !== '*')
						: d.targets
			}
		})
	}

	// --- Capabilities ---
	function toggleCap(cap: string) {
		setDraft((d) => ({
			...d,
			caps: d.caps.includes(cap) ? d.caps.filter((c) => c !== cap) : [...d.caps, cap]
		}))
	}

	function togglePost(room: string) {
		setDraft((d) => ({
			...d,
			postChannels: d.postChannels.includes(room)
				? d.postChannels.filter((r) => r !== room)
				: [...d.postChannels, room]
		}))
	}

	// --- Expiry ---
	const expiryDate = draft.expiry.kind === 'date' ? draft.expiry.date : ''
	const preset = PRESET_DAYS.find((n) => presetFits(n) && presetDate(n) === expiryDate)
	const expiryMode =
		draft.expiry.kind === 'never'
			? 'never'
			: customExpiry || !preset
				? 'custom'
				: String(preset)

	function onExpiryChange(value: string) {
		setCustomExpiry(value === 'custom')
		if (value === 'never') update({ expiry: { kind: 'never' } })
		else if (value === 'custom') {
			if (!expiryDate) update({ expiry: { kind: 'date', date: dateInDays(90) } })
		} else update({ expiry: { kind: 'date', date: presetDate(Number(value)) } })
	}

	function onFullChange(full: boolean) {
		setDraft((d) => ({
			...d,
			full,
			...(full && { targets: [], caps: [], postChannels: [] }),
			// Full keys get no "Never" and no date past their limit
			...(full && d.expiry.kind === 'never' && { expiry: defaultExpiry(d.template) }),
			...(full &&
				fullMaxDate !== undefined &&
				d.expiry.kind === 'date' &&
				d.expiry.date > fullMaxDate && { expiry: { kind: 'date', date: fullMaxDate } })
		}))
	}

	// A new key's default date (or one picked before the limit loaded) may be past the limit
	React.useEffect(() => {
		if (!existing && maxDate && draft.expiry.kind === 'date' && draft.expiry.date > maxDate) {
			setDraft((d) => ({ ...d, expiry: { kind: 'date', date: maxDate } }))
		}
	}, [existing, maxDate, draft.expiry])

	// --- Save ---
	async function handleSave() {
		if (!api || empty || !draft.name.trim()) return
		setSubmitting(true)
		setError(undefined)
		let reauth: ReauthRequest | undefined
		try {
			const req = draftToRequest(draft)
			// Re-auth for a new full key, or widening a scoped key to full (member routes have no full access)
			if (!community && draft.full && (!existing || existing.scopes)) {
				reauth = await promptReauth()
				if (!reauth) return
			}
			if (existing) {
				// Only send expiresAt if the date changed, keeping the original precision
				const expiryChanged = expiryDate !== expiresAtToDateInput(existing.expiresAt)
				const patch = {
					name: req.name || null,
					scopes: draft.full ? null : req.scopes,
					rateTier: req.rateTier,
					...(expiryChanged && { expiresAt: dateInputToExpiresAt(expiryDate) })
				}
				await (community
					? api.auth.updateMemberApiKey(existing.id, patch)
					: api.auth.updateApiKey(existing.id, { ...patch, reauth }))
				onDone()
			} else {
				onCreated?.(
					await (community
						? api.auth.createMemberApiKey({
								...req,
								scopes: req.scopes ?? '',
								owner: draft.owner
							})
						: api.auth.createApiKey({ ...req, reauth }))
				)
			}
		} catch (err) {
			if (err instanceof FetchError && err.httpStatus === 403 && community) {
				setError(
					t(
						'Refused: you may no longer be a leader here, or the key reaches files or drives you cannot access yourself.'
					)
				)
			} else if (err instanceof FetchError && err.httpStatus === 403 && reauth) {
				setError(t('Re-authentication failed. Check your password and try again.'))
			} else if (
				err instanceof FetchError &&
				err.httpStatus === 400 &&
				draft.full &&
				err.descr.includes(UNSCOPED_UNDER_MFA)
			) {
				setError(
					t(
						'Full-access API keys are unavailable while two-factor authentication is enabled or required. Choose at least one scope instead.'
					)
				)
			} else if (
				err instanceof FetchError &&
				err.httpStatus === 400 &&
				draft.full &&
				// `clamp_unscoped_expiry` (community keys also use this field, hence `draft.full`)
				(err.details as { field?: unknown } | undefined)?.field === 'expiresAt'
			) {
				setError(
					t(
						'This date is past the limit for full-access keys ({{days}} days from creation). Pick an earlier date or create a new key.',
						{ days: rememberDays ?? 30 }
					)
				)
			} else {
				setError(err instanceof Error ? err.message : t('Failed to save access key'))
			}
		} finally {
			setSubmitting(false)
		}
	}

	// --- Roll ---
	async function handleRoll() {
		if (!api || !existing) return
		const confirmed = await dialog.confirm(
			t('Roll secret?'),
			t('The current secret stops working immediately.'),
			{ color: 'warning', confirmLabel: t('Roll secret') }
		)
		if (!confirmed) return
		// Same re-auth as minting: an unscoped key (owner route only; member routes never ask)
		let reauth: ReauthRequest | undefined
		if (!community && !existing.scopes) {
			reauth = await promptReauth()
			if (!reauth) return
		}
		setSubmitting(true)
		setError(undefined)
		try {
			onCreated?.(
				await (community
					? api.auth.rollMemberApiKey(existing.id)
					: api.auth.rollApiKey(existing.id, { reauth }))
			)
		} catch (err) {
			setError(
				err instanceof FetchError && err.httpStatus === 403 && reauth
					? t('Re-authentication failed. Check your password and try again.')
					: err instanceof Error
						? err.message
						: t('Failed to roll secret')
			)
		} finally {
			setSubmitting(false)
		}
	}

	const summary = (
		<GrantSummary
			draft={summaryDraft}
			actsAs={
				!community
					? undefined
					: owned
						? t('Acts as {{name}}', { name: contextName })
						: t('Acts as you, while you lead {{name}}', { name: contextName })
			}
		/>
	)

	function eventLabel(ev: AuditEvent): { title: string; detail?: string } {
		const d = (ev.details ?? {}) as { by?: unknown; method?: unknown; path?: unknown }
		const by = typeof d.by === 'string' ? d.by : undefined
		switch (ev.event) {
			case 'auth.apikey.create':
				return { title: t('Key created'), detail: by }
			case 'auth.apikey.update':
				return { title: t('Key edited'), detail: by }
			case 'auth.apikey.roll':
				return { title: t('Secret rolled'), detail: by }
			case 'auth.apikey.refused':
				return {
					title: t('Request refused'),
					detail: [d.method, d.path].filter((x) => typeof x === 'string').join(' ')
				}
			default:
				return { title: ev.event, detail: by }
		}
	}

	return (
		<>
			{reauthDialog}
			<VBox gap={3}>
				<Panel title={existing ? t('Edit access key') : t('Create access key')}>
					<VBox gap={3}>
						{error && <Alert color="error">{error}</Alert>}
						<Field label={t('Name')} required>
							<Input
								placeholder={placeholder}
								value={draft.name}
								onChange={(e) => update({ name: e.target.value })}
							/>
						</Field>
						{community && (
							<Field label={t('Acts as')}>
								<RadioGroup<KeyOwner>
									value={draft.owner}
									onChange={onOwnerChange}
									disabled={!!existing}
									options={[
										{
											value: 'community',
											label: t('Community (survives leadership changes)')
										},
										{ value: 'member', label: t('Me, as leader') }
									]}
								/>
							</Field>
						)}
						{!community && (
							<Toggle
								color="warning"
								checked={draft.full}
								onChange={(e) => onFullChange(e.target.checked)}
								disabled={
									existing?.kind === 'remember' || (fullDisabled && !draft.full)
								}
								label={t('Full access')}
								description={
									existing?.kind === 'remember'
										? t(
												'This key keeps a device logged in, so it always has full access.'
											)
										: fullDisabled
											? t('Full-access keys are turned off on this server.')
											: t(
													'Everything your account can do, like being logged in. Use sparingly.'
												)
								}
							/>
						)}
					</VBox>
				</Panel>

				{!draft.full && (
					<Panel title={t('Files')}>
						<VBox gap={3}>
							{hasTarget ? (
								<VBox gap={2}>
									{draft.targets.map(({ target, level }) => {
										const id = targetId(target)
										const label =
											target.kind === 'file'
												? target.name
												: target.kind === 'drive'
													? driveLabel(target.drive) || t('All drives')
													: ''
										return (
											<HBox key={id} gap={2} wrap align="center">
												<Text className="flex-fill">{label}</Text>
												<Segmented
													aria-label={t('Permission')}
													value={level}
													onChange={(v) =>
														setTargetLevel(id, v as 'R' | 'W')
													}
												>
													<SegmentedItem value="R">
														{t('Read only')}
													</SegmentedItem>
													<SegmentedItem value="W">
														{t('Read and write')}
													</SegmentedItem>
												</Segmented>
												<Button
													variant="ghost"
													aria-label={t('Remove {{name}}', {
														name: label
													})}
													onClick={() => removeTarget(id)}
												>
													{t('Remove')}
												</Button>
											</HBox>
										)
									})}
								</VBox>
							) : (
								<Text emphasis="muted">{t('No files')}</Text>
							)}
							{hasFileTarget && hasDriveTarget && (
								<Text emphasis="muted">
									{t(
										"Folders listed here override the drive's level inside them"
									)}
								</Text>
							)}
							{duplicate && (
								<Text emphasis="muted">{t('That is already in the list')}</Text>
							)}
							<HBox gap={2} wrap>
								<Button disabled={targetsFull} onClick={() => pick(true)}>
									{t('Add folder…')}
								</Button>
								<Button disabled={targetsFull} onClick={() => pick(false)}>
									{t('Add file…')}
								</Button>
								<Menu
									trigger={
										<Button disabled={targetsFull}>{t('Add drive')}</Button>
									}
								>
									<MenuItem
										label={roomLabel(null, contextName)}
										disabled={has('__root__')}
										onClick={() =>
											addTarget({
												kind: 'drive',
												drive: '__root__',
												label: ''
											})
										}
									/>
									{rooms.map((r) => (
										<MenuItem
											key={r.name}
											label={driveLabel(`~${r.name}`)}
											disabled={has(`~${r.name}`)}
											onClick={() =>
												addTarget({
													kind: 'drive',
													drive: `~${r.name}`,
													label: ''
												})
											}
										/>
									))}
									{!owned && (
										<MenuItem
											label={t('All drives')}
											disabled={has('*')}
											onClick={() =>
												addTarget({
													kind: 'drive',
													drive: '*',
													label: ''
												})
											}
										/>
									)}
								</Menu>
							</HBox>
							{targetsFull && (
								<Text emphasis="muted">
									{t('A key holds at most {{count}} files and drives', {
										count: MAX_TARGETS
									})}
								</Text>
							)}
						</VBox>
					</Panel>
				)}

				{!draft.full && (
					<Panel title={t('Post messages')}>
						<VBox gap={2} role="group" aria-label={t('Post messages')}>
							<Text emphasis="muted">
								{t('Let the key post messages in these rooms.')}
							</Text>
							{postRooms.map((r) => {
								const checked = draft.postChannels.includes(r.name)
								return (
									<Checkbox
										key={r.name}
										checked={checked}
										disabled={!checked && postFull}
										onChange={() => togglePost(r.name)}
										label={`~${r.name}`}
										description={r.title}
									/>
								)
							})}
							{!postRooms.length && (
								<Text emphasis="muted">{t('No rooms to post in')}</Text>
							)}
							{postFull && (
								<Text emphasis="muted">
									{t('A key can post in at most {{count}} rooms', {
										count: MAX_POST_CHANNELS
									})}
								</Text>
							)}
						</VBox>
					</Panel>
				)}

				{!draft.full && !community && (
					<Panel title={t('Capabilities')}>
						<VBox gap={2} role="group" aria-label={t('Capabilities')}>
							{getAvailableScopes(t).map((scope) => {
								const impliedBy = IMPLIED_BY[scope.value]
								const implied = !!impliedBy && draft.caps.includes(impliedBy)
								const blocked =
									scope.value === 'apkg:publish' && (hasTarget || hasPost)
								return (
									<Checkbox
										key={scope.value}
										checked={
											implied ||
											(!blocked && draft.caps.includes(scope.value))
										}
										disabled={implied || blocked}
										onChange={() => toggleCap(scope.value)}
										label={scope.label}
										description={
											blocked
												? t(
														'A key holds either files and rooms or app publishing: remove all files and rooms to publish apps.'
													)
												: scope.description
										}
									/>
								)
							})}
						</VBox>
					</Panel>
				)}

				<Panel title={t('Expiry')}>
					<VBox gap={2}>
						<Field
							label={t('Expires')}
							hint={
								!community && draft.full && fullMaxDate
									? t(
											'Full-access keys stay valid at most {{days}} days from creation, until {{date}}. Create a new key to go further.',
											{
												days: rememberDays,
												date: new Date(
													`${fullMaxDate}T00:00:00`
												).toLocaleDateString()
											}
										)
									: undefined
							}
						>
							<NativeSelect
								value={expiryMode}
								onChange={(e) => onExpiryChange(e.target.value)}
							>
								{presetFits(30) && <option value="30">{t('In 30 days')}</option>}
								{presetFits(90) && <option value="90">{t('In 90 days')}</option>}
								{presetFits(365) && <option value="365">{t('In 1 year')}</option>}
								<option value="custom">{t('On a date…')}</option>
								{/* Community keys need an expiry; an old member key may still have none */}
								{((!draft.full && !community) || draft.expiry.kind === 'never') && (
									<option value="never">{t('Never')}</option>
								)}
							</NativeSelect>
						</Field>
						{expiryMode === 'custom' && (
							<Field
								label={t('Expiry date')}
								hint={t('Key is valid until the end of this day.')}
							>
								<Input
									type="date"
									value={expiryDate}
									min={dateInDays(0)}
									max={maxDate}
									onChange={(e) =>
										e.target.value &&
										update({
											expiry: { kind: 'date', date: e.target.value }
										})
									}
								/>
							</Field>
						)}
						{!community && (
							<Field label={t('Traffic')}>
								<NativeSelect
									value={draft.rateTier}
									onChange={(e) =>
										update({
											rateTier: e.target.value as KeyDraft['rateTier']
										})
									}
								>
									<option value="normal">{t('Normal')}</option>
									<option value="bulk">
										{t('Bulk — for indexing and sync')}
									</option>
								</NativeSelect>
							</Field>
						)}
					</VBox>
				</Panel>

				{existing && (
					<Panel
						title={t('Usage')}
						actions={
							existing.kind !== 'remember' && (
								<Button size="sm" disabled={submitting} onClick={handleRoll}>
									{t('Roll secret')}
								</Button>
							)
						}
					>
						<VBox gap={2}>
							<Text emphasis={existing.lastUsedAt ? undefined : 'muted'}>
								{existing.lastUsedAt
									? t('Last used {{date}}', {
											date: new Date(existing.lastUsedAt).toLocaleString()
										}) +
										(existing.lastUsedIp && !community
											? ` · ${existing.lastUsedIp}`
											: '')
									: t('Never used')}
							</Text>
							{events === null ? (
								<Text emphasis="muted">
									{t("Couldn't load the key's activity")}
								</Text>
							) : events?.length ? (
								<List variant="divided">
									{events.map((ev) => {
										const { title, detail } = eventLabel(ev)
										return (
											<ListItem
												key={ev.id}
												title={title}
												subtitle={[new Date(ev.ts).toLocaleString(), detail]
													.filter(Boolean)
													.join(' · ')}
											/>
										)
									})}
								</List>
							) : null}
						</VBox>
					</Panel>
				)}

				{/* Docked column when there is room, else inline above the actions */}
				{!detailsTarget && summary}
				<ActionBar>
					{empty && (
						<Text emphasis="muted">
							{t('Pick at least one folder, drive or capability')}
						</Text>
					)}
					<Button onClick={onDone}>{t('Cancel')}</Button>
					<Button
						color="primary"
						loading={submitting}
						disabled={empty || !draft.name.trim()}
						onClick={handleSave}
					>
						{existing ? t('Save changes') : t('Create access key')}
					</Button>
				</ActionBar>
			</VBox>
			{detailsTarget && createPortal(summary, detailsTarget)}
		</>
	)
}

// vim: ts=4
