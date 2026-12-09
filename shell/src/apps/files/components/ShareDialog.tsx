// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type * as Types from '@cloudillo/core'
import {
	Alert,
	Badge,
	Button,
	Dialog,
	Disclosure,
	EmptyState,
	Field,
	FileTypeIcon,
	HBox,
	Heading,
	IcAdd,
	IcCopy,
	IcDelete,
	IcEdit,
	IcLink,
	IcMore,
	IcQrCode,
	Input,
	List,
	ListItem,
	LoadingSpinner,
	Menu,
	MenuItem,
	NativeSelect,
	Panel,
	ProfileCard,
	ProfileMultiSelect,
	parseChannel,
	QRCodeDialog,
	Text,
	Toggle,
	useAuth,
	useDialog,
	useProfiles,
	useToast,
	VBox
} from '@cloudillo/react'
import type { Profile } from '@cloudillo/types'
import dayjs from 'dayjs'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { useShareOrigin } from '../../../utils/appOrigin.js'
import { dateInputToExpiryIso, formatRefDate, parseRefDate } from '../../../utils/parseRefDate.js'
import {
	canAddressRef,
	refLifecycle,
	refShareCode,
	shareLinkErrorMessage
} from '../../../utils/refs.js'
import { isMissingError, isPermissionError } from '../../../utils.js'
import { useFileAccess } from '../hooks/useFileAccess.js'
import { type FileOwnerScopeOverride, useFileOwnerScope } from '../hooks/useFileOwnerScope.js'
import type { File } from '../types.js'
import {
	hasAdminGrant,
	iconContentType,
	isAdminPerm,
	levelsAboveCeiling,
	levelToPerm,
	linkAccessToPermLevel,
	linkGrantCeiling,
	permToLevel,
	type SharePerm,
	type SharePermLevel,
	sharePermLabel,
	toSharePerm
} from '../utils.js'
import { AccessLevelMenu } from './AccessLevelMenu.js'
import { useProfileNode } from './AccessList.js'

type PermLevel = SharePermLevel
/** A share link's level. Never 'admin' — the backend rejects it on refs. */
type LinkLevel = 'read' | 'comment' | 'write'

export interface ShareDialogProps {
	open: boolean
	file: File
	onClose: () => void
	onPermissionsChanged?: () => void
	// Set while remote-browsing: the node that holds the file, plus the tenant it belongs to and
	// our roles there. Must be the same value DetailsPanel got, or the affordance it offered and
	// what this dialog allows can disagree.
	ownerScope?: FileOwnerScopeOverride
}

export function ShareDialog({
	open,
	file,
	onClose,
	onPermissionsChanged,
	ownerScope
}: ShareDialogProps) {
	const { t } = useTranslation()
	// The owner's node when the file belongs to another tenant, the active context's otherwise.
	// Every listShares/setPermission below goes to whichever node holds the file, and the standing
	// that gates them is judged on that same node. DetailsPanel opens this dialog from the same
	// hook, so the affordance it shows and what the dialog allows cannot disagree.
	const {
		api,
		canManageShares: scopeCanManageShares,
		profileSrcTag,
		resolving,
		scopedFile,
		scopedId,
		scopeIdTag,
		scopeRoles
	} = useFileOwnerScope(file, ownerScope)
	const [auth] = useAuth()
	const toast = useToast()
	const dialog = useDialog()
	/*
	 * Whether the server actually served the share listing. The dialog is opened by an explicit user
	 * action on ONE file, so a probing request is affordable here — and it is the only way an
	 * explicit `'A'` grant, which no predicate in utils.ts can see, becomes visible. The predicate
	 * stays the gate on PASSIVE per-selection fetches (see DetailsPanel).
	 */
	const [shareAccess, setShareAccess] = React.useState<
		'loading' | 'granted' | 'denied' | 'error'
	>('loading')
	/* The same three-way verdict for the LINK listing, which `refs.list` answers separately: a 403
	 * there is not the same event as a 403 on `listShares`, and reporting it as an empty list reads
	 * "No share links yet" for a file that may be covered in them. */
	const [refsAccess, setRefsAccess] = React.useState<'loading' | 'granted' | 'denied' | 'error'>(
		'loading'
	)
	/*
	 * Effective access from the node that holds the file: `canManage` and `callerLevel` see every
	 * grant, including an `'A'` inherited from a parent folder, which no predicate here can. Only
	 * fetched while open.
	 */
	const { access, refresh: refreshAccess } = useFileAccess(open ? file : undefined, ownerScope)

	/*
	 * Share URLs must point at the tenant that holds the ref — its app/web domain, not the API host.
	 * `scopeIdTag` IS that tenant: the owner when cross-owner, the browsed node with an override, the
	 * active context otherwise.
	 *
	 * Deliberately scopeIdTag alone, not `file.owner?.idTag ?? scopeIdTag`: `api` is the client for
	 * `scopeIdTag`, and useShareOrigin caches the app domain BY the idTag it is handed — see the
	 * cache invariant in appOrigin.ts.
	 */
	const shareOrigin = useShareOrigin(api, scopeIdTag, auth?.idTag)

	// People state
	const [defaultAddLevel, setDefaultAddLevel] = React.useState<PermLevel>('READ')

	// Link state
	const [shareRefs, setShareRefs] = React.useState<Types.Ref[]>([])
	const [loadingRefs, setLoadingRefs] = React.useState(false)
	const [newLinkAccess, setNewLinkAccess] = React.useState<LinkLevel>('read')
	const [newLinkLabel, setNewLinkLabel] = React.useState('')
	const [newLinkExpires, setNewLinkExpires] = React.useState('')
	const [neverExpires, setNeverExpires] = React.useState(true)
	const [creatingLink, setCreatingLink] = React.useState(false)
	const [createError, setCreateError] = React.useState<string | null>(null)
	const [qrCodeUrl, setQrCodeUrl] = React.useState<string | undefined>()
	const [createLinkOpen, setCreateLinkOpen] = React.useState(false)
	const [editingRefId, setEditingRefId] = React.useState<string | null>(null)
	const [editDraft, setEditDraft] = React.useState<{
		description: string
		expiresAt: string
		neverExpires: boolean
	}>({ description: '', expiresAt: '', neverExpires: true })

	// User-share entries (subjectType='user'): source of truth for per-person permission.
	const [userShareEntries, setUserShareEntries] = React.useState<Types.ShareEntry[]>([])
	// File-share entries (subjectType='file'): "Used in N documents" footer.
	const [fileShareEntries, setFileShareEntries] = React.useState<Types.ShareEntry[]>([])
	const [loadingEntries, setLoadingEntries] = React.useState(false)

	// The owner profile the dialog labels "Owner". The backend back-fills `owner` to the serving
	// tenant, so the fallbacks only cover rows the shell built itself.
	const ownerIdTag = file.owner?.idTag ?? scopeIdTag ?? auth?.idTag
	// Profiles for the people list and a foreign owner; missing ones fall back to {idTag}
	const profileNode = useProfileNode(undefined)
	const peopleIdTags = React.useMemo(() => {
		if (!open) return []
		const tags = new Set(userShareEntries.map((e) => e.subjectId.toString()))
		if (ownerIdTag && !file.owner && ownerIdTag !== auth?.idTag) tags.add(ownerIdTag)
		for (const ref of shareRefs) {
			if (ref.createdBy) tags.add(ref.createdBy)
		}
		return [...tags]
	}, [open, userShareEntries, shareRefs, ownerIdTag, file.owner, auth?.idTag])
	const profiles = useProfiles(peopleIdTags, profileNode)

	// The server's `canManage` is authoritative, inherited admin grants included. Until (or unless)
	// the access endpoint answers — loading, error, an older node — the predicate plus a direct 'A'
	// grant in this file's own entries decide. `resetShareStateOnFileChange` clears the entries, so
	// a previous file's grant cannot leak.
	const canShare = access
		? access.canManage
		: scopeCanManageShares || hasAdminGrant(userShareEntries, auth?.idTag)

	/** After every share change: re-fetch every mounted access view, then tell the caller. */
	function permissionsChanged() {
		refreshAccess()
		onPermissionsChanged?.()
	}

	// Backend convention: missing fileType defaults to BLOB (immutable)
	const isImmutable = file.fileType === 'BLOB' || file.fileType == null
	/*
	 * The backend caps every mint and widen at the caller's own access (`ensure_grant_within`), so a
	 * Read-level share manager may manage a file's shares but hand out nothing above 'read'.
	 * Offering the level anyway produces a menu entry that 403s.
	 */
	const ceiling = linkGrantCeiling(
		access ? { ...scopedFile, accessLevel: access.callerLevel } : scopedFile,
		auth?.idTag,
		scopeRoles
	)
	const disabledLevels: PermLevel[] = React.useMemo(
		() =>
			Array.from(
				new Set<PermLevel>([
					...(isImmutable ? (['WRITE'] as PermLevel[]) : []),
					...levelsAboveCeiling(ceiling)
				])
			),
		[isImmutable, ceiling]
	)

	// Keep the create-link selection inside the menu it is offered from: a ceiling arriving after
	// the dialog opened must not leave 'write' selected in a select that no longer lists it.
	React.useEffect(
		function clampNewLinkAccess() {
			if (disabledLevels.includes(linkAccessToPermLevel(newLinkAccess))) {
				setNewLinkAccess(disabledLevels.includes('COMMENT') ? 'read' : 'comment')
			}
		},
		[disabledLevels, newLinkAccess]
	)

	// Unified people list, alphabetized by resolved profile name (falls back to
	// idTag while the profile is still loading). Re-sorts once names arrive.
	const allPeople = React.useMemo(() => {
		function key(e: Types.ShareEntry) {
			const idTag = e.subjectId.toString()
			return (profiles[idTag]?.name ?? idTag).toLowerCase()
		}
		return [...userShareEntries].sort((a, b) => key(a).localeCompare(key(b)))
	}, [userShareEntries, profiles])

	// Profile objects for the people list; falls back to a minimal {idTag}
	// profile while the real one is still loading.
	const allPeopleProfiles = React.useMemo(
		() =>
			allPeople.map((entry) => {
				const idTag = entry.subjectId.toString()
				return profiles[idTag] ?? { idTag, name: idTag }
			}),
		[allPeople, profiles]
	)

	// Load data when dialog opens
	React.useEffect(
		function loadShareData() {
			// Deliberately ungated by any predicate: `listShares` is the authority on whether this
			// user may see the listing, and asking it is the only way to discover an explicit 'A'
			// grant. Gating on the client-side predicate hides it from users the backend would serve.
			if (!api || !open || !scopedId) return

			let cancelled = false

			;(async function () {
				setLoadingRefs(true)

				try {
					const refs = await api.refs.list({
						type: 'share.file',
						resourceId: scopedId,
						// The server default is 'active', which hides expired and fully-used rows.
						// This is the MANAGEMENT surface: a dead link the owner cannot see is one
						// they cannot delete or extend.
						status: 'all'
					})
					if (!cancelled) {
						setShareRefs(refs)
						setRefsAccess('granted')
					}
				} catch (err) {
					// Same classification as the entries fetch below: a refusal is an answer, a
					// transport failure is not, and neither is an empty list.
					const denied = isPermissionError(err) || isMissingError(err)
					if (!cancelled) setRefsAccess(denied ? 'denied' : 'error')
					console.error('Failed to load share links', err)
				} finally {
					if (!cancelled) setLoadingRefs(false)
				}

				try {
					if (!cancelled) setLoadingEntries(true)
					const allEntries = await api.files.listShares(scopedId)
					if (!cancelled) {
						setUserShareEntries(allEntries.filter((e) => e.subjectType === 'user'))
						setFileShareEntries(allEntries.filter((e) => e.subjectType === 'file'))
						setShareAccess('granted')
					}
				} catch (err) {
					// A 403 IS the answer, not a failure, and on a READ a 404 is the same answer:
					// several endpoints hide a resource rather than refuse it, and offering
					// "please try again" for a permanent refusal is a lie. Anything else is a
					// transport problem and gets its own state — settled as 'granted' it renders
					// "No one else has access yet", indistinguishable from an unshared file.
					const denied = isPermissionError(err) || isMissingError(err)
					if (!cancelled) setShareAccess(denied ? 'denied' : 'error')
					console.error('Failed to load share entries', err)
				} finally {
					if (!cancelled) setLoadingEntries(false)
				}
			})()

			return () => {
				cancelled = true
			}
		},
		[api, open, scopedId]
	)

	React.useEffect(
		function resetShareStateOnFileChange() {
			// A previous file's verdict must not decide this one's body while its own listing is
			// still in flight. No id to ask with: nothing will load, so settle as a refusal
			setShareAccess(scopedId ? 'loading' : 'denied')
			setRefsAccess(scopedId ? 'loading' : 'denied')
			setUserShareEntries([])
			setFileShareEntries([])
			setShareRefs([])
		},
		[scopedId]
	)

	async function listProfiles(q: string) {
		if (!api || !q) return []
		return api.profiles.list({ type: 'person', q })
	}

	async function addPerm(profile: Profile, perm: PermLevel) {
		if (!file || !api || !scopedId) return

		try {
			// createShare creates the share_entry AND emits an FSHR notification
			// for federation (handled server-side). One round-trip, one source of
			// truth.
			const entry = await api.files.createShare(scopedId, {
				subjectType: 'user',
				subjectId: profile.idTag,
				permission: levelToPerm(perm)
			})
			setUserShareEntries((prev) => [
				...prev.filter((e) => e.subjectId.toString() !== profile.idTag),
				entry
			])
			toast.success(t('Permission granted'))
			permissionsChanged()
		} catch (err) {
			console.error('Failed to add permission', err)
			toast.error(t('Failed to grant permission'))
		}
	}

	async function changePerm(idTag: string, newLevel: PermLevel) {
		if (!api || !scopedId) return
		const entry = userShareEntries.find(
			(e) => e.subjectType === 'user' && e.subjectId.toString() === idTag
		)
		if (!entry) return
		// Admin grants are rendered read-only; never let one be rewritten to
		// 'W' by a level toggle — the UI could not grant it back.
		if (isAdminPerm(entry.permission)) return
		const newPerm = levelToPerm(newLevel)
		if (entry.permission === newPerm) return

		try {
			const updated = await api.files.updateShare(scopedId, entry.id, {
				permission: newPerm
			})
			setUserShareEntries((prev) => prev.map((e) => (e.id === entry.id ? updated : e)))
			toast.success(t('Permission updated'))
			permissionsChanged()
		} catch (err) {
			console.error('Failed to update permission', err)
			toast.error(t('Failed to update permission'))
		}
	}

	function permFor(idTag: string): SharePerm {
		const entry = userShareEntries.find(
			(e) => e.subjectType === 'user' && e.subjectId.toString() === idTag
		)
		return toSharePerm(entry?.permission)
	}

	function levelFor(idTag: string): PermLevel {
		return permToLevel(permFor(idTag))
	}

	async function requestRemovePerm(profile: Profile) {
		const ok = await dialog.confirm(
			t('Remove access'),
			t('Remove access for {{name}}?', { name: profile.name || profile.idTag }),
			{ color: 'error', confirmLabel: t('Remove') }
		)
		if (ok) await removePerm(profile.idTag)
	}

	async function removePerm(idTag: string) {
		if (!file || !api || !scopedId) return

		const entry = userShareEntries.find(
			(e) => e.subjectType === 'user' && e.subjectId.toString() === idTag
		)
		if (!entry) return

		try {
			// deleteShare removes the share_entry AND emits the FSHR DEL notification.
			await api.files.deleteShare(scopedId, entry.id)
			setUserShareEntries((prev) => prev.filter((e) => e.id !== entry.id))
			toast.success(t('Permission revoked'))
			permissionsChanged()
		} catch (err) {
			console.error('Failed to remove permission', err)
			toast.error(t('Failed to revoke permission'))
		}
	}

	async function createShareLink() {
		if (!file || !api || !scopedId) return

		setCreatingLink(true)
		setCreateError(null)
		try {
			const ref = await api.refs.create({
				type: 'share.file',
				resourceId: scopedId,
				accessLevel: newLinkAccess,
				description: newLinkLabel || file.fileName,
				expiresAt: neverExpires ? undefined : dateInputToExpiryIso(newLinkExpires),
				count: null
			})
			setShareRefs((refs) => [...refs, ref])
			toast.success(t('Share link created'))
			setNewLinkLabel('')
			setNewLinkExpires('')
			setNeverExpires(true)
			setCreateLinkOpen(false)
			permissionsChanged()
		} catch (err) {
			console.error('Failed to create share link', err)
			const message = shareLinkErrorMessage(err, t)
			setCreateError(message)
			toast.error(message)
		} finally {
			setCreatingLink(false)
		}
	}

	async function requestDeleteShareLink(refId: string) {
		const ok = await dialog.confirm(t('Delete link'), t('Delete this link?'), {
			color: 'error',
			confirmLabel: t('Delete')
		})
		if (ok) await deleteShareLink(refId)
	}

	async function deleteShareLink(refId: string) {
		if (!api) return

		try {
			await api.refs.delete(refId)
			setShareRefs((refs) => refs.filter((r) => r.id !== refId))
			if (editingRefId === refId) cancelEditLink()
			toast.success(t('Share link deleted'))
			permissionsChanged()
		} catch (err) {
			console.error('Failed to delete share link', err)
			toast.error(t('Failed to delete share link'))
		}
	}

	function copyShareLink(code: string) {
		const url = `${shareOrigin.href}/s/${code}`
		navigator.clipboard.writeText(url)
		toast.success(t('Link copied to clipboard'))
	}

	async function changeLinkAccess(ref: Types.Ref, newLevel: LinkLevel) {
		if (!api) return
		if (ref.accessLevel === newLevel) return
		try {
			const updated = await api.refs.update(ref.id, { accessLevel: newLevel })
			setShareRefs((refs) =>
				refs.map((r) =>
					r.id === ref.id ? { ...updated, code: updated.code ?? r.code } : r
				)
			)
			permissionsChanged()
		} catch (err) {
			console.error('Failed to update link access', err)
			// Widening a link is capped by the same grant ceiling creating one is, so the refusal
			// deserves the same explanation rather than a flat "Failed to update".
			toast.error(shareLinkErrorMessage(err, t))
		}
	}

	function refExpiresAtIso(ref: Types.Ref): string | null {
		const d = parseRefDate(ref.expiresAt)
		return d ? d.toISOString() : null
	}

	function beginEditLink(ref: Types.Ref) {
		const exp = refExpiresAtIso(ref)
		setEditDraft({
			description: ref.description ?? '',
			expiresAt: formatRefDate(ref.expiresAt) ?? '',
			neverExpires: exp == null
		})
		setEditingRefId(ref.id)
	}

	function cancelEditLink() {
		setEditingRefId(null)
		setEditDraft({ description: '', expiresAt: '', neverExpires: true })
	}

	async function saveLinkEdits(ref: Types.Ref) {
		if (!api) return
		const patch: Types.UpdateRefRequest = {}

		const draftDescription = editDraft.description
		if (draftDescription !== (ref.description ?? '')) patch.description = draftDescription

		if (!editDraft.neverExpires && editDraft.expiresAt === '') {
			toast.error(t('Pick an expiry date, or check Never'))
			return
		}
		const draftExpires: string | null = editDraft.neverExpires
			? null
			: (dateInputToExpiryIso(editDraft.expiresAt) ?? null)
		const currentExp = refExpiresAtIso(ref)
		if (draftExpires !== currentExp) patch.expiresAt = draftExpires

		if (Object.keys(patch).length === 0) {
			setEditingRefId(null)
			setEditDraft({ description: '', expiresAt: '', neverExpires: true })
			return
		}

		try {
			const updated = await api.refs.update(ref.id, patch)
			setShareRefs((refs) =>
				refs.map((r) =>
					r.id === ref.id ? { ...updated, code: updated.code ?? r.code } : r
				)
			)
			toast.success(t('Link updated'))
			setEditingRefId(null)
			setEditDraft({ description: '', expiresAt: '', neverExpires: true })
			permissionsChanged()
		} catch (err) {
			console.error('Failed to update link', err)
			toast.error(shareLinkErrorMessage(err, t))
		}
	}

	async function requestDeleteEntry(shareId: string) {
		const ok = await dialog.confirm(t('Remove link'), t('Remove this link?'), {
			color: 'error',
			confirmLabel: t('Remove')
		})
		if (ok) await deleteEntry(shareId)
	}

	async function deleteEntry(shareId: string) {
		if (!api || !scopedId) return

		try {
			await api.files.deleteShare(scopedId, shareId)
			setFileShareEntries((entries) => entries.filter((e) => e.id !== shareId))
			toast.success(t('Link removed'))
			permissionsChanged()
		} catch (err) {
			console.error('Failed to delete share entry', err)
			toast.error(t('Failed to remove link'))
		}
	}

	if (!open) return null

	// file.owner is a structural subset of Profile, so it is used as-is.
	const ownerProfile: Profile | null =
		file.owner ??
		(!ownerIdTag
			? null
			: ownerIdTag === auth?.idTag
				? { idTag: ownerIdTag, name: auth.name, profilePic: auth.profilePic }
				: profiles[ownerIdTag])

	// Shared by the editable and the read-only people list below, so the two cannot drift
	const ownerRow = ownerIdTag ? (
		<List>
			<ListItem
				title={
					<HBox gap={2} align="center">
						<ProfileCard
							profile={ownerProfile ?? { idTag: ownerIdTag, name: ownerIdTag }}
							srcTag={profileSrcTag}
							badges={false}
						/>
						{ownerIdTag === auth?.idTag && <Text emphasis="muted">({t('you')})</Text>}
					</HBox>
				}
				trailing={<Badge>{t('Owner')}</Badge>}
			/>
		</List>
	) : null

	const credentialUnavailable = t('Resolving the share address for this file…')
	const today = dayjs().format('YYYY-MM-DD')

	return (
		<>
			<Dialog
				open
				onClose={onClose}
				size="md"
				icon={
					<FileTypeIcon
						contentType={iconContentType(file.contentType, file.fileType)}
						size="md"
						tile={false}
					/>
				}
				title={t('Share')}
				description={file.fileName}
			>
				{file.channel && (
					<Text size="sm" emphasis="muted">
						{t('Sharing gives access even to people outside ~{{room}}.', {
							room: parseChannel(file.channel).name
						})}
					</Text>
				)}
				{/*
					Four states, and they must not be conflated. `resolving`: a token is still
					in flight, so a refusal here would be a lie. `!api` once settled: the
					owner's node could not be reached at all. Then the listing itself, whose
					verdict is the SERVER's: still in flight, or refused.
				*/}
				{resolving ? (
					<LoadingSpinner fill />
				) : !api ? (
					/* Must precede the listing states: with no client the effect never runs,
					   so `shareAccess` would sit at 'loading' and spin forever. */
					<EmptyState
						size="sm"
						color="error"
						description={t(
							'Could not reach the server that holds this file. Please try again.'
						)}
					/>
				) : shareAccess === 'loading' ? (
					<LoadingSpinner fill />
				) : shareAccess === 'denied' ? (
					<EmptyState
						size="sm"
						description={t(
							'You do not have permission to see who this file is shared with.'
						)}
					/>
				) : shareAccess === 'error' ? (
					/* A transport failure is not an empty file: reported as one it reads "No one
					   else has access yet" for a file that may be shared with anyone. */
					<EmptyState
						size="sm"
						color="error"
						description={t(
							'Could not load who this file is shared with. Please try again.'
						)}
					/>
				) : (
					<VBox gap={4}>
						{/* Reader standing: the list is served, the mutating controls are not */}
						{!canShare && (
							<Alert compact color="info">
								{t(
									'You can see who this is shared with, but only the owner can change it.'
								)}
							</Alert>
						)}

						{/* People with access */}
						<VBox gap={1}>
							<Heading level={4} overline>
								{t('People with access')}
							</Heading>

							{!canShare ? (
								<>
									{ownerRow}
									{allPeopleProfiles.length > 0 ? (
										<List>
											{allPeopleProfiles.map((profile) => (
												<ListItem
													key={profile.idTag}
													title={
														<ProfileCard
															profile={profile}
															srcTag={profileSrcTag}
															badges={false}
														/>
													}
													trailing={
														<Badge
															color={
																isAdminPerm(permFor(profile.idTag))
																	? 'warning'
																	: undefined
															}
														>
															{sharePermLabel(
																permFor(profile.idTag),
																t
															)}
														</Badge>
													}
												/>
											))}
										</List>
									) : (
										<Text size="sm" emphasis="muted">
											{t('No one else has access yet')}
										</Text>
									)}
								</>
							) : (
								<ProfileMultiSelect
									variant="list"
									placeholder={t('Add people…')}
									listProfiles={listProfiles}
									value={allPeopleProfiles}
									onAdd={(p) => addPerm(p, defaultAddLevel)}
									onRemove={(p) => removePerm(p.idTag)}
									searchAddon={
										<AccessLevelMenu<PermLevel>
											value={defaultAddLevel}
											onChange={setDefaultAddLevel}
											disabledLevels={disabledLevels}
											ariaLabel={t('Default access for new people')}
										/>
									}
									renderActions={(p) =>
										// An 'A' grant is a standing this picker cannot
										// express; show it as-is rather than offering
										// edits that would silently downgrade it. Its own
										// 'warning' colour, matching DetailsPanel's
										// PermChip - on 'accent' it read as an editor grant.
										isAdminPerm(permFor(p.idTag)) ? (
											<Badge color="warning">{t('Admin')}</Badge>
										) : (
											<AccessLevelMenu<PermLevel>
												value={levelFor(p.idTag)}
												onChange={(lvl) => changePerm(p.idTag, lvl)}
												onRemove={() => requestRemovePerm(p)}
												disabledLevels={disabledLevels}
												ariaLabel={t('Change access for {{name}}', {
													name: p.name || p.idTag
												})}
											/>
										)
									}
									emptyText={t('No one else has access yet')}
								>
									{ownerRow}
								</ProfileMultiSelect>
							)}
						</VBox>

						{/* Anyone with the link */}
						<VBox gap={1}>
							<Heading level={4} overline>
								{t('Anyone with the link')}
							</Heading>

							{shareRefs.length > 0 && (
								<List>
									{shareRefs.map((ref) => {
										const isEditing = editingRefId === ref.id
										const lifecycle = refLifecycle(ref, new Date())
										const isDead = lifecycle !== 'active'
										const formattedExpiry = formatRefDate(ref.expiresAt)
										const expiryText = formattedExpiry
											? `${lifecycle === 'expired' ? t('Expired') : t('Expires')} ${formattedExpiry}`
											: t('Never expires')
										// `ref.id` is the stored hash (or, when `redacted`, an opaque r1~…
										// digest) and addresses edit/delete only. `code` is the credential:
										// the label must never leak it, and Copy is the way to obtain it.
										const usable = canAddressRef(ref, canShare)
										const code = refShareCode(ref, canShare)
										const creator = ref.createdBy
											? (profiles[ref.createdBy]?.name ?? ref.createdBy)
											: undefined
										return (
											<ListItem
												key={ref.id}
												leading={<IcLink />}
												title={ref.description || t('Share link')}
												subtitle={
													creator
														? `${expiryText} · ${t('Created by {{name}}', { name: creator })}`
														: expiryText
												}
												trailing={
													<HBox gap={1} align="center">
														{lifecycle === 'expired' && (
															<Badge color="warning">
																{t('Expired')}
															</Badge>
														)}
														{lifecycle === 'used' && (
															<Badge color="warning">
																{t('Used')}
															</Badge>
														)}
														{/* `refs.update` addresses the ref by its id too, so a
														    redacted row falls back to the read-only badge. A dead
														    link's level cannot be changed either: the backend
														    refuses to resurrect a fully-used ref, and widening an
														    expired one grants nothing. */}
														{/* A level from a newer node stays read-only: editing it
														    through a 3-valued menu would overwrite it. */}
														{usable &&
														!isDead &&
														ref.accessLevel !== 'unknown' ? (
															<AccessLevelMenu<LinkLevel>
																value={ref.accessLevel ?? 'read'}
																onChange={(lvl) =>
																	changeLinkAccess(ref, lvl)
																}
																disabledLevels={disabledLevels}
																ariaLabel={t(
																	'Change access for link'
																)}
															/>
														) : (
															<Badge>
																{sharePermLabel(
																	levelToPerm(
																		linkAccessToPermLevel(
																			ref.accessLevel
																		)
																	),
																	t
																)}
															</Badge>
														)}
														{/* Copy and QR need canManageShares, not canReadShares:
														    the code IS the credential, so handing it out is
														    itself an act of re-sharing. A reader may see that a
														    link exists and at what level, never its value.
														    The server withholding `code` (and digesting the id
														    when `redacted`) outranks the local predicate: the
														    id is a hash and builds no working URL or QR.
														    `shareOrigin.trusted` is the third gate: until the
														    tenant's real app domain lands, the only origin we
														    have is our own, and /s/:code resolves against the
														    origin's tenant — that URL would 404 for the
														    recipient. A dead link's URL is dead too. */}
														{code && !isDead && (
															<>
																<Button
																	variant="ghost"
																	size="sm"
																	icon={<IcCopy />}
																	aria-label={t('Copy link')}
																	disabled={!shareOrigin.trusted}
																	disabledReason={
																		credentialUnavailable
																	}
																	onClick={() =>
																		copyShareLink(code)
																	}
																/>
																<Button
																	variant="ghost"
																	size="sm"
																	icon={<IcQrCode />}
																	aria-label={t('Show QR code')}
																	disabled={!shareOrigin.trusted}
																	disabledReason={
																		credentialUnavailable
																	}
																	onClick={() =>
																		setQrCodeUrl(
																			`${shareOrigin.href}/s/${code}`
																		)
																	}
																/>
															</>
														)}
														{/* Edit/delete address the ref BY its id, which a
														    redacted digest is not: both calls would 404. They
														    need no origin, and they stay on DEAD rows too —
														    deleting one, or pushing its expiry forward, is the
														    only thing left to do with it. */}
														{usable && (
															<Menu
																trigger={
																	<Button
																		variant="ghost"
																		size="sm"
																		icon={<IcMore />}
																		aria-label={t(
																			'More actions'
																		)}
																	/>
																}
															>
																<MenuItem
																	icon={<IcEdit />}
																	label={t('Edit link details')}
																	onClick={() =>
																		isEditing
																			? cancelEditLink()
																			: beginEditLink(ref)
																	}
																/>
																<MenuItem
																	icon={<IcDelete />}
																	color="error"
																	label={t('Delete link')}
																	onClick={() =>
																		requestDeleteShareLink(
																			ref.id
																		)
																	}
																/>
															</Menu>
														)}
													</HBox>
												}
											>
												{isEditing && (
													<Panel
														className="mb-2"
														onKeyDown={(e) => {
															if (e.key === 'Escape') {
																e.stopPropagation()
																e.preventDefault()
																cancelEditLink()
															}
														}}
													>
														<VBox gap={2}>
															<Field
																label={t('Label')}
																orientation="horizontal"
															>
																<Input
																	value={editDraft.description}
																	onChange={(e) =>
																		setEditDraft((d) => ({
																			...d,
																			description:
																				e.target.value
																		}))
																	}
																/>
															</Field>
															<HBox gap={2} align="center">
																<Field
																	label={t('Expires')}
																	orientation="horizontal"
																	className="flex-fill"
																>
																	<Input
																		type="date"
																		value={editDraft.expiresAt}
																		onChange={(e) =>
																			setEditDraft((d) => ({
																				...d,
																				expiresAt:
																					e.target.value,
																				neverExpires: e
																					.target.value
																					? false
																					: d.neverExpires
																			}))
																		}
																		disabled={
																			editDraft.neverExpires
																		}
																		min={today}
																	/>
																</Field>
																<Toggle
																	label={t('Never')}
																	checked={editDraft.neverExpires}
																	onChange={(e) =>
																		setEditDraft((d) => ({
																			...d,
																			neverExpires:
																				e.target.checked,
																			expiresAt: e.target
																				.checked
																				? ''
																				: d.expiresAt
																		}))
																	}
																/>
															</HBox>
															<HBox gap={2} justify="end">
																<Button onClick={cancelEditLink}>
																	{t('Cancel')}
																</Button>
																<Button
																	color="primary"
																	onClick={() =>
																		saveLinkEdits(ref)
																	}
																>
																	{t('Save')}
																</Button>
															</HBox>
														</VBox>
													</Panel>
												)}
											</ListItem>
										)
									})}
								</List>
							)}

							{/* An empty list is only one of three reasons nothing is here, and the
							    other two are not "no share links yet". */}
							{shareRefs.length === 0 && !loadingRefs && (
								<Text size="sm" emphasis="muted">
									{refsAccess === 'denied'
										? t(
												"You do not have permission to see this file's share links."
											)
										: refsAccess === 'error'
											? t(
													"Could not load this file's share links. Please try again."
												)
											: t('No share links yet')}
								</Text>
							)}

							{/* Create link disclosure */}
							{canShare && (
								<Disclosure
									variant="panel"
									icon={<IcAdd />}
									summary={t('Create share link')}
									open={createLinkOpen}
									onToggle={setCreateLinkOpen}
								>
									<VBox gap={2}>
										<Field label={t('Access')} orientation="horizontal">
											<NativeSelect
												value={newLinkAccess}
												onChange={(e) =>
													setNewLinkAccess(e.target.value as LinkLevel)
												}
											>
												{/* Same `disabledLevels` the per-row menus get:
												    an immutable file has no editor level, and
												    the grant ceiling caps what we may mint at
												    what we hold. */}
												<option value="read">{t('Viewer')}</option>
												{!disabledLevels.includes('COMMENT') && (
													<option value="comment">
														{t('Commenter')}
													</option>
												)}
												{!disabledLevels.includes('WRITE') && (
													<option value="write">{t('Editor')}</option>
												)}
											</NativeSelect>
										</Field>

										<Field label={t('Label')} orientation="horizontal">
											<Input
												placeholder={t('e.g. For review, Public access...')}
												value={newLinkLabel}
												onChange={(e) => setNewLinkLabel(e.target.value)}
											/>
										</Field>

										<HBox gap={2} align="center">
											<Field
												label={t('Expires')}
												orientation="horizontal"
												className="flex-fill"
											>
												<Input
													type="date"
													value={newLinkExpires}
													onChange={(e) => {
														setNewLinkExpires(e.target.value)
														if (e.target.value) setNeverExpires(false)
													}}
													disabled={neverExpires}
													min={today}
												/>
											</Field>
											<Toggle
												label={t('Never')}
												checked={neverExpires}
												onChange={(e) => {
													setNeverExpires(e.target.checked)
													if (e.target.checked) setNewLinkExpires('')
												}}
											/>
										</HBox>

										{createError && (
											<Alert compact color="error">
												{createError}
											</Alert>
										)}

										<HBox>
											<Button
												color="primary"
												onClick={createShareLink}
												loading={creatingLink}
											>
												{creatingLink ? t('Creating...') : t('Create Link')}
											</Button>
										</HBox>
									</VBox>
								</Disclosure>
							)}
						</VBox>

						{/* Embedded in (collapsible footer) */}
						{fileShareEntries.length > 0 && (
							<Disclosure
								variant="ghost"
								summary={t('Used in {{count}} documents', {
									count: fileShareEntries.length
								})}
							>
								<List>
									{fileShareEntries.map((entry) => {
										const f = formatRefDate(entry.expiresAt)
										return (
											<ListItem
												key={entry.id}
												leading={
													<FileTypeIcon
														contentType={iconContentType(
															entry.subjectContentType,
															entry.subjectFileType
														)}
														size="sm"
														tile={false}
													/>
												}
												title={entry.subjectFileName || entry.subjectId}
												subtitle={`${sharePermLabel(
													toSharePerm(entry.permission),
													t
												)}${f ? ` · ${t('Expires')} ${f}` : ''}`}
												trailing={
													canShare && (
														<Button
															variant="ghost"
															size="sm"
															icon={<IcDelete />}
															aria-label={t('Remove link')}
															onClick={() =>
																requestDeleteEntry(entry.id)
															}
														/>
													)
												}
											/>
										)
									})}
								</List>
								{loadingEntries && (
									<Text size="sm" emphasis="muted">
										{t('Loading...')}
									</Text>
								)}
							</Disclosure>
						)}
					</VBox>
				)}
			</Dialog>

			<QRCodeDialog value={qrCodeUrl} onClose={() => setQrCodeUrl(undefined)} />
		</>
	)
}

// vim: ts=4
