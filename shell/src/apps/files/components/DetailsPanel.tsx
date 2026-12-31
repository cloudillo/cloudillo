// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { formatFileSize, getFileUrl, isLiveDoc } from '@cloudillo/core'
import {
	Breadcrumbs,
	Button,
	DescriptionList,
	type DescriptionListItem,
	FileTypeIcon,
	HBox,
	Heading,
	IcEdit,
	IcMore,
	IconText,
	IcPin,
	IcShare,
	IcView,
	Image,
	Menu,
	MenuItem,
	Panel,
	Text,
	useAuth,
	VBox
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { useCurrentContextIdTag } from '../../../context/index.js'
import { IcStar, IcUnstar } from '../../../icons.js'
import { useFileAccess } from '../hooks/useFileAccess.js'
import { type FileOwnerScopeOverride, useFileOwnerScope } from '../hooks/useFileOwnerScope.js'
import type { File, FileOps } from '../types.js'
import {
	canRestoreOriginal,
	canWrite,
	contentTypeLabel,
	formatRelativeTime,
	getVisibilityDropdownOptions,
	getVisibilityIcon,
	getVisibilityLabel,
	iconContentType,
	toAppAccess
} from '../utils.js'
import { AccessList } from './AccessList.js'
import { LocationChip } from './LocationChip.js'
import { TagsCell } from './TagsCell.js'
import { VersionsPanel } from './VersionsPanel.js'

// Abbreviate deeply nested paths so they stay on one line.
const MAX_INLINE_SEGMENTS = 4

interface PathBreadcrumbProps {
	path: { id: string; name: string }[] | undefined
	parentId: string | null | undefined
	onNavigate?: (folderId: string | null) => void
}

function PathBreadcrumb({ path, parentId, onNavigate }: PathBreadcrumbProps) {
	const { t } = useTranslation()

	// Loading: path lookup still in flight for a non-root file.
	if (path === undefined && parentId) {
		return <Text emphasis="muted">{t('Loading…')}</Text>
	}

	// Empty path on a non-root file means the lookup failed
	// (e.g. parent deleted) — distinguish from the genuine
	// root case where parentId is explicitly null.
	if (path && path.length === 0 && parentId) {
		return <Text emphasis="muted">{t('Unknown')}</Text>
	}

	const items = [
		{ label: t('Files'), onClick: onNavigate ? () => onNavigate(null) : undefined },
		...(path ?? []).map((seg) => ({
			label: seg.name,
			onClick: onNavigate ? () => onNavigate(seg.id) : undefined
		}))
	]

	return <Breadcrumbs items={items} maxItems={MAX_INLINE_SEGMENTS + 1} label={t('Location')} />
}

interface DetailsPanelProps {
	className?: string
	file: File
	fileOps: FileOps
	onShare?: (file: File) => void
	onNavigateToFolder?: (folderId: string | null) => void
	// When the panel describes a file from a remote share, the list-source
	// API (the share owner's server) is the only one that can resolve the
	// file's path. Local API would return empty → "Unknown". Falls back to
	// the context-aware API when not supplied. Carries the browsed tenant and
	// our roles there too — the node and the standing that gates it must agree.
	ownerScope?: FileOwnerScopeOverride
	/** A tag chip's label was clicked: filter the list by it */
	onTagClick?: (tag: string) => void
}

export function DetailsPanel({
	file,
	fileOps,
	onShare,
	onNavigateToFolder,
	ownerScope,
	onTagClick
}: DetailsPanelProps) {
	const { t } = useTranslation()
	const contextIdTag = useCurrentContextIdTag()
	const [auth] = useAuth()

	// Which node holds this file and whose roles decide what we may do with it. Shared with the
	// ShareDialog this panel opens - see useFileOwnerScope for why they must not derive it twice.
	const scope = useFileOwnerScope(file, ownerScope)
	const { api, isCrossOwner, upstreamIdTag, scopedId } = scope
	// `resolving` is not enough: the owner branch of canManageFile needs no roles, so an own file
	// reads as manageable while `api` is still null. Requiring the client too is what stops the
	// affordance rendering before the node it targets exists.
	const scopeReady = !scope.resolving && !!scope.api
	// Off the scope, i.e. from whichever node `api` points at - never the active context.
	const canManage = scopeReady && scope.canManageFile
	// Same cross-owner exclusion as Visibility below: a placed row's file_id names a row on two
	// nodes, so we do not offer a write we cannot route.
	const canRename = canManage && !isCrossOwner
	const canRestore = canRestoreOriginal(file, {
		remote: !!ownerScope,
		host: contextIdTag,
		authIdTag: auth?.idTag,
		roles: scope.scopeRoles
	})
	// Who has access, shaped by the backend to our own level - the same list the bar's access
	// popover shows. Copy/QR per link and "Used in N documents" live in ShareDialog only.
	const { access, error: accessError } = useFileAccess(file, ownerScope)
	const [filePath, setFilePath] = React.useState<{ id: string; name: string }[] | undefined>(
		file.path
	)
	// Intentionally per-panel: cache dies with the details overlay (panel
	// unmounts on navigate/close), so unbounded growth isn't a concern.
	const pathCacheRef = React.useRef<Map<string, { id: string; name: string }[]>>(new Map())

	const isImage = file.contentType?.startsWith('image/')
	const isFolder = file.fileType === 'FLDR'

	React.useEffect(
		function loadFilePath() {
			if (!api) return

			// Key by api source so switching between local/remote with the
			// same id doesn't return a path from the wrong context.
			const cacheKey = `${ownerScope ? 'remote' : isCrossOwner ? `upstream:${upstreamIdTag}` : 'local'}:${scopedId}`

			// Use path already on the file if present (from an include=path listing).
			if (file.path) {
				pathCacheRef.current.set(cacheKey, file.path)
				setFilePath(file.path)
				return
			}

			if (!scopedId) {
				setFilePath([])
				return
			}

			// Hit the per-selection cache before issuing a request.
			const cached = pathCacheRef.current.get(cacheKey)
			if (cached) {
				setFilePath(cached)
				return
			}

			setFilePath(undefined)
			let cancelled = false

			;(async function () {
				try {
					const results = await api.files.list({ contentId: scopedId, include: ['path'] })
					if (cancelled) return
					const fetched = results[0]?.path ?? []
					pathCacheRef.current.set(cacheKey, fetched)
					setFilePath(fetched)
				} catch (err) {
					console.error('Failed to load file path', err)
					if (!cancelled) setFilePath([])
				}
			})()

			return () => {
				cancelled = true
			}
		},
		[api, ownerScope, isCrossOwner, upstreamIdTag, scopedId, file.path]
	)

	// Earlier contents of a BLOB entry. The backend serves them to writers only, and only on the
	// owner's node, so cross-owner rows get no section (same exclusion as Visibility).
	const showVersions =
		file.fileType === 'BLOB' && canWrite(file.accessLevel) && !isCrossOwner && !!api

	const VisibilityIcon = getVisibilityIcon(file.visibility ?? 'direct')

	// The host that serves the thumbnail is the one holding the blob - the upstream node for a
	// mirrored row, otherwise whichever tenant the scope points at.
	const thumbIdTag = upstreamIdTag || scope.scopeIdTag || contextIdTag
	const thumbId = isImage ? file.contentId : file.variantId
	const thumbSrc = thumbId && thumbIdTag ? getFileUrl(thumbIdTag, thumbId, 'vis.sd') : undefined

	const where: DescriptionListItem[] = [
		{
			key: 'location',
			term: t('Folder'),
			description: (
				<PathBreadcrumb
					path={filePath}
					parentId={file.parentId}
					onNavigate={onNavigateToFolder}
				/>
			)
		},
		...(file.channel
			? [
					{
						key: 'room',
						term: t('Room'),
						description: <LocationChip file={file} roomOnly />
					}
				]
			: []),
		{
			key: 'visibility',
			term: t('Visibility'),
			description:
				canManage && !isCrossOwner && fileOps.setVisibility ? (
					<Menu
						trigger={
							<Button variant="soft" icon={<VisibilityIcon />} caret>
								{getVisibilityLabel(t, file.visibility ?? 'direct')}
							</Button>
						}
					>
						{getVisibilityDropdownOptions(t).map((opt) => {
							const OptionIcon = opt.icon
							return (
								<MenuItem
									key={opt.value ?? 'null'}
									icon={<OptionIcon />}
									label={opt.label}
									checked={(file.visibility ?? 'direct') === opt.value}
									// Cross-owner rows never reach this branch: a Pin/Place row
									// reuses the SOURCE's file_id (cloudillo-rs handler.rs:1707),
									// so which node owns a placed row's mutable state is
									// unresolved. Until it is, they stay read-only.
									onClick={() =>
										fileOps.setVisibility!(file.id, opt.value, api ?? undefined)
									}
								/>
							)
						})}
					</Menu>
				) : (
					<IconText icon={<VisibilityIcon />}>
						{getVisibilityLabel(t, file.visibility ?? 'direct')}
					</IconText>
				)
		},
		...(file.owner?.name
			? [{ key: 'owner', term: t('Owner'), description: file.owner.name }]
			: [])
	]

	const dim = file.extra?.dim
	const sizeLabel = formatFileSize(file)
	const isLive = isLiveDoc(file)
	const info: DescriptionListItem[] = [
		...(sizeLabel
			? [
					{
						key: 'size',
						term: t('Size'),
						description: isLive ? (
							<VBox>
								<Text>{sizeLabel}</Text>
								<Text size="sm" emphasis="muted">
									{t('Approximate, updated after editing')}
								</Text>
							</VBox>
						) : (
							sizeLabel
						)
					}
				]
			: []),
		...(dim
			? [{ key: 'dim', term: t('Dimensions'), description: `${dim[0]} × ${dim[1]}` }]
			: []),
		{ key: 'created', term: t('Created'), description: formatRelativeTime(file.createdAt) },
		...(file.userData?.modifiedAt
			? [
					{
						key: 'modified',
						term: t('Last edited'),
						description: formatRelativeTime(file.userData.modifiedAt)
					}
				]
			: []),
		...(file.userData?.accessedAt
			? [
					{
						key: 'accessed',
						term: t('Last opened'),
						description: formatRelativeTime(file.userData.accessedAt)
					}
				]
			: [])
	]
	const subtitle = [contentTypeLabel(t, file.contentType, file.fileType), sizeLabel]
		.filter(Boolean)
		.join(' · ')

	return (
		<VBox gap={2}>
			{/* Header — subject of the panel — and quick-actions toolbar */}
			<Panel>
				{thumbSrc && (
					<Image
						src={thumbSrc}
						alt={file.fileName}
						aspect={4 / 3}
						fit="contain"
						className="mb-2"
					/>
				)}
				<HBox gap={3} align="center">
					{!thumbSrc && (
						<FileTypeIcon
							contentType={iconContentType(file.contentType, file.fileType)}
							size="lg"
						/>
					)}
					<VBox className="flex-fill w-min-0">
						<Heading level={2} size="lg" className="text-truncate">
							{file.fileName}
						</Heading>
						{subtitle && (
							<Text size="sm" emphasis="muted">
								{subtitle}
							</Text>
						)}
					</VBox>
				</HBox>

				{/* Quick actions toolbar */}
				<HBox gap={1} className="mt-2">
					{!isFolder && (
						<Button
							variant="ghost"
							icon={canWrite(file.accessLevel) ? <IcEdit /> : <IcView />}
							aria-label={t('Open')}
							onClick={() => fileOps.openFile(file.id, toAppAccess(file.accessLevel))}
						/>
					)}
					<Button
						variant="ghost"
						className="star-toggle"
						icon={file.userData?.starred ? <IcUnstar /> : <IcStar />}
						pressed={!!file.userData?.starred}
						aria-label={file.userData?.starred ? t('Starred') : t('Star')}
						onClick={() => fileOps.toggleStarred?.(file.id)}
					/>
					<Button
						variant="ghost"
						icon={<IcPin />}
						pressed={!!file.userData?.pinned}
						aria-label={file.userData?.pinned ? t('Pinned') : t('Pin')}
						onClick={() => fileOps.togglePinned?.(file.id)}
					/>
					{(canRename || canRestore) && (
						<Menu
							trigger={
								<Button
									variant="ghost"
									icon={<IcMore />}
									aria-label={t('More actions')}
									className="ms-auto"
								/>
							}
						>
							{canRename && (
								<MenuItem
									label={t('Rename...')}
									onClick={() => fileOps.renameFile(file.id)}
								/>
							)}
							{canRestore && (
								<MenuItem
									label={t('Restore original')}
									onClick={() => fileOps.doRestoreOriginal?.(file.id)}
								/>
							)}
						</Menu>
					)}
				</HBox>
			</Panel>

			<Panel title={t('Tags')} headingLevel={3}>
				{/* Tag writes go to the active context's client, so a cross-owner row is
				    read-only here rather than routed to the owner's node. */}
				<TagsCell
					entryId={file.id}
					tags={file.tags}
					editable={canManage && !isCrossOwner}
					setTags={(tags) => fileOps.setFile?.({ ...file, tags })}
					onTagClick={onTagClick}
				/>
			</Panel>

			<Panel title={t('Location')} headingLevel={3}>
				<DescriptionList items={where} />
			</Panel>

			<Panel title={t('Info')} headingLevel={3}>
				<DescriptionList items={info} />
			</Panel>

			<Panel
				title={t('Sharing')}
				headingLevel={3}
				actions={
					// A reader may OPEN the dialog - it renders a complete read-only variant.
					// Only the label changes.
					onShare && (
						<Button size="sm" icon={<IcShare />} onClick={() => onShare(file)}>
							{access?.canManage ? t('Manage sharing') : t('View sharing')}
						</Button>
					)
				}
			>
				{access ? (
					<AccessList access={access} onNavigateToFolder={onNavigateToFolder} />
				) : (
					<Text size="sm" emphasis="muted">
						{accessError
							? t('Could not load who has access. Please try again.')
							: t('Loading…')}
					</Text>
				)}
			</Panel>

			{showVersions && api && (
				<VersionsPanel key={file.id} file={file} fileOps={fileOps} api={api} />
			)}
		</VBox>
	)
}

// vim: ts=4
