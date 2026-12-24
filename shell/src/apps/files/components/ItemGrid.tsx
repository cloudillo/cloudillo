// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getFileUrl } from '@cloudillo/core'
import {
	Button,
	FileTile,
	IcInfo,
	IcNoAccess,
	Icon,
	InlineEditForm,
	Text,
	VBox
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { useCurrentContextIdTag } from '../../../context/index.js'
import {
	IcLive,
	IcPinned,
	IcProcessing,
	IcReadOnly,
	IcStar,
	IcUnstar,
	IcUnsynced
} from '../../../icons.js'
import { formatBytes } from '../../../utils.js'
import {
	type File,
	type FileOps,
	isFileProcessing,
	MANAGED_FOLDER_ID,
	TRASH_FOLDER_ID,
	type ViewMode
} from '../types.js'
import {
	canWrite,
	getSmartTimestamp,
	getVisibilityIcon,
	getVisibilityLabel,
	iconContentType,
	isKeptOriginal,
	toAppAccess
} from '../utils.js'
import { FormatTag } from './FormatTag.js'
import { LocationChip } from './LocationChip.js'

interface ItemGridProps {
	className?: string
	selected?: boolean
	file: File
	isDirty?: boolean
	/** In a format below the one its node writes */
	outdated?: boolean
	onClick?: (file: File, event: React.MouseEvent) => void
	onDoubleClick?: (file: File) => void
	onContextMenu?: (file: File, position: { x: number; y: number }) => void
	onInfoClick?: (file: File) => void
	renameFileId?: string
	renameFileName?: string
	fileOps: FileOps
	viewMode?: ViewMode
	showParentChip?: boolean
}

export const ItemGrid = React.memo(function ItemGrid({
	className,
	selected,
	file,
	isDirty,
	outdated,
	onClick,
	onDoubleClick,
	onContextMenu,
	onInfoClick,
	renameFileId,
	renameFileName,
	fileOps,
	viewMode = 'browse',
	showParentChip = false
}: ItemGridProps) {
	const contextIdTag = useCurrentContextIdTag()
	const { t } = useTranslation()

	const isFolder = file.fileType === 'FLDR'
	const isRenaming = renameFileName !== undefined && file.id === renameFileId

	// Check if file has a thumbnail/variant
	const hasThumbnail = file.variantId && contextIdTag
	const isImage = file.contentType?.startsWith('image/')
	// A processing file's variants 404, so show the type icon plus a spinner badge
	// instead of a broken thumbnail until FileIdGeneratorTask finalizes its id.
	const isProcessing = isFileProcessing(file)
	const thumbSrc =
		!isProcessing && (hasThumbnail || isImage) && contextIdTag && file.contentId
			? getFileUrl(contextIdTag, file.variantId || file.contentId, 'vis.tn')
			: undefined

	function handleClick(evt: React.MouseEvent) {
		onClick?.(file, evt)
	}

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

	const isInTrash = viewMode === 'trash' || file.parentId === TRASH_FOLDER_ID
	const isManagedView = viewMode === 'managed' || file.parentId === MANAGED_FOLDER_ID
	const isPinned = file.userData?.pinned ?? false
	const isStarred = file.userData?.starred ?? false
	const isLive = file.fileType === 'CRDT' || file.fileType === 'RTDB'
	const smartTimestamp = getSmartTimestamp(file)
	const isDirect = !file.visibility || file.visibility === 'direct'

	function handleStarClick(evt: React.MouseEvent) {
		evt.stopPropagation()
		fileOps.toggleStarred?.(file.id)
	}

	const timeLabel = smartTimestamp.label
		? `${t(smartTimestamp.label)} ${smartTimestamp.time}`
		: smartTimestamp.time
	const meta = (
		<VBox gap={1}>
			<Text size="sm" truncate>
				{file.size != null ? `${formatBytes(file.size)} · ${timeLabel}` : timeLabel}
			</Text>
			{/* Parent folder context — shown only in hierarchy-agnostic views
			    or during cross-folder search. */}
			{showParentChip && <LocationChip file={file} roomOnly={isInTrash || isManagedView} />}
		</VBox>
	)

	const statusIcons = [
		isProcessing && (
			<Icon
				key="processing"
				as={IcProcessing}
				label={t('Still processing — available shortly')}
			/>
		),
		isPinned && <Icon key="pin" as={IcPinned} label={t('Pinned')} />,
		isLive && <Icon key="live" as={IcLive} color="success" label={t('Live document')} />,
		isDirty && (
			<Icon
				key="dirty"
				as={IcUnsynced}
				color="warning"
				label={t('Has unsynced local edits')}
			/>
		),
		(isKeptOriginal(file) || outdated) && (
			<FormatTag key="format" kept={isKeptOriginal(file)} />
		),
		!isFolder &&
			file.accessLevel &&
			!canWrite(file.accessLevel) &&
			(file.accessLevel === 'none' ? (
				<Icon key="access" as={IcNoAccess} label={t('No access')} />
			) : (
				<Icon key="access" as={IcReadOnly} label={t('Read only')} />
			)),
		// Direct is the default, so only a wider visibility earns an icon
		!isDirect && (
			<Icon
				key="vis"
				as={getVisibilityIcon(file.visibility ?? 'unknown')}
				label={getVisibilityLabel(t, file.visibility ?? 'unknown')}
			/>
		)
	].filter(Boolean)

	const actions = (
		<>
			{!isInTrash && !isManagedView && (
				<Button
					variant="ghost"
					size="sm"
					className="star-toggle"
					icon={isStarred ? <IcUnstar /> : <IcStar />}
					pressed={isStarred}
					onClick={handleStarClick}
					aria-label={isStarred ? t('Unstar') : t('Star')}
				/>
			)}
			{/* Info button (visible on mobile only) */}
			{!isInTrash && onInfoClick && (
				<Button
					variant="ghost"
					size="sm"
					className="lg-hide"
					icon={<IcInfo />}
					onClick={handleInfoClick}
					aria-label={t('Show details')}
				/>
			)}
		</>
	)

	// The wrapper carries the row plumbing FileTile does not forward: `data-file-id`
	// (hand-fly, ContextMenu, keyboard shortcuts), double-click and context menu.
	return (
		<VBox
			data-file-id={file.id}
			data-source-context={contextIdTag ?? undefined}
			onDoubleClick={handleDoubleClick}
			onContextMenu={handleContextMenu}
		>
			<FileTile
				className={className}
				selected={selected}
				name={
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
				onClick={isRenaming ? undefined : handleClick}
				src={thumbSrc}
				alt={file.fileName}
				contentType={iconContentType(file.contentType, file.fileType)}
				meta={meta}
				badges={statusIcons.length > 0 ? statusIcons : undefined}
				aspect={4 / 3}
				richPlaceholder
				actions={actions}
			/>
		</VBox>
	)
})

// vim: ts=4
