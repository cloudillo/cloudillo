// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	IcCreateFolder,
	IcEllipse,
	IcFolder,
	IcHide,
	IcImage,
	IcLine,
	IcLocked,
	IcRectangle,
	IcShow,
	IcText,
	IcUnlocked,
	TreeItem,
	type TreeItemDragData,
	TreeView
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useY } from 'react-yjs'
import type * as Y from 'yjs'

import type { ChildRef, ContainerId, ObjectId, ViewId, YPrezilloDocument } from '../../crdt'
import {
	createContainer,
	expandContainer,
	getLayerRows,
	isContainerWithin,
	moveContainer,
	moveObject,
	reorderContainer,
	reorderObject,
	resolveObject,
	toggleContainerLock,
	toggleContainerVisibility,
	toggleObjectLock,
	toggleObjectVisibility
} from '../../crdt'
import { useEdit } from '../../hooks/useEdit'
import { IcFolderOpen, IcShape } from '../../icons.js'

// Extended drag data with parent info
interface DragData extends TreeItemDragData {
	parentId: ContainerId | undefined
}

// Drop target state
interface DropTarget {
	id: string
	type: 'object' | 'container'
	parentId: ContainerId | undefined
	position: 'before' | 'after' | 'inside'
}

export interface LayerBrowserProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	selectedIds: Set<ObjectId>
	onSelectObject: (id: ObjectId, addToSelection?: boolean) => void
	activeViewId: ViewId | null
	/** Currently selected container (layer) ID */
	selectedContainerId?: ContainerId | null
	/** Callback when a container is selected */
	onSelectContainer?: (id: ContainerId | null) => void
}

// Get icon for object type
function getObjectIcon(type: string) {
	switch (type) {
		case 'rect':
			return <IcRectangle size={14} />
		case 'ellipse':
			return <IcEllipse size={14} />
		case 'line':
			return <IcLine size={14} />
		case 'text':
			return <IcText size={14} />
		case 'image':
			return <IcImage size={14} />
		default:
			return <IcShape size={14} />
	}
}

// Get display name for object
function getObjectDisplayName(obj: { name?: string; type: string }): string {
	if (obj.name) return obj.name
	// Capitalize type name
	return obj.type.charAt(0).toUpperCase() + obj.type.slice(1)
}

export function LayerBrowser({
	doc,
	yDoc,
	selectedIds,
	onSelectObject,
	selectedContainerId,
	onSelectContainer
}: LayerBrowserProps) {
	const { t } = useTranslation()
	const edit = useEdit()
	// Subscribe to changes in objects, containers and their order
	const _objectsMap = useY(doc.o)
	const _containersMap = useY(doc.c)
	const _rootChildren = useY(doc.r)
	const _containerChildren = useY(doc.ch)

	// Track expanded state locally
	const [expandedContainers, setExpandedContainers] = React.useState<Set<string>>(new Set())

	// Drag-drop state
	const [draggedItem, setDraggedItem] = React.useState<DragData | null>(null)
	const [dropTarget, setDropTarget] = React.useState<DropTarget | null>(null)

	// Object visibility and lock handlers (using proper CRDT functions)
	const handleToggleObjectVisibility = React.useCallback(
		(e: React.MouseEvent, id: ObjectId) => {
			e.stopPropagation()
			edit(() => toggleObjectVisibility(yDoc, doc, id))
		},
		[edit, doc, yDoc]
	)

	const handleToggleObjectLock = React.useCallback(
		(e: React.MouseEvent, id: ObjectId) => {
			e.stopPropagation()
			edit(() => toggleObjectLock(yDoc, doc, id))
		},
		[edit, doc, yDoc]
	)

	// Container visibility and lock handlers
	const handleToggleContainerVisibility = React.useCallback(
		(e: React.MouseEvent, id: ContainerId) => {
			e.stopPropagation()
			edit(() => toggleContainerVisibility(yDoc, doc, id))
		},
		[edit, doc, yDoc]
	)

	const handleToggleContainerLock = React.useCallback(
		(e: React.MouseEvent, id: ContainerId) => {
			e.stopPropagation()
			edit(() => toggleContainerLock(yDoc, doc, id))
		},
		[edit, doc, yDoc]
	)

	// Toggle expanded state
	const toggleExpanded = React.useCallback((id: string) => {
		setExpandedContainers((prev) => {
			const next = new Set(prev)
			if (next.has(id)) {
				next.delete(id)
			} else {
				next.add(id)
			}
			return next
		})
	}, [])

	// Create new layer (container)
	const handleCreateLayer = React.useCallback(() => {
		const containerId = edit(() =>
			createContainer(yDoc, doc, 'layer', {
				name: `${t('Layer')} ${doc.r.length + 1}`
			})
		)
		if (!containerId) return
		// Auto-expand the new layer
		setExpandedContainers((prev) => new Set(prev).add(containerId))
	}, [edit, yDoc, doc, t])

	// Drag-drop handlers
	const handleDragStart = React.useCallback(
		(_e: React.DragEvent, data: TreeItemDragData, parentId: ContainerId | undefined) => {
			setDraggedItem({ ...data, parentId })
		},
		[]
	)

	const handleDragOver = React.useCallback(
		(
			_e: React.DragEvent,
			targetId: string,
			targetType: 'object' | 'container',
			targetParentId: ContainerId | undefined,
			position: 'before' | 'after' | 'inside'
		) => {
			// Prevent dropping on self
			if (draggedItem && draggedItem.id === targetId) {
				setDropTarget(null)
				return
			}

			// Prevent dropping container inside itself (would create cycle)
			if (draggedItem?.type === 'container' && position === 'inside') {
				// Check if target is a descendant of dragged container
				// For now, just prevent dropping containers inside other containers for simplicity
				setDropTarget(null)
				return
			}

			// Nor next to something that is inside it
			if (
				draggedItem?.type === 'container' &&
				isContainerWithin(doc, targetParentId, draggedItem.id)
			) {
				setDropTarget(null)
				return
			}

			setDropTarget({
				id: targetId,
				type: targetType,
				parentId: targetParentId,
				position
			})
		},
		[doc, draggedItem]
	)

	const handleDragLeave = React.useCallback((e: React.DragEvent) => {
		// Only clear if leaving the tree entirely
		const relatedTarget = e.relatedTarget as Element | null
		if (!relatedTarget?.closest?.('.c-tree-view')) {
			setDropTarget(null)
		}
	}, [])

	const handleDrop = React.useCallback(
		(
			_e: React.DragEvent,
			targetId: string,
			_targetType: 'object' | 'container',
			targetParentId: ContainerId | undefined,
			position: 'before' | 'after' | 'inside'
		) => {
			if (!draggedItem || draggedItem.id === targetId) {
				setDraggedItem(null)
				setDropTarget(null)
				return
			}

			// Get the children array for calculating indices
			const getChildren = (parentId: ContainerId | undefined): Y.Array<ChildRef> => {
				if (parentId) {
					return doc.ch.get(parentId) || doc.r
				}
				return doc.r
			}

			// Calculate the target index based on drop position
			const calculateIndex = (
				targetParentId: ContainerId | undefined,
				targetId: string,
				position: 'before' | 'after' | 'inside'
			): number => {
				if (position === 'inside') {
					// Insert at the end of the container's children (top of z-order)
					const containerChildren = doc.ch.get(targetId as ContainerId)
					return containerChildren ? containerChildren.length : 0
				}

				const children = getChildren(targetParentId)
				// Repeated entries do not count: the write drops them before it uses the index
				const ids = [...new Set(children.toArray().map(([, id]) => id))]
				const targetIndex = ids.indexOf(targetId)

				if (targetIndex < 0) return 0

				// Note: The layer browser shows items reversed (top of visual = end of array)
				// So 'before' in visual terms means higher array index, 'after' means lower
				return position === 'before' ? targetIndex + 1 : targetIndex
			}

			const sameParent = draggedItem.parentId === targetParentId
			const movingIntoContainer = position === 'inside'
			const newParent = movingIntoContainer ? (targetId as ContainerId) : targetParentId
			const targetIndex = calculateIndex(
				movingIntoContainer ? (targetId as ContainerId) : targetParentId,
				targetId,
				position
			)

			if (draggedItem.type === 'object') {
				if (sameParent && !movingIntoContainer) {
					// Reorder within same parent
					edit(() => reorderObject(yDoc, doc, draggedItem.id as ObjectId, targetIndex))
				} else {
					// Move to different parent
					edit(() =>
						moveObject(yDoc, doc, draggedItem.id as ObjectId, newParent, targetIndex)
					)
				}
			} else {
				// Container
				if (sameParent && !movingIntoContainer) {
					edit(() =>
						reorderContainer(yDoc, doc, draggedItem.id as ContainerId, targetIndex)
					)
				} else {
					edit(() =>
						moveContainer(
							yDoc,
							doc,
							draggedItem.id as ContainerId,
							newParent,
							targetIndex
						)
					)
				}
			}

			setDraggedItem(null)
			setDropTarget(null)
		},
		[edit, doc, yDoc, draggedItem]
	)

	const handleDragEnd = React.useCallback((_e: React.DragEvent) => {
		setDraggedItem(null)
		setDropTarget(null)
	}, [])

	const rows = getLayerRows(doc)
	const rootItems = rows.get('') ?? []

	// Render a container and its children
	const renderContainer = (
		containerId: string,
		depth: number,
		parentId: ContainerId | undefined
	): React.ReactNode => {
		const stored = doc.c.get(containerId)
		if (!stored) return null

		const container = expandContainer(containerId, stored)
		const isExpanded = expandedContainers.has(containerId)
		const isVisible = container.visible
		const isLocked = container.locked
		const isDragging = draggedItem?.id === containerId
		const isDropTarget = dropTarget?.id === containerId
		const dropPos = isDropTarget ? dropTarget.position : null
		const isSelected = selectedContainerId === containerId

		const children = rows.get(containerId) ?? []

		return (
			<TreeItem
				key={containerId}
				id={containerId}
				depth={depth}
				hasChildren={children.length > 0}
				expanded={isExpanded}
				selected={isSelected}
				icon={isExpanded ? <IcFolderOpen size={14} /> : <IcFolder size={14} />}
				label={container.name || t('Layer')}
				dragging={isDragging}
				dropTarget={isDropTarget}
				dropPosition={dropPos}
				onToggle={() => toggleExpanded(containerId)}
				onSelect={() => {
					// Select this container (for creating objects inside)
					onSelectContainer?.(containerId as ContainerId)
					// Also expand it
					if (!isExpanded) {
						toggleExpanded(containerId)
					}
				}}
				isDraggable
				dragData={{ id: containerId, type: 'container', parentId } as DragData}
				onItemDragStart={(e, data) => handleDragStart(e, data, parentId)}
				onItemDragOver={(e, pos) =>
					handleDragOver(e, containerId, 'container', parentId, pos)
				}
				onItemDragLeave={handleDragLeave}
				onItemDrop={(e, pos) => handleDrop(e, containerId, 'container', parentId, pos)}
				onItemDragEnd={handleDragEnd}
				actions={
					<>
						<button
							type="button"
							className="c-button icon xs"
							onClick={(e) =>
								handleToggleContainerVisibility(e, containerId as ContainerId)
							}
							title={isVisible ? t('Hide') : t('Show')}
						>
							{isVisible ? <IcShow /> : <IcHide />}
						</button>
						<button
							type="button"
							className="c-button icon xs"
							onClick={(e) =>
								handleToggleContainerLock(e, containerId as ContainerId)
							}
							title={isLocked ? t('Unlock') : t('Lock')}
						>
							{isLocked ? <IcLocked /> : <IcUnlocked />}
						</button>
					</>
				}
			>
				{isExpanded &&
					children.map(([type, id]) =>
						type === 0
							? renderObject(id, depth + 1, containerId as ContainerId)
							: renderContainer(id, depth + 1, containerId as ContainerId)
					)}
			</TreeItem>
		)
	}

	// Render an object
	const renderObject = (
		objectId: string,
		depth: number,
		parentId: ContainerId | undefined
	): React.ReactNode => {
		// Use resolveObject to handle prototype inheritance properly
		const obj = resolveObject(doc, objectId as ObjectId)
		if (!obj) return null
		const isSelected = selectedIds.has(objectId as ObjectId)
		const isVisible = obj.visible
		const isLocked = obj.locked
		const isDragging = draggedItem?.id === objectId
		const isDropTarget = dropTarget?.id === objectId
		const dropPos = isDropTarget ? dropTarget.position : null

		return (
			<TreeItem
				key={objectId}
				id={objectId}
				depth={depth}
				selected={isSelected}
				icon={getObjectIcon(obj.type)}
				label={getObjectDisplayName(obj)}
				dragging={isDragging}
				dropTarget={isDropTarget}
				dropPosition={dropPos}
				onSelect={() => onSelectObject(objectId as ObjectId)}
				isDraggable
				dragData={{ id: objectId, type: 'object', parentId } as DragData}
				onItemDragStart={(e, data) => handleDragStart(e, data, parentId)}
				onItemDragOver={(e, pos) => handleDragOver(e, objectId, 'object', parentId, pos)}
				onItemDragLeave={handleDragLeave}
				onItemDrop={(e, pos) => handleDrop(e, objectId, 'object', parentId, pos)}
				onItemDragEnd={handleDragEnd}
				actions={
					<>
						<button
							type="button"
							className="c-button icon xs"
							onClick={(e) => handleToggleObjectVisibility(e, objectId as ObjectId)}
							title={isVisible ? t('Hide') : t('Show')}
						>
							{isVisible ? <IcShow /> : <IcHide />}
						</button>
						<button
							type="button"
							className="c-button icon xs"
							onClick={(e) => handleToggleObjectLock(e, objectId as ObjectId)}
							title={isLocked ? t('Unlock') : t('Lock')}
						>
							{isLocked ? <IcLocked /> : <IcUnlocked />}
						</button>
					</>
				}
			/>
		)
	}

	return (
		<div className="c-vbox g-1">
			<div className="c-layer-controls">
				<button
					type="button"
					className="c-button icon sm"
					onClick={handleCreateLayer}
					title={t('New Layer')}
				>
					<IcCreateFolder />
				</button>
			</div>
			<TreeView>
				{rootItems.map(([type, id]) =>
					type === 0 ? renderObject(id, 0, undefined) : renderContainer(id, 0, undefined)
				)}
				{rootItems.length === 0 && <div className="c-empty-message">{t('No objects')}</div>}
			</TreeView>
		</div>
	)
}

// vim: ts=4
