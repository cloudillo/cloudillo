// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { effectiveContentType, isLiveDoc } from '@cloudillo/core'
import {
	Badge,
	BadgeAnchor,
	Button,
	FileTypeIcon,
	HBox,
	IcDownload,
	IcEdit,
	IcFileError,
	IcGoTo,
	IcInfo,
	IcNoAccess,
	Icon,
	IcSortAsc,
	IcSortDesc,
	IcUnsynced,
	IcView,
	Image,
	InlineEditForm,
	List,
	ListItem,
	ProfilePicture,
	Tag,
	Text,
	useAuth,
	useToast,
	VBox
} from '@cloudillo/react'
import { useAtom } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { useCurrentContextIdTag } from '../../../context/index.js'
import { IcPinned, IcProcessing, IcReadOnly, IcStar, IcUnstar } from '../../../icons.js'
import { useAppConfig } from '../../../utils.js'
import { isViewerSupported, triggerFileDownload } from '../../viewer/MediaViewer.js'
import { type FilesSortField, nextSort, sortAtom } from '../atoms.js'
import type { File, FileOps, ViewMode } from '../types.js'
import { isFileProcessing, MANAGED_FOLDER_ID, TRASH_FOLDER_ID } from '../types.js'
import {
	canWrite,
	contentTypeLabel,
	type FileDateField,
	formatRelativeTime,
	getDateForField,
	getSmartTimestamp,
	getThumbUrl,
	getVisibilityIcon,
	getVisibilityLabel,
	iconContentType,
	isKeptOriginal,
	toAppAccess
} from '../utils.js'
import { FileSize } from './FileSize.js'
import { FormatTag } from './FormatTag.js'
import { LocationChip } from './LocationChip.js'

interface ItemCardProps {
	className?: string
	selected?: boolean
	file: File
	isDirty?: boolean
	/** In a format below the one its node writes */
	outdated?: boolean
	/** The node that serves the row; the active context by default */
	nodeIdTag?: string
	onClick?: (file: File, event: React.MouseEvent) => void
	onDoubleClick?: (file: File) => void
	onContextMenu?: (file: File, position: { x: number; y: number }) => void
	onInfoClick?: (file: File) => void
	renameFileId?: string
	renameFileName?: string
	fileOps: FileOps
	viewMode?: ViewMode
	showParentChip?: boolean
	/** The timestamp the Date column shows (it follows the list's sort) */
	dateField?: FileDateField
	/** List columns shown (`useListColumns`); a field without its column goes in the subtitle */
	cols?: number
}

// List width (rem) from which each column shows: Date, + Size, + Owner, + Type.
// Each leaves the name roughly 10rem or more beside the columns and status icons.
const COL_REM = [32, 40, 50, 60]

/**
 * How many list columns fit `el`'s width (0–4). Measured in JS rather than by container queries
 * so each field renders once, either as a column or in the subtitle.
 */
export function useListColumns(el: HTMLElement | null): number {
	const [cols, setCols] = React.useState(0)
	React.useLayoutEffect(() => {
		if (!el || typeof ResizeObserver === 'undefined') return
		const check = () => {
			const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
			const w = el.clientWidth / rem
			setCols(COL_REM.filter((min) => w >= min).length)
		}
		check()
		const ro = new ResizeObserver(check)
		ro.observe(el)
		return () => ro.disconnect()
	}, [el])
	return cols
}

export const ItemCard = React.memo(function ItemCard({
	className,
	selected,
	file,
	isDirty,
	outdated,
	nodeIdTag,
	onClick,
	onDoubleClick,
	onContextMenu,
	onInfoClick,
	renameFileId,
	renameFileName,
	fileOps,
	viewMode = 'browse',
	showParentChip = false,
	dateField = 'modified',
	cols = 0
}: ItemCardProps) {
	const [auth] = useAuth()
	const { t } = useTranslation()
	const contextIdTag = useCurrentContextIdTag()
	const [appConfig] = useAppConfig()
	const toast = useToast()

	const isFolder = file.fileType === 'FLDR'
	const isInTrash = viewMode === 'trash' || file.parentId === TRASH_FOLDER_ID
	const isManagedView = viewMode === 'managed' || file.parentId === MANAGED_FOLDER_ID
	const isRenaming = renameFileName !== undefined && file.id === renameFileId

	function handleDoubleClick(_evt: React.MouseEvent) {
		if (isFolder) {
			onDoubleClick?.(file)
		} else {
			fileOps.openFile(file.id, toAppAccess(file.accessLevel))
		}
	}

	function handleContextMenu(evt: React.MouseEvent) {
		evt.preventDefault()
		onContextMenu?.(file, { x: evt.clientX, y: evt.clientY })
	}

	function handleInfoClick(evt: React.MouseEvent) {
		evt.stopPropagation()
		onInfoClick?.(file)
	}

	// Long-press timer for opening in read mode
	const longPressTimer = React.useRef<number | null>(null)
	const longPressTriggered = React.useRef(false)

	function handleOpenTouchStart() {
		// Long-press enables read-only fallback for files that open in write mode
		// by default — that's anything with explicit write access plus the
		// unknown-access case (we'll try write and let the backend downgrade).
		if (isFolder || (file.accessLevel && !canWrite(file.accessLevel))) return
		longPressTriggered.current = false
		longPressTimer.current = window.setTimeout(() => {
			longPressTriggered.current = true
			fileOps.openFile(file.id, 'read')
		}, 500)
	}

	function handleOpenTouchEnd() {
		if (longPressTimer.current !== null) {
			clearTimeout(longPressTimer.current)
			longPressTimer.current = null
		}
	}

	function downloadFile() {
		if (isFileProcessing(file)) {
			toast.warning(t('This file is still being processed — please try again in a moment.'))
			return
		}
		const idTag = contextIdTag ?? auth?.idTag
		if (idTag && file.contentId)
			triggerFileDownload(idTag, file.contentId, file.fileName, () =>
				toast.error(t('Download failed. Please try again.'))
			)
	}

	function handleOpenClick(evt: React.MouseEvent) {
		evt.stopPropagation()
		// Prevent click if long-press already triggered
		if (longPressTriggered.current) {
			longPressTriggered.current = false
			return
		}
		if (isFolder) {
			onDoubleClick?.(file)
		} else if (downloadOnly) {
			downloadFile()
		} else {
			fileOps.openFile(file.id, toAppAccess(file.accessLevel))
		}
	}

	const isPinned = file.userData?.pinned ?? false
	const isStarred = file.userData?.starred ?? false
	const isLive = isLiveDoc(file)
	// Download-only: a stored blob with no registered viewer for its content type.
	// These get a download icon/action instead of the misleading "view" eye.
	const hasAppHandler = !!appConfig?.mime[effectiveContentType(file.contentType, file.fileName)]
	const downloadOnly =
		!isFolder &&
		!isLive &&
		file.accessLevel !== 'none' &&
		!hasAppHandler &&
		!isViewerSupported(file.contentType, file.fileName) &&
		(!file.fileType || file.fileType === 'BLOB')
	const smartTimestamp = getSmartTimestamp(file)
	const isProcessing = isFileProcessing(file)
	const thumbSrc = getThumbUrl(file, nodeIdTag ?? contextIdTag)
	const typeIcon = (
		<FileTypeIcon contentType={iconContentType(file.contentType, file.fileType)} size="md" />
	)
	const isBroken = !!file.brokenAt
	const brokenSubtitle = !isBroken
		? null
		: file.brokenReason === 'revoked'
			? t('No longer shared with you by {{idTag}}.', { idTag: file.upstream?.idTag ?? '' })
			: file.brokenReason === 'deleted'
				? t('The owner deleted this file.')
				: t("{{host}} couldn't be reached. We'll keep trying.", {
						host: file.upstream?.idTag ?? ''
					})

	function handleStarClick(evt: React.MouseEvent) {
		evt.stopPropagation()
		fileOps.toggleStarred?.(file.id)
	}

	const isDirect = !file.visibility || file.visibility === 'direct'
	// Prefer the upstream node — on a mirrored (pinned/placed) row it is the
	// meaningful "from where" signal, and it is never the active context.
	// Otherwise attribute to the owner.
	const attribution = file.upstream ?? file.owner
	const showAttribution = !!attribution && attribution.idTag !== contextIdTag
	const editable = isLive && (canWrite(file.accessLevel) || !file.accessLevel)
	const typeLabel = contentTypeLabel(t, file.contentType, file.fileType)
	const ownerEl = showAttribution && attribution && (
		<>
			{/* The listing came from the active context, which holds the blob. */}
			<ProfilePicture profile={attribution} tiny srcTag={contextIdTag ?? auth?.idTag} />
			<Text truncate>{attribution.name || `@${attribution.idTag}`}</Text>
		</>
	)

	return (
		<ListItem
			className={className}
			size="sm"
			selected={selected}
			data-file-id={file.id}
			data-source-context={contextIdTag ?? undefined}
			onClick={
				isRenaming
					? undefined
					: (evt) => onClick?.(file, evt as unknown as React.MouseEvent)
			}
			onDoubleClick={handleDoubleClick}
			onContextMenu={handleContextMenu}
			leading={
				<BadgeAnchor
					position="top-start"
					badge={
						isPinned ? (
							<Icon as={IcPinned} size="sm" color="primary" label={t('Pinned')} />
						) : undefined
					}
				>
					<BadgeAnchor
						badge={
							isLive ? (
								<Badge dot color="success" aria-label={t('Live document')} />
							) : undefined
						}
					>
						<Text className="files-thumb">
							{thumbSrc ? (
								<Image
									src={thumbSrc}
									alt=""
									aspect={1}
									fit="cover"
									fallback={typeIcon}
								/>
							) : (
								typeIcon
							)}
						</Text>
					</BadgeAnchor>
				</BadgeAnchor>
			}
			title={
				isRenaming ? (
					<InlineEditForm
						value={renameFileName}
						onSave={(newName) => fileOps.doRenameFile(file.id, newName)}
						onCancel={() => fileOps.renameFile(undefined)}
						size="small"
					/>
				) : (
					file.fileName
				)
			}
			subtitle={
				<VBox gap={1}>
					{/* Meta line: the fields whose column does not show (`cols`) */}
					<HBox gap={2} align="center" className="files-meta">
						{cols < 1 && (
							<Text>
								{smartTimestamp.label && <Text>{t(smartTimestamp.label)} </Text>}
								{smartTimestamp.time}
							</Text>
						)}
						{cols < 2 && <FileSize file={file} />}
						{cols < 4 && typeLabel && <Text>{typeLabel}</Text>}
						{showParentChip && (
							<LocationChip file={file} roomOnly={isInTrash || isManagedView} />
						)}
						{cols < 3 && ownerEl && (
							<HBox gap={1} align="center" fill>
								{ownerEl}
							</HBox>
						)}
					</HBox>
					{/* Tombstone subtitle */}
					{brokenSubtitle && (
						<Text size="sm" emphasis="muted">
							{brokenSubtitle}
						</Text>
					)}
					{/* Tags (read-only on card) */}
					{!isFolder && file.tags && file.tags.length > 0 && (
						<HBox gap={1} align="center" wrap>
							{file.tags.slice(0, 3).map((tag) => (
								<Tag key={tag} size="sm">
									#{tag}
								</Tag>
							))}
							{file.tags.length > 3 && (
								<Text size="sm" emphasis="muted">
									+{file.tags.length - 3}
								</Text>
							)}
						</HBox>
					)}
				</VBox>
			}
			meta={
				<HBox gap={3} align="center">
					<HBox gap={1} align="center">
						{/* Direct is the default, so only a wider visibility earns an icon */}
						{!isDirect && (
							<Icon
								as={getVisibilityIcon(file.visibility ?? 'unknown')}
								label={getVisibilityLabel(t, file.visibility ?? 'unknown')}
							/>
						)}
						{isBroken && (
							<Icon as={IcFileError} color="warning" label={brokenSubtitle ?? ''} />
						)}
						{!isBroken && isProcessing && (
							<Icon
								as={IcProcessing}
								label={t('Still processing — available shortly')}
							/>
						)}
						{/* 'none' is shown once, by the lock on the open button */}
						{!isFolder &&
							file.accessLevel &&
							file.accessLevel !== 'none' &&
							!canWrite(file.accessLevel) && (
								<Icon as={IcReadOnly} label={t('Read only')} />
							)}
						{isDirty && (
							<Icon
								as={IcUnsynced}
								color="warning"
								label={t('Has unsynced local edits')}
							/>
						)}
						{(isKeptOriginal(file) || outdated) && (
							<FormatTag kept={isKeptOriginal(file)} />
						)}
					</HBox>
					{/* Columns come after the variable-width status icons, so they stay aligned */}
					{cols >= 1 && (
						<Text className="files-col-date">
							{formatRelativeTime(getDateForField(file, dateField))}
						</Text>
					)}
					{cols >= 2 &&
						(file.size == null ? (
							<Text className="files-col-size">—</Text>
						) : (
							<FileSize file={file} className="files-col-size" />
						))}
					{cols >= 4 && <Text className="files-col-type">{typeLabel}</Text>}
					{cols >= 3 && (
						<HBox gap={1} align="center" className="files-col-owner">
							{ownerEl}
						</HBox>
					)}
				</HBox>
			}
			trailing={
				<HBox gap={1} align="center">
					{!isInTrash && !isManagedView && (
						<Button
							variant="ghost"
							size="sm"
							className={isStarred ? 'star-toggle' : 'star-toggle sm-hide'}
							icon={isStarred ? <IcUnstar /> : <IcStar />}
							pressed={isStarred}
							onClick={handleStarClick}
							aria-label={isStarred ? t('Unstar') : t('Star')}
						/>
					)}
					{/* Info button (lg has the details column; the only way to details below lg) */}
					{!isInTrash && onInfoClick && (
						<Button
							variant="ghost"
							className="lg-hide"
							icon={<IcInfo />}
							onClick={handleInfoClick}
							aria-label={t('Show details')}
						/>
					)}
					{/* Open button (for mobile touch and clarity) */}
					{/* Long-press on files with write access opens in read mode */}
					{/* Icon changes based on access level: pencil=edit, eye=view, lock=none */}
					{!isInTrash && (
						<Button
							variant="ghost"
							onClick={handleOpenClick}
							onTouchStart={handleOpenTouchStart}
							onTouchEnd={handleOpenTouchEnd}
							onTouchCancel={handleOpenTouchEnd}
							icon={
								isFolder ? (
									<IcGoTo />
								) : file.accessLevel === 'none' ? (
									<IcNoAccess />
								) : editable ? (
									<IcEdit />
								) : downloadOnly ? (
									<IcDownload />
								) : (
									<IcView />
								)
							}
							aria-label={
								isFolder
									? t('Open folder')
									: file.accessLevel === 'none'
										? t('No access')
										: editable
											? t('Edit (hold for view mode)')
											: downloadOnly
												? t('Download')
												: t('View')
							}
						/>
					)}
				</HBox>
			}
		/>
	)
})

/** The list's column header, for the `cols` columns shown (none: no header). Name, Date and
 *  Size sort; under the Recent finder the sort is fixed, so all are plain text. */
export function ItemListHeader({ dateField, cols }: { dateField: FileDateField; cols: number }) {
	const { t } = useTranslation()
	const [sort, setSort] = useAtom(sortAtom)
	const locked = dateField === 'recent'

	function sortCell(field: FilesSortField, label: string) {
		if (locked) return label
		const active = sort.field === field
		return (
			<Button
				variant="ghost"
				size="sm"
				onClick={() => setSort(nextSort(sort, field))}
				icon={active ? sort.dir === 'asc' ? <IcSortAsc /> : <IcSortDesc /> : undefined}
				aria-label={
					active
						? `${label}, ${sort.dir === 'asc' ? t('Ascending') : t('Descending')}`
						: t('Sort by {{field}}', { field: label })
				}
			>
				{label}
			</Button>
		)
	}

	const dateLabel =
		dateField === 'recent'
			? t('Last opened')
			: dateField === 'created'
				? t('Created')
				: t('Modified')

	if (cols === 0) return null
	return (
		<List className="files-list-header">
			<ListItem
				size="sm"
				leading={<Text className="files-list-header-lead" />}
				title={sortCell('name', t('Name'))}
				meta={
					<HBox gap={3} align="center">
						<Text className="files-col-date">
							{sortCell(dateField === 'created' ? 'created' : 'modified', dateLabel)}
						</Text>
						{cols >= 2 && (
							<Text className="files-col-size">{sortCell('size', t('Size'))}</Text>
						)}
						{cols >= 4 && <Text className="files-col-type">{t('Type')}</Text>}
						{cols >= 3 && <Text className="files-col-owner">{t('Owner')}</Text>}
					</HBox>
				}
				trailing={<Text />}
			/>
		</List>
	)
}

// vim: ts=4
