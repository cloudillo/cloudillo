// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	ActionSheet,
	Badge,
	Button,
	IcFilter,
	Segmented,
	SegmentedItem,
	Tag,
	Toolbar,
	useIsMobile,
	VBox
} from '@cloudillo/react'
import { useAtom } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { IcStar, IcUnstar } from '../../icons.js'
import {
	FilterMenu,
	FilterSheetGroup,
	RemovableChip,
	SheetGroup,
	useNarrow
} from '../../ui/filter-bar.js'
import { TagFilter } from '../../ui/TagFilter.js'
import { type FeedViewMode, feedViewModeAtom } from './atoms.js'
import { FEED_ACCESS, FEED_TYPES, type FeedAccess, type FeedType } from './feed-query.js'

type TFn = ReturnType<typeof useTranslation>['t']

function typeLabels(t: TFn): Record<FeedType, string> {
	return {
		posts: t('Posts'),
		images: t('Images'),
		videos: t('Videos'),
		docs: t('Documents'),
		reposts: t('Reposts')
	}
}
function accessLabels(t: TFn): Record<FeedAccess, string> {
	return {
		public: t('Public'),
		followers: t('Followers'),
		connected: t('Connected'),
		direct: t('Direct')
	}
}

export interface FeedFilterBarProps {
	/** Unread and Starred need a viewer; guests get neither chip */
	signedIn: boolean
	/** `tab=unread`: the other filter chips are locked */
	unread: boolean
	/** New-content dot on the Unread chip */
	hasUnread: boolean
	onUnreadToggle: () => void
	starred: boolean
	type?: FeedType
	access?: FeedAccess
	tag?: string
	/** Writes URL keys (`starred`, `type`, `access`, `tag`); `undefined` removes the key */
	onChange: (patch: Record<string, string | undefined>) => void
}

/**
 * The feed's chip bar: Unread · Starred · Type · Access · Tags, View at the end. Every filter is a
 * URL key written through `onChange`. When the bar is narrower than 720px (`useNarrow`)
 * Starred/Type/Access move into a Filters sheet, with the active ones as a row of removable chips.
 * Hide-on-scroll (`autoHide`) follows `isMobile`.
 */
export function FeedFilterBar({
	signedIn,
	unread,
	hasUnread,
	onUnreadToggle,
	starred,
	type,
	access,
	tag,
	onChange
}: FeedFilterBarProps) {
	const { t } = useTranslation()
	const [viewMode, setViewMode] = useAtom(feedViewModeAtom)
	const isMobile = useIsMobile()
	// Collapse on the bar's own width (a docked info panel narrows it), not the viewport
	const barRef = React.useRef<HTMLDivElement>(null)
	const narrow = useNarrow(barRef, 720)
	const [sheetOpen, setSheetOpen] = React.useState(false)

	const types = typeLabels(t)
	const accesses = accessLabels(t)
	const typeProps = {
		label: t('Type'),
		allLabel: t('All types'),
		options: FEED_TYPES.map((v) => ({ value: v, label: types[v] })),
		value: type,
		onChange: (v: FeedType | undefined) => onChange({ type: v })
	}
	const accessProps = {
		label: t('Access'),
		allLabel: t('Any access'),
		options: FEED_ACCESS.map((v) => ({ value: v, label: accesses[v] })),
		value: access,
		onChange: (v: FeedAccess | undefined) => onChange({ access: v })
	}
	const sheetCount = (starred ? 1 : 0) + (type ? 1 : 0) + (access ? 1 : 0)
	// Unread is exclusive: the other chips render as disabled buttons (`Tag` has no disabled state)
	const lockReason = unread ? t('Unread shows everything new') : undefined

	function locked(key: string, label: string, icon?: React.ReactNode) {
		return (
			<Button key={key} variant="ghost" size="sm" icon={icon} disabledReason={lockReason}>
				{label}
			</Button>
		)
	}

	const unreadChip = signedIn && (
		<Tag pressed={unread} onClick={onUnreadToggle}>
			{t('Unread')}
			{hasUnread && <Badge dot color="accent" aria-label={t('New content')} />}
		</Tag>
	)

	const starredToggle = (
		<Tag
			icon={starred ? <IcUnstar /> : <IcStar />}
			pressed={starred}
			onClick={() => onChange({ starred: starred ? undefined : '1' })}
		>
			{t('Starred')}
		</Tag>
	)
	const starredChip =
		signedIn && (lockReason ? locked('starred', t('Starred'), <IcStar />) : starredToggle)

	const typeChip = lockReason ? locked('type', t('Type')) : <FilterMenu {...typeProps} />

	const accessChip = lockReason ? locked('access', t('Access')) : <FilterMenu {...accessProps} />

	// The backend `tag` filter is single-valued: the last pick wins
	const tagChip = lockReason ? (
		locked('tags', tag ? `${t('Tags')}: ${tag}` : t('Tags'))
	) : (
		<TagFilter
			source="posts"
			selected={tag ? [tag] : []}
			onChange={(tags) => onChange({ tag: tags.at(-1) })}
		/>
	)

	const viewControl = (
		<Segmented
			size="sm"
			className="ms-auto"
			aria-label={t('View')}
			value={viewMode}
			onChange={(v) => setViewMode(v as FeedViewMode)}
		>
			<SegmentedItem value="full">{t('Full')}</SegmentedItem>
			<SegmentedItem value="compact">{t('Compact')}</SegmentedItem>
		</Segmented>
	)

	const activeRow = narrow && !lockReason && sheetCount > 0 && (
		<Toolbar className="filter-bar scroll" aria-label={t('Active filters')}>
			{starred && (
				<RemovableChip
					label={t('Starred')}
					onRemove={() => onChange({ starred: undefined })}
				/>
			)}
			{type && (
				<RemovableChip label={types[type]} onRemove={() => onChange({ type: undefined })} />
			)}
			{access && (
				<RemovableChip
					label={accesses[access]}
					onRemove={() => onChange({ access: undefined })}
				/>
			)}
		</Toolbar>
	)

	const sheet = (
		<ActionSheet isOpen={sheetOpen} onClose={() => setSheetOpen(false)} title={t('Filters')}>
			<VBox gap={3} padding={2}>
				{signedIn && <SheetGroup label={t('Filters')}>{starredToggle}</SheetGroup>}
				<FilterSheetGroup {...typeProps} />
				<FilterSheetGroup {...accessProps} />
				{sheetCount > 0 && (
					<Button
						variant="ghost"
						onClick={() =>
							onChange({ starred: undefined, type: undefined, access: undefined })
						}
					>
						{t('Clear filters')}
					</Button>
				)}
			</VBox>
		</ActionSheet>
	)

	return (
		<>
			<VBox gap={0}>
				<Toolbar
					ref={barRef}
					className="filter-bar flex-wrap"
					autoHide={isMobile}
					aria-label={t('Filters')}
				>
					{unreadChip}
					{narrow ? (
						lockReason ? (
							locked('filters', t('Filters'), <IcFilter />)
						) : (
							<Tag
								icon={<IcFilter />}
								color={sheetCount > 0 ? 'primary' : undefined}
								count={sheetCount || undefined}
								aria-haspopup="dialog"
								onClick={() => setSheetOpen(true)}
							>
								{t('Filters')}
							</Tag>
						)
					) : (
						<>
							{starredChip}
							{typeChip}
							{accessChip}
						</>
					)}
					{tagChip}
					{viewControl}
				</Toolbar>
				{activeRow}
			</VBox>
			{narrow && sheet}
		</>
	)
}

// vim: ts=4
