// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * TemplatePanel - Panel for managing page templates
 *
 * Lists all templates, allows creating, editing, duplicating, and deleting templates.
 * Shows template usage counts and provides quick preview of template styles.
 */

import { IcAdd, IcDelete, IcDuplicate, IcEdit, IcMore } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useY } from 'react-yjs'
import type * as Y from 'yjs'

import type { Template, TemplateId, YPrezilloDocument } from '../crdt'
import {
	createTemplate,
	deleteTemplate,
	duplicateTemplate,
	getAllTemplates,
	getTemplatePrototypeObjects,
	getViewsUsingTemplate
} from '../crdt'
import { useEdit } from '../hooks/useEdit'
import { IcTemplate } from '../icons.js'
import { mergeClasses } from '../utils'

export interface TemplatePanelProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	selectedTemplateId: TemplateId | null
	onSelectTemplate: (templateId: TemplateId | null) => void
	/** Called when "Edit" is clicked in context menu - typically scrolls to template on canvas */
	onEditTemplate: (templateId: TemplateId) => void
	readOnly?: boolean
}

interface TemplateMenuState {
	templateId: TemplateId
	x: number
	y: number
}

export function TemplatePanel({
	doc,
	yDoc,
	selectedTemplateId,
	onSelectTemplate,
	onEditTemplate,
	readOnly
}: TemplatePanelProps) {
	const { t } = useTranslation()
	const edit = useEdit()
	// Subscribe to templates for reactivity
	useY(doc.tpl)
	useY(doc.v)

	const [menuState, setMenuState] = React.useState<TemplateMenuState | null>(null)
	const [deleteConfirm, setDeleteConfirm] = React.useState<TemplateId | null>(null)
	const menuRef = React.useRef<HTMLDivElement>(null)

	// Get all templates
	const templates = getAllTemplates(doc)

	// Close menu on outside click or Escape key
	React.useEffect(() => {
		if (!menuState) return

		function handlePointerDown(evt: PointerEvent) {
			if (menuRef.current && !menuRef.current.contains(evt.target as Node)) {
				// Close menu and consume the click
				evt.stopPropagation()
				evt.preventDefault()
				setMenuState(null)
			}
		}
		function handleContextMenu(evt: MouseEvent) {
			if (menuRef.current && !menuRef.current.contains(evt.target as Node)) {
				// Prevent new context menu from opening while closing this one
				evt.stopPropagation()
				evt.preventDefault()
				setMenuState(null)
			}
		}
		function handleKeyDown(e: KeyboardEvent) {
			if (e.key === 'Escape') setMenuState(null)
		}

		// Use capture phase to catch events before they reach other elements
		document.addEventListener('pointerdown', handlePointerDown, true)
		document.addEventListener('contextmenu', handleContextMenu, true)
		document.addEventListener('keydown', handleKeyDown)
		return () => {
			document.removeEventListener('pointerdown', handlePointerDown, true)
			document.removeEventListener('contextmenu', handleContextMenu, true)
			document.removeEventListener('keydown', handleKeyDown)
		}
	}, [menuState])

	// Handle create new template
	const handleCreate = React.useCallback(() => {
		const templateId = edit(() =>
			createTemplate(yDoc, doc, {
				// Persisted into Yjs in the creator's language (calcillo default sheet name precedent)
				name: `${t('Template')} ${templates.length + 1}`,
				width: 1920,
				height: 1080,
				backgroundColor: '#ffffff'
			})
		)
		if (templateId) onSelectTemplate(templateId)
	}, [edit, yDoc, doc, templates.length, onSelectTemplate, t])

	// Handle template click (select on canvas)
	const handleClick = React.useCallback(
		(templateId: TemplateId) => {
			onSelectTemplate(templateId === selectedTemplateId ? null : templateId)
		},
		[onSelectTemplate, selectedTemplateId]
	)

	// Handle menu button click
	const handleMenuClick = React.useCallback((e: React.MouseEvent, templateId: TemplateId) => {
		e.stopPropagation()
		const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
		setMenuState({ templateId, x: rect.right, y: rect.bottom })
	}, [])

	// Handle duplicate
	const handleDuplicate = React.useCallback(
		(templateId: TemplateId) => {
			const newId = edit(() => duplicateTemplate(yDoc, doc, templateId))
			if (newId) onSelectTemplate(newId)
			setMenuState(null)
		},
		[edit, yDoc, doc, onSelectTemplate]
	)

	const removeTemplate = React.useCallback(
		(templateId: TemplateId, viewAction: 'detach' | 'remove-instances' | 'keep-background') => {
			const removed = edit(() => {
				deleteTemplate(yDoc, doc, templateId, { viewAction })
				return true
			})
			if (removed && selectedTemplateId === templateId) onSelectTemplate(null)
		},
		[edit, yDoc, doc, selectedTemplateId, onSelectTemplate]
	)

	// Handle delete confirmation
	const handleDeleteConfirm = React.useCallback(
		(templateId: TemplateId) => {
			const usageCount = getViewsUsingTemplate(doc, templateId).length
			if (usageCount > 0) {
				setDeleteConfirm(templateId)
			} else {
				removeTemplate(templateId, 'detach')
			}
			setMenuState(null)
		},
		[doc, removeTemplate]
	)

	// Handle delete with option
	const handleDelete = React.useCallback(
		(viewAction: 'detach' | 'remove-instances' | 'keep-background') => {
			if (!deleteConfirm) return
			removeTemplate(deleteConfirm, viewAction)
			setDeleteConfirm(null)
		},
		[deleteConfirm, removeTemplate]
	)

	// Get template stats
	const getTemplateStats = React.useCallback(
		(templateId: TemplateId) => {
			const usageCount = getViewsUsingTemplate(doc, templateId).length
			const objectCount = getTemplatePrototypeObjects(doc, templateId).length
			return { usageCount, objectCount }
		},
		[doc]
	)

	return (
		<div className="c-template-panel">
			<div className="c-template-panel__header">
				<span className="c-template-panel__title">
					<IcTemplate />
					{t('Templates')}
				</span>
				{!readOnly && (
					<button
						type="button"
						className="c-button icon xs"
						onClick={handleCreate}
						title={t('Create template')}
					>
						<IcAdd />
					</button>
				)}
			</div>

			{templates.length === 0 ? (
				<div className="c-template-panel__empty">
					<p>{t('No templates yet')}</p>
					{!readOnly && (
						<button type="button" className="c-button xs" onClick={handleCreate}>
							<IcAdd />
							{t('Create Template')}
						</button>
					)}
				</div>
			) : (
				<div className="c-template-panel__list">
					{templates.map((template) => {
						const { usageCount, objectCount } = getTemplateStats(template.id)
						return (
							<div
								key={template.id}
								className={mergeClasses(
									'c-template-panel__item',
									template.id === selectedTemplateId && 'selected'
								)}
								onClick={() => handleClick(template.id)}
							>
								<div
									className="c-template-panel__item-preview"
									style={{
										backgroundColor: template.backgroundColor ?? '#f0f0f0',
										background: template.backgroundGradient
											? formatGradientPreview(template.backgroundGradient)
											: undefined
									}}
								>
									{objectCount > 0 && (
										<span className="c-template-panel__item-objects">
											{objectCount}
										</span>
									)}
								</div>
								<div className="c-template-panel__item-info">
									<span className="c-template-panel__item-name">
										{template.name}
									</span>
									<span className="c-template-panel__item-usage">
										{usageCount === 0
											? t('Not used')
											: t('{{count}} pages', { count: usageCount })}
									</span>
								</div>
								{!readOnly && (
									<button
										type="button"
										className="c-template-panel__item-menu"
										onClick={(e) => handleMenuClick(e, template.id)}
									>
										<IcMore />
									</button>
								)}
							</div>
						)
					})}
				</div>
			)}

			{/* Context menu */}
			{menuState && (
				<div
					ref={menuRef}
					className="c-template-panel__menu"
					style={{
						position: 'fixed',
						left: menuState.x,
						top: menuState.y,
						zIndex: 1000
					}}
				>
					<button
						type="button"
						className="c-template-panel__menu-item"
						onClick={() => {
							onEditTemplate(menuState.templateId)
							setMenuState(null)
						}}
					>
						<IcEdit />
						{t('Edit')}
					</button>
					<button
						type="button"
						className="c-template-panel__menu-item"
						onClick={() => handleDuplicate(menuState.templateId)}
					>
						<IcDuplicate />
						{t('Duplicate')}
					</button>
					<button
						type="button"
						className="c-template-panel__menu-item danger"
						onClick={() => handleDeleteConfirm(menuState.templateId)}
					>
						<IcDelete />
						{t('Delete')}
					</button>
				</div>
			)}

			{/* Delete confirmation dialog */}
			{deleteConfirm && (
				<div className="c-template-panel__confirm-overlay">
					<div className="c-template-panel__confirm">
						<h3>{t('Delete Template?')}</h3>
						<p>
							{t(
								'This template is used by {{count}} pages. What should happen to those pages?',
								{ count: getViewsUsingTemplate(doc, deleteConfirm).length }
							)}
						</p>
						<div className="c-template-panel__confirm-options">
							<button
								type="button"
								className="c-button"
								onClick={() => handleDelete('keep-background')}
							>
								{t('Keep Background')}
							</button>
							<button
								type="button"
								className="c-button"
								onClick={() => handleDelete('detach')}
							>
								{t('Detach Objects')}
							</button>
							<button
								type="button"
								className="c-button danger"
								onClick={() => handleDelete('remove-instances')}
							>
								{t('Remove All')}
							</button>
						</div>
						<button
							type="button"
							className="c-button secondary"
							onClick={() => setDeleteConfirm(null)}
						>
							{t('Cancel')}
						</button>
					</div>
				</div>
			)}
		</div>
	)
}

/**
 * Format gradient for preview
 */
function formatGradientPreview(gradient: Template['backgroundGradient']): string | undefined {
	if (!gradient?.stops || gradient.stops.length < 2) return undefined

	const stops = gradient.stops
		.map((s) => `${s.color} ${(s.position * 100).toFixed(0)}%`)
		.join(', ')

	if (gradient.type === 'linear') {
		return `linear-gradient(${gradient.angle ?? 180}deg, ${stops})`
	} else if (gradient.type === 'radial') {
		return `radial-gradient(circle, ${stops})`
	}

	return undefined
}

// vim: ts=4
