// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	ActionSheet,
	Button,
	HBox,
	IcFilter,
	IcGridView,
	IcList,
	IcMore,
	IcSortAsc,
	IcSortDesc,
	Menu,
	MenuDivider,
	MenuItem,
	Segmented,
	SegmentedItem,
	SubMenuItem,
	Tag,
	Text,
	Toolbar,
	ToolbarDivider,
	ToolbarSpacer,
	useIsMobile,
	VBox,
	VisuallyHidden
} from '@cloudillo/react'
import { useAtom } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { IcRecent, IcStar, IcUnstar } from '../../../icons.js'
import {
	FilterMenu,
	FilterSheetGroup,
	RemovableChip,
	SheetGroup,
	useNarrow
} from '../../../ui/filter-bar.js'
import { TagFilter } from '../../../ui/TagFilter.js'
import { displayModeAtom, type FilesSortField, nextSort, sortAtom } from '../atoms.js'
import {
	countActiveFilters,
	type FilesAccess,
	type FilesFilterUpdates,
	type FilesModified,
	type FilesOwner,
	type FilesPerm,
	type FilesType,
	useFilesFilters
} from '../hooks/useFilesFilters.js'
import type { DisplayMode } from './FilesBar.js'

type TFn = ReturnType<typeof useTranslation>['t']

function typeLabels(t: TFn): Record<FilesType, string> {
	return { doc: t('Documents'), file: t('Files'), image: t('Images'), folder: t('Folders') }
}
function accessLabels(t: TFn): Record<FilesAccess, string> {
	return {
		private: t('Private'),
		audience: t('Audience'),
		people: t('Shared with people'),
		link: t('Shared by link'),
		public: t('Public')
	}
}
function ownerLabels(t: TFn): Record<FilesOwner, string> {
	return { me: t('Me'), others: t('Others') }
}
function modifiedLabels(t: TFn): Record<FilesModified, string> {
	return { '7d': t('Last 7 days'), '30d': t('Last 30 days'), '365d': t('Last year') }
}
function permLabels(t: TFn): Record<FilesPerm, string> {
	return { edit: t('Can edit'), read: t('Read only') }
}
function sortLabels(t: TFn): Record<FilesSortField, string> {
	return { name: t('Name'), modified: t('Modified'), created: t('Created'), size: t('Size') }
}

/** `⋯` extras: once set, each pins into the bar as a removable chip */
type Extra = 'owner' | 'modified' | 'perm'
const EXTRA_KEYS: Extra[] = ['owner', 'modified', 'perm']

function extraOptions(t: TFn): Record<Extra, { label: string; values: Record<string, string> }> {
	return {
		owner: { label: t('Owner'), values: ownerLabels(t) },
		modified: { label: t('Modified'), values: modifiedLabels(t) },
		perm: { label: t('My permission'), values: permLabels(t) }
	}
}

/**
 * The Files filter bar: Recent/Starred, Type, Access, pinned extras + `⋯`,
 * Tags, Clear; then Sort and List/Grid at the end of the row, wrapping together to a right-aligned
 * second row when they don't fit (on phones they always have their own row). All filter state is
 * in the URL (`useFilesFilters`). When the bar itself is narrower than 720px (`useNarrow`) it
 * collapses to `[Filters · n] [Tags]`, the rest moving into a Filters sheet, plus a scrolling row of
 * the active filters. Hide-on-scroll (`autoHide`) follows `isMobile`.
 */
export function FilterBar({
	roomName,
	folderName,
	showKept = false,
	onShowKept
}: {
	roomName: string
	folderName?: string
	/** The list shows the originals kept by upgrades (not a URL filter: the caller's view state) */
	showKept?: boolean
	/** Absent: "Show originals" is not offered */
	onShowKept?: (show: boolean) => void
}) {
	const { t } = useTranslation()
	const { filters, effectiveScope, activeCount, setFilter, clearAll } = useFilesFilters()
	const [sort, setSort] = useAtom(sortAtom)
	const [displayMode, setDisplayMode] = useAtom(displayModeAtom)
	const isMobile = useIsMobile()
	// Collapse on the bar's own width (a docked details panel narrows it), not the viewport
	const barRef = React.useRef<HTMLDivElement>(null)
	const narrow = useNarrow(barRef, 720)
	const [sheetOpen, setSheetOpen] = React.useState(false)

	// A finder flipping the derived scope (no explicit `scope`): announce it
	const prevScope = React.useRef(effectiveScope)
	const [announce, setAnnounce] = React.useState('')
	React.useEffect(() => {
		const prev = prevScope.current
		prevScope.current = effectiveScope
		if (prev === effectiveScope || filters.scope) return
		setAnnounce(
			effectiveScope === 'room'
				? t('Searching all of {{place}}, including subfolders', { place: roomName })
				: t('Back to {{place}}', { place: folderName ?? roomName })
		)
	}, [effectiveScope, filters.scope, roomName, folderName, t])
	const canClear = activeCount > 0 || !!filters.scope || showKept
	function clear() {
		if (showKept) onShowKept?.(false)
		clearAll()
	}

	const types = typeLabels(t)
	const accesses = accessLabels(t)
	const typeProps = {
		label: t('Type'),
		allLabel: t('Any type'),
		options: (Object.keys(types) as FilesType[]).map((v) => ({ value: v, label: types[v] })),
		value: filters.type ?? undefined,
		onChange: (v: FilesType | undefined) => setFilter({ type: v ?? null })
	}
	const extras = extraOptions(t)
	const sorts = sortLabels(t)
	const unpinned = EXTRA_KEYS.filter((key) => !filters[key])
	// The sheet's own filters: everything but the name search and the Tags button
	const sheetCount = countActiveFilters({ ...filters, q: '', tags: [] }) + (showKept ? 1 : 0)

	function nextAccess(value: FilesAccess): FilesAccess[] {
		return filters.access.includes(value)
			? filters.access.filter((a) => a !== value)
			: [...filters.access, value]
	}

	function toggleAccess(evt: React.MouseEvent, value: FilesAccess) {
		// Multi-select: keep the menu open
		evt.preventDefault()
		setFilter({ access: nextAccess(value) })
	}

	const finderToggles = (
		<>
			<Tag
				icon={<IcRecent />}
				pressed={filters.recent}
				onClick={() => setFilter({ recent: !filters.recent })}
			>
				{t('Recent')}
			</Tag>
			<Tag
				icon={filters.starred ? <IcUnstar /> : <IcStar />}
				pressed={filters.starred}
				onClick={() => setFilter({ starred: !filters.starred })}
			>
				{t('Starred')}
			</Tag>
		</>
	)

	const sortControl = filters.recent ? (
		<Button
			variant="ghost"
			size="sm"
			icon={<IcSortDesc />}
			disabledReason={t('Sorted by last opened while Recent is on')}
		>
			{t('Last opened')}
		</Button>
	) : (
		<Menu
			placement="bottom-end"
			trigger={
				<Button
					variant="ghost"
					size="sm"
					icon={sort.dir === 'asc' ? <IcSortAsc /> : <IcSortDesc />}
					aria-label={t('Sort by {{field}}', { field: sorts[sort.field] })}
				>
					{sorts[sort.field]}
				</Button>
			}
		>
			{(Object.keys(sorts) as FilesSortField[]).map((field) => (
				<MenuItem
					key={field}
					label={sorts[field]}
					selected={sort.field === field}
					onClick={() => sort.field !== field && setSort(nextSort(sort, field))}
				/>
			))}
			<MenuDivider />
			<MenuItem
				label={t('Ascending')}
				selected={sort.dir === 'asc'}
				onClick={() => setSort({ ...sort, dir: 'asc' })}
			/>
			<MenuItem
				label={t('Descending')}
				selected={sort.dir === 'desc'}
				onClick={() => setSort({ ...sort, dir: 'desc' })}
			/>
		</Menu>
	)

	const layoutControl = (
		<Segmented
			size="sm"
			aria-label={t('Layout')}
			value={displayMode}
			onChange={(v) => setDisplayMode(v as DisplayMode)}
		>
			<SegmentedItem value="list" icon={IcList} label={t('List')} />
			<SegmentedItem value="grid" icon={IcGridView} label={t('Grid')} />
		</Segmented>
	)

	const tagFilter = <TagFilter selected={filters.tags} onChange={(tags) => setFilter({ tags })} />

	const extraChips = EXTRA_KEYS.map((key) => {
		const value = filters[key]
		if (!value) return null
		const { label, values } = extras[key]
		return (
			<Tag
				key={key}
				color="primary"
				onRemove={() => setFilter({ [key]: null } as FilesFilterUpdates)}
				removeLabel={t('Remove {{filter}} filter', { filter: label })}
			>
				{`${label}: ${values[value]}`}
			</Tag>
		)
	})

	const keptChip = showKept && (
		<RemovableChip label={t('Originals')} onRemove={() => onShowKept?.(false)} />
	)

	// Collapsed: the active sheet filters as a scrolling row of removable chips
	const activeRow = narrow && sheetCount > 0 && (
		<Toolbar className="filter-bar scroll" aria-label={t('Active filters')}>
			{filters.recent && (
				<RemovableChip label={t('Recent')} onRemove={() => setFilter({ recent: null })} />
			)}
			{filters.starred && (
				<RemovableChip label={t('Starred')} onRemove={() => setFilter({ starred: null })} />
			)}
			{filters.type && (
				<RemovableChip
					label={types[filters.type]}
					onRemove={() => setFilter({ type: null })}
				/>
			)}
			{filters.access.map((a) => (
				<RemovableChip
					key={`access-${a}`}
					label={accesses[a]}
					onRemove={() => setFilter({ access: nextAccess(a) })}
				/>
			))}
			{extraChips}
			{keptChip}
		</Toolbar>
	)

	const sheet = (
		<ActionSheet isOpen={sheetOpen} onClose={() => setSheetOpen(false)} title={t('Filters')}>
			<VBox gap={3} padding={2}>
				<SheetGroup label={t('Filters')}>
					{finderToggles}
					{onShowKept && (
						<Tag pressed={showKept} onClick={() => onShowKept(!showKept)}>
							{t('Show originals')}
						</Tag>
					)}
				</SheetGroup>
				<FilterSheetGroup {...typeProps} />
				<SheetGroup label={t('Access')}>
					{(Object.keys(accesses) as FilesAccess[]).map((access) => (
						<Tag
							key={access}
							pressed={filters.access.includes(access)}
							onClick={() => setFilter({ access: nextAccess(access) })}
						>
							{accesses[access]}
						</Tag>
					))}
				</SheetGroup>
				{EXTRA_KEYS.map((key) => (
					<SheetGroup key={key} label={extras[key].label}>
						{Object.entries(extras[key].values).map(([value, label]) => (
							<Tag
								key={value}
								pressed={filters[key] === value}
								onClick={() =>
									setFilter({
										[key]: filters[key] === value ? null : value
									} as FilesFilterUpdates)
								}
							>
								{label}
							</Tag>
						))}
					</SheetGroup>
				))}
				{canClear && (
					<Button variant="ghost" onClick={clear}>
						{t('Clear filters')}
					</Button>
				)}
			</VBox>
		</ActionSheet>
	)

	return (
		<>
			<VBox gap={0} className="files-filters">
				<Toolbar
					ref={barRef}
					className="filter-bar flex-wrap"
					// Hides on scroll down on phones; the header sits above the scroll area, so it
					// is sticky by construction. Reduced motion is handled in OpalUI c-toolbar.css.
					autoHide={isMobile}
					aria-label={t('Filters')}
				>
					<VisuallyHidden aria-live="polite">{announce}</VisuallyHidden>
					{narrow ? (
						<>
							<Tag
								icon={<IcFilter />}
								color={sheetCount > 0 ? 'primary' : undefined}
								count={sheetCount || undefined}
								aria-haspopup="dialog"
								onClick={() => setSheetOpen(true)}
							>
								{t('Filters')}
							</Tag>
							{tagFilter}
						</>
					) : (
						<>
							{finderToggles}
							<FilterMenu {...typeProps} />
							<Menu
								trigger={
									<Tag
										caret
										color={filters.access.length > 0 ? 'primary' : undefined}
										count={filters.access.length || undefined}
									>
										{t('Access')}
									</Tag>
								}
							>
								{(Object.keys(accesses) as FilesAccess[]).map((access) => (
									<MenuItem
										key={access}
										label={accesses[access]}
										checked={filters.access.includes(access)}
										onClick={(evt) => toggleAccess(evt, access)}
									/>
								))}
							</Menu>
							{extraChips}
							{keptChip}
							{(unpinned.length > 0 || onShowKept) && (
								<Menu
									trigger={
										<Button
											variant="ghost"
											size="sm"
											icon={<IcMore />}
											aria-label={t('More filters')}
										/>
									}
								>
									{unpinned.map((key) => (
										<SubMenuItem key={key} label={extras[key].label}>
											{Object.entries(extras[key].values).map(
												([value, label]) => (
													<MenuItem
														key={value}
														label={label}
														onClick={() =>
															setFilter({
																[key]: value
															} as FilesFilterUpdates)
														}
													/>
												)
											)}
										</SubMenuItem>
									))}
									{onShowKept && unpinned.length > 0 && <MenuDivider />}
									{onShowKept && (
										<MenuItem
											label={t('Show originals')}
											checked={showKept}
											onClick={() => onShowKept(!showKept)}
										/>
									)}
								</Menu>
							)}
							<ToolbarDivider />
							{tagFilter}
							{canClear && (
								<Button variant="ghost" size="sm" onClick={clear}>
									{t('Clear')}
								</Button>
							)}
						</>
					)}
					{/* ms-auto, not a spacer: a spacer stays behind on row 1 when this group wraps */}
					{!narrow && (
						<HBox gap={1} className="ms-auto" role="group" aria-label={t('View')}>
							{sortControl}
							{layoutControl}
						</HBox>
					)}
				</Toolbar>
				{activeRow}
				{narrow && (
					<Toolbar autoHide aria-label={t('View')}>
						{sortControl}
						<ToolbarSpacer />
						{layoutControl}
					</Toolbar>
				)}
			</VBox>
			{narrow && sheet}
			{filters.type === 'image' && (
				<Text size="sm" emphasis="muted">
					{t('Folders are hidden while filtering by Images')}
				</Text>
			)}
		</>
	)
}

// vim: ts=4
