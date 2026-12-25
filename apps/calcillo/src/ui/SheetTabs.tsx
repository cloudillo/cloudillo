// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Sheet tab bar: switch, add, inline rename (double-click / F2), drag reorder, and the tab
// context menu (TAB_MENU in menus.ts). Read-only users can only switch. The tabs scroll sideways (an "All sheets" menu reaches any of
// them) and follow the ARIA tabs pattern: ←/→/Home/End move and select. `status` renders at the
// right end (the selection aggregate).

import {
	Button,
	IcAdd,
	IcList,
	InlineEditForm,
	Menu,
	MenuItem,
	SortableGroup,
	SortableList,
	Tab,
	Toolbar,
	useDialog
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { getSheet } from '../crdt/doc'
import { addSheet, moveSheet, renameSheet } from '../crdt/mutations'
import { nameTaken, uniqueName } from '../model/a1'
import type { SheetId } from '../model/ids'
import { resolveTabColor } from '../model/palette'
import type { SheetSession } from '../session/session'
import { userStep } from '../session/user-step'
import { ContextMenu } from './ContextMenu'
import { escapeMarkdown } from './markdown'
import { TAB_MENU, type TabMenuCtx } from './menus'

export interface SheetTabsProps {
	session: SheetSession
	/** Visible order */
	sheets: SheetId[]
	sheetId: SheetId
	readOnly?: boolean
	onSelect(sheetId: SheetId): void
	/** Right-end content (status) */
	status?: React.ReactNode
}

export function SheetTabs({
	session,
	sheets,
	sheetId,
	readOnly,
	onSelect,
	status
}: SheetTabsProps) {
	const { t } = useTranslation()
	const dialog = useDialog()
	const [renaming, setRenaming] = React.useState<SheetId | null>(null)
	const [menu, setMenu] = React.useState<{ id: SheetId; x: number; y: number } | null>(null)
	const { yDoc } = session
	// may change while the delete confirmation or the rename form is open
	const readOnlyRef = React.useRef(readOnly)
	readOnlyRef.current = readOnly
	const listRef = React.useRef<HTMLDivElement>(null)
	const tabOf = (id: SheetId) =>
		listRef.current?.querySelector<HTMLElement>(`[data-sheet="${CSS.escape(id)}"]`)
	// the active tab stays in view (switching from the menu, a keyboard move, a new sheet)
	const count = sheets.length
	React.useEffect(() => {
		void count // a new sheet scrolls in too
		listRef.current
			?.querySelector(`[data-sheet="${CSS.escape(sheetId)}"]`)
			?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
	}, [sheetId, count])
	/** Arrow keys between tabs: automatic activation, focus follows */
	const step = (id: SheetId, key: string) => {
		const i = sheets.indexOf(id)
		const to =
			key === 'ArrowLeft'
				? i - 1
				: key === 'ArrowRight'
					? i + 1
					: key === 'Home'
						? 0
						: key === 'End'
							? sheets.length - 1
							: -1
		const next = sheets[to]
		if (next === undefined) return false
		onSelect(next)
		requestAnimationFrame(() => tabOf(next)?.focus())
		return true
	}

	const nameOf = (id: SheetId) => getSheet(yDoc, id)?.name ?? ''
	const named = (except?: SheetId) =>
		sheets.filter((id) => id !== except).map((id) => ({ name: nameOf(id) }))

	const add = () => {
		const all = named()
		let n = all.length + 1
		while (nameTaken(`${t('Sheet')}${n}`, all)) n++
		const name = `${t('Sheet')}${n}`
		const id = userStep(session, sheetId, null, () => addSheet(yDoc, name))
		if (id) onSelect(id)
	}
	const rename = async (id: SheetId, value: string) => {
		setRenaming(null)
		if (readOnlyRef.current) return
		const name = value.trim()
		if (!name || name === nameOf(id)) return
		if (nameTaken(name, named(id))) {
			await dialog.tell(t('Rename sheet'), t('A sheet with this name already exists'))
			return
		}
		userStep(session, id, null, () => renameSheet(yDoc, id, name))
	}
	const openMenu = (id: SheetId, e: React.MouseEvent<HTMLElement>) => {
		e.preventDefault()
		onSelect(id)
		// keyboard-opened context menus report 0,0: open under the tab instead
		const r = e.currentTarget.getBoundingClientRect()
		const at =
			e.clientX || e.clientY ? { x: e.clientX, y: e.clientY } : { x: r.left, y: r.bottom }
		setMenu({ id, ...at })
	}

	const renderTab = (id: SheetId) => {
		if (renaming === id) {
			return (
				<InlineEditForm
					value={nameOf(id)}
					inputLabel={t('Sheet name')}
					onSave={(v) => void rename(id, v)}
					onCancel={() => setRenaming(null)}
					autoFocus
					selectOnFocus
					size="small"
				/>
			)
		}
		const color = getSheet(yDoc, id)?.map.get('color')
		return (
			<Tab
				active={id === sheetId}
				data-sheet={id}
				tabIndex={id === sheetId ? 0 : -1}
				style={
					typeof color === 'string'
						? { borderBottomColor: resolveTabColor(color) }
						: undefined
				}
				onClick={() => onSelect(id)}
				onDoubleClick={() => !readOnly && setRenaming(id)}
				onKeyDown={(e) => {
					if (e.key === 'F2' && !readOnly) setRenaming(id)
					else if (step(id, e.key)) e.preventDefault()
				}}
				onContextMenu={readOnly ? undefined : (e) => openMenu(id, e)}
			>
				{nameOf(id) || id}
			</Tab>
		)
	}

	const ctx: TabMenuCtx | null = menu && {
		session,
		sheetId: menu.id,
		rename: () => setRenaming(menu.id),
		confirm: async (title, name) =>
			!!(await dialog.confirm(
				t(title),
				t('Delete “{{name}}” and everything on it?', {
					name: escapeMarkdown(name)
				}),
				{
					color: 'error',
					confirmLabel: t('Delete')
				}
			)) && !readOnlyRef.current,
		copyName: (name) => uniqueName(name, named()),
		onSelect
	}

	return (
		<Toolbar padding={1} className="calcillo-sheets">
			{!readOnly && (
				<Button
					variant="ghost"
					size="sm"
					icon={<IcAdd />}
					aria-label={t('Add sheet')}
					onClick={add}
				/>
			)}
			<Menu
				trigger={
					<Button
						variant="ghost"
						size="sm"
						icon={<IcList />}
						aria-label={t('All sheets')}
					/>
				}
				placement="top-start"
			>
				{sheets.map((id) => (
					<MenuItem
						key={id}
						label={nameOf(id) || id}
						selected={id === sheetId}
						onClick={() => onSelect(id)}
					/>
				))}
			</Menu>
			{/* the group keeps the live region of the drag outside the tablist */}
			<SortableGroup>
				<div
					ref={listRef}
					role="tablist"
					aria-label={t('Sheets')}
					aria-orientation="horizontal"
					className="c-hbox g-1 calcillo-sheet-list"
				>
					{readOnly ? (
						sheets.map((id) => (
							<React.Fragment key={id}>{renderTab(id)}</React.Fragment>
						))
					) : (
						// keyboard reorder: the tab menu's Move left/right
						<SortableList
							items={sheets}
							getKey={(id) => id}
							getLabel={nameOf}
							orientation="horizontal"
							handle={false}
							className="g-1"
							onReorder={(from, to) => {
								const id = sheets[from]
								if (id === undefined || from === to) return
								userStep(session, id, null, () => moveSheet(yDoc, id, to))
							}}
							renderItem={renderTab}
						/>
					)}
				</div>
			</SortableGroup>
			{status}
			{menu && ctx && (
				<ContextMenu
					items={TAB_MENU}
					ctx={ctx}
					readOnly={readOnly}
					position={menu}
					onClose={() => setMenu(null)}
				/>
			)}
		</Toolbar>
	)
}

// vim: ts=4
