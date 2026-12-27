// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Toolbar component - drawing tools, undo/redo, snapping and theme. The controls for the selection are
 * in the floating property bar and the properties panel.
 *
 * Desktop shows every tool in one row. Mobile (useIsMobile) collapses into
 * Undo/Redo · Select · Insert ▾ · Shapes ▾ · Symbol · Snapping ▾ · Theme.
 */

import {
	Checkbox,
	IcAdd,
	IcDocument,
	IcEllipse,
	IcImage,
	IcLine,
	IcPoll,
	IcQrCode,
	IcRectangle,
	IcRedo,
	IcSelect,
	IcSidebar,
	IcText,
	IcUndo,
	Menu,
	MenuItem,
	Popover,
	useIsMobile
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type * as Y from 'yjs'

import type { YPrezilloDocument } from '../crdt'
import type { UseSnapSettingsResult } from '../hooks/useSnappingConfig'
import {
	IcAudience,
	IcSnapGrid,
	IcSnapObjects,
	IcSnapSizes,
	IcSnapSpacing,
	IcTable
} from '../icons.js'
import { mergeClasses } from '../utils'
import { SymbolPicker } from './SymbolPicker'
import { ThemeDropdown } from './ThemeDropdown'

export interface ToolbarCmds {
	onUndo?: () => void
	onRedo?: () => void
}

export interface ToolbarProps {
	className?: string
	// Document refs for theme dropdown
	doc?: YPrezilloDocument
	yDoc?: Y.Doc
	// Tool state
	tool: string | null
	setTool: (tool: string | null) => void
	canUndo: boolean
	canRedo: boolean
	// Grouped props
	cmds: ToolbarCmds
	snap: UseSnapSettingsResult
	// Properties panel
	isPanelVisible?: boolean
	onTogglePanel?: () => void
	// Symbol picker
	selectedSymbolId?: string | null
	onSelectSymbol?: (symbolId: string) => void
}

interface Item {
	id: string
	Icon: React.ComponentType
	label: string
	/** Highlighted (tool armed, toggle on) */
	on?: boolean
	run?: () => void
}

export function Toolbar({
	className,
	doc,
	yDoc,
	tool,
	setTool,
	canUndo,
	canRedo,
	cmds,
	snap,
	isPanelVisible,
	onTogglePanel,
	selectedSymbolId,
	onSelectSymbol
}: ToolbarProps) {
	const { t } = useTranslation()
	const isMobile = useIsMobile()

	const toolItem = (id: string, Icon: React.ComponentType, label: string): Item => ({
		id,
		Icon,
		label,
		on: tool === id,
		run: () => setTool(id)
	})
	const shapeTools = [
		toolItem('rect', IcRectangle, t('Rectangle')),
		toolItem('ellipse', IcEllipse, t('Ellipse')),
		toolItem('line', IcLine, t('Line'))
	]
	const insertTools = [
		toolItem('text', IcText, t('Text')),
		toolItem('image', IcImage, t('Insert Image')),
		toolItem('document', IcDocument, t('Embed Document')),
		toolItem('qrcode', IcQrCode, t('QR Code')),
		toolItem('pollframe', IcPoll, t('Poll Frame')),
		toolItem('tablegrid', IcTable, t('Table Grid')),
		toolItem('statevar', IcAudience, t('Live Users Count'))
	]
	const snapToggles: Item[] = [
		{
			id: 'grid',
			Icon: IcSnapGrid,
			label: t('Snap to grid'),
			on: snap.settings.snapToGrid,
			run: snap.toggleSnapToGrid
		},
		{
			id: 'objects',
			Icon: IcSnapObjects,
			label: t('Snap to objects'),
			on: snap.settings.snapToObjects,
			run: snap.toggleSnapToObjects
		},
		{
			id: 'sizes',
			Icon: IcSnapSizes,
			label: t('Snap to sizes'),
			on: snap.settings.snapToSizes,
			run: snap.toggleSnapToSizes
		},
		{
			id: 'spacing',
			Icon: IcSnapSpacing,
			label: t('Snap to equal spacing'),
			on: snap.settings.snapToDistribution,
			run: snap.toggleSnapToDistribution
		}
	]

	const button = (item: Item) => (
		<button
			key={item.id}
			type="button"
			onClick={item.run}
			className={mergeClasses('c-button icon', item.on ? 'active' : '')}
			title={item.label}
			aria-label={item.label}
			aria-pressed={!!item.on}
		>
			<item.Icon />
		</button>
	)
	const menuItem = (item: Item) => (
		<MenuItem
			key={item.id}
			icon={<item.Icon />}
			label={item.label}
			selected={!!item.on}
			onClick={item.run}
		/>
	)

	const undoRedo = (
		<>
			<button
				type="button"
				onClick={cmds.onUndo}
				className="c-button icon"
				disabled={!canUndo}
				title={t('Undo')}
				aria-label={t('Undo')}
			>
				<IcUndo />
			</button>
			<button
				type="button"
				onClick={cmds.onRedo}
				className="c-button icon"
				disabled={!canRedo}
				title={t('Redo')}
				aria-label={t('Redo')}
			>
				<IcRedo />
			</button>
		</>
	)
	const selectButton = button({
		id: 'select',
		Icon: IcSelect,
		label: t('Select'),
		on: tool === null,
		run: () => setTool(null)
	})
	const symbolPicker = (
		<SymbolPicker
			isActive={tool === 'symbol'}
			selectedSymbolId={selectedSymbolId ?? null}
			onSelectSymbol={(symbolId) => {
				onSelectSymbol?.(symbolId)
				setTool('symbol')
			}}
			onClose={() => {
				if (tool === 'symbol') setTool(null)
			}}
		/>
	)
	// One popover on all widths; checkboxes rather than menu items so it stays open across toggles
	const snapping = (
		<Popover
			trigger={
				<button
					type="button"
					className={mergeClasses(
						'c-button icon',
						snapToggles.some((s) => s.on) ? 'active' : ''
					)}
					title={t('Snapping')}
					aria-label={t('Snapping')}
				>
					<IcSnapGrid />
				</button>
			}
		>
			<div className="c-vbox g-2 p-2">
				{snapToggles.map((s) => (
					<Checkbox key={s.id} label={s.label} checked={!!s.on} onChange={s.run} />
				))}
			</div>
		</Popover>
	)
	const theme = doc && yDoc && <ThemeDropdown doc={doc} yDoc={yDoc} />

	if (isMobile) {
		const activeShape = shapeTools.find((s) => s.on)
		const ShapeIcon = activeShape?.Icon ?? IcRectangle
		return (
			<div className={mergeClasses('c-nav c-hbox p-1 mb-1', className)}>
				{undoRedo}
				{selectButton}
				<Menu
					trigger={
						<button
							type="button"
							className={mergeClasses(
								'c-button icon',
								insertTools.some((i) => i.on) ? 'active' : ''
							)}
							title={t('Insert')}
							aria-label={t('Insert')}
						>
							<IcAdd />
						</button>
					}
				>
					{insertTools.map((item) => menuItem(item))}
				</Menu>
				<Menu
					trigger={
						<button
							type="button"
							className={mergeClasses('c-button icon', activeShape ? 'active' : '')}
							title={t('Shapes')}
							aria-label={t('Shapes')}
						>
							<ShapeIcon />
						</button>
					}
				>
					{shapeTools.map((item) => menuItem(item))}
				</Menu>
				{symbolPicker}
				{snapping}
				<div className="flex-fill" />
				{/* The panel toggle is omitted: the properties panel never renders on mobile */}
				{theme}
			</div>
		)
	}

	return (
		<div className={mergeClasses('c-nav c-hbox p-1 mb-1', className)}>
			{undoRedo}

			<div className="c-toolbar-divider" />

			{selectButton}

			<div className="c-toolbar-divider" />

			{shapeTools.map((item) => button(item))}

			<div className="c-toolbar-divider" />

			{insertTools.map((item) => button(item))}
			{symbolPicker}

			<div className="c-toolbar-divider" />

			{snapping}

			<div className="flex-fill" />

			{theme}

			<div className="c-toolbar-divider" />

			{/* Panel toggle; style.css hides it below 48rem by its class (the label is translated) */}
			<button
				type="button"
				onClick={onTogglePanel}
				className={mergeClasses(
					'c-button icon c-panel-toggle',
					isPanelVisible ? 'active' : ''
				)}
				title={t('Toggle properties panel')}
				aria-label={t('Toggle Panel')}
				aria-pressed={!!isPanelVisible}
			>
				<IcSidebar />
			</button>
		</div>
	)
}

// vim: ts=4
