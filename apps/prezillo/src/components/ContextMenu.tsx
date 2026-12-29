// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Context menu component for object actions (Duplicate, Delete, Hide/Show, Detach)
 */

import { IcDelete, IcDuplicate, IcHide, IcShow, IcUnlink } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { detachInstance, getObject, isInstance, toggleObjectHidden } from '../crdt'
import type { UsePrezilloDocumentResult } from '../hooks/usePrezilloDocument'

export interface ContextMenuProps {
	prezillo: UsePrezilloDocumentResult
	position: { x: number; y: number }
	onClose: () => void
	onDuplicate: () => void
	onDelete: () => void
	menuRef?: React.RefObject<HTMLDivElement | null>
}

export function ContextMenu({
	prezillo,
	position,
	onClose,
	onDuplicate,
	onDelete,
	menuRef
}: ContextMenuProps) {
	const { t } = useTranslation()
	const { doc, baseDoc, yDoc, selectedIds, edit } = prezillo
	// Get the first selected object for single-object operations
	const singleSelectedId = selectedIds.size === 1 ? [...selectedIds][0] : null
	const singleSelectedObj = singleSelectedId ? getObject(doc, singleSelectedId) : null
	const isHidden = singleSelectedObj?.hidden ?? false
	const isSingleInstance = singleSelectedId && isInstance(doc, singleSelectedId)

	return (
		<div
			ref={menuRef}
			className="c-context-menu"
			style={{
				position: 'fixed',
				left: position.x,
				top: position.y,
				zIndex: 1000
			}}
		>
			<button
				className="c-context-menu__item"
				onClick={() => {
					onDuplicate()
					onClose()
				}}
			>
				<IcDuplicate /> {t('Duplicate')}
			</button>

			{/* Hide/Show toggle - only for single selection */}
			{singleSelectedId && (
				<button
					className="c-context-menu__item"
					onClick={() => {
						edit(() => toggleObjectHidden(yDoc, doc, singleSelectedId))
						onClose()
					}}
				>
					{isHidden ? (
						<>
							<IcShow /> {t('Show')}
						</>
					) : (
						<>
							<IcHide /> {t('Hide')}
						</>
					)}
				</button>
			)}

			{/* Detach from template - only for instances */}
			{isSingleInstance && (
				<button
					className="c-context-menu__item"
					onClick={() => {
						edit(() => detachInstance(yDoc, baseDoc, singleSelectedId!))
						onClose()
					}}
				>
					<IcUnlink /> {t('Detach from template')}
				</button>
			)}

			<button
				className="c-context-menu__item danger"
				onClick={() => {
					onDelete()
					onClose()
				}}
			>
				<IcDelete /> {t('Delete')}
			</button>
		</div>
	)
}

// vim: ts=4
