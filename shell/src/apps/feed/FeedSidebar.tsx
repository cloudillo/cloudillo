// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { PorchEntry } from '@cloudillo/core'
import {
	HBox,
	IcAll,
	IcCommunity,
	IcPerson,
	Nav,
	ProfilePicture,
	roomTitleHint,
	Text,
	VBox
} from '@cloudillo/react'
import type { TFunction } from 'i18next'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type { CommunityRef } from '../../context/index.js'
import { IcFollowing, IcPeople, IcRoom } from '../../icons.js'

export type SourceFilter = 'all' | 'mine' | 'people' | 'communities' | 'following'

export const SOURCE_FILTERS: readonly SourceFilter[] = [
	'all',
	'mine',
	'people',
	'communities',
	'following'
]

interface SourceOption {
	value: SourceFilter
	label: string
	icon: React.ComponentType
}

/** The sidebar's source items: the top group, and the *More* section */
function getSourceFilters(
	t: TFunction,
	isOwnContext: boolean
): { top: SourceOption[]; more: SourceOption[] } {
	const all: SourceOption = { value: 'all', label: t('All posts'), icon: IcAll }
	const more: SourceOption[] = [
		{ value: 'mine', label: t('Mine'), icon: IcPerson },
		{ value: 'following', label: t('Following'), icon: IcFollowing }
	]
	if (!isOwnContext) return { top: [all], more }
	return {
		top: [
			all,
			{ value: 'people', label: t('People'), icon: IcPeople },
			{ value: 'communities', label: t('Communities'), icon: IcCommunity }
		],
		more
	}
}

export interface FeedSidebarProps {
	viewMode: 'unread' | 'feed' | 'drafts'
	isOwnContext: boolean
	sourceFilter: SourceFilter
	onSourceChange: (source: SourceFilter) => void
	narrowToCommunity: string | undefined
	onNarrowToCommunityChange: (idTag: string | undefined) => void
	communities: CommunityRef[]
	/** Context feed only: the rooms the reader is in. */
	rooms: PorchEntry[]
	/** The `?room=` value (a bare name in a context feed). */
	room: string | undefined
	onRoomChange: (room: string | undefined) => void
	/** The community whose feed this is (absent in the home feed) */
	contextCommunity: CommunityRef | undefined
}

/** Feed navigation: where the posts come from. Filtering lives in the bar above the list. */
export const FeedSidebar = React.memo(function FeedSidebar({
	viewMode,
	isOwnContext,
	sourceFilter,
	onSourceChange,
	narrowToCommunity,
	onNarrowToCommunityChange,
	communities,
	rooms,
	room,
	onRoomChange,
	contextCommunity
}: FeedSidebarProps) {
	const { t } = useTranslation()
	const { top, more } = getSourceFilters(t, isOwnContext)

	const sourceItem = (opt: SourceOption) => (
		<React.Fragment key={opt.value}>
			<Nav.Item
				icon={<opt.icon />}
				label={opt.label}
				active={
					viewMode === 'feed' &&
					sourceFilter === opt.value &&
					!(opt.value === 'communities' && narrowToCommunity)
				}
				onClick={() => onSourceChange(opt.value)}
			/>
			{opt.value === 'communities' &&
				viewMode === 'feed' &&
				sourceFilter === 'communities' &&
				communities.map((c) => (
					<Nav.Item
						key={c.idTag}
						depth={1}
						icon={
							<ProfilePicture
								profile={{ profilePic: c.profilePic, type: 'community' }}
								srcTag={c.idTag}
								small
							/>
						}
						label={c.name}
						active={narrowToCommunity === c.idTag}
						onClick={() => onNarrowToCommunityChange(c.idTag)}
					/>
				))}
		</React.Fragment>
	)

	return (
		<VBox gap={2} className="pt-2">
			{contextCommunity && (
				<HBox gap={2} align="center" className="px-2">
					<ProfilePicture
						profile={{ ...contextCommunity, type: 'community' }}
						srcTag={contextCommunity.idTag}
						size="sm"
					/>
					<Text weight="semibold" truncate>
						{contextCommunity.name}
					</Text>
				</HBox>
			)}
			<Nav aria-label={t('Feed')}>
				<Nav.Section>{top.map(sourceItem)}</Nav.Section>
				<Nav.Section label={t('More')}>{more.map(sourceItem)}</Nav.Section>
				{rooms.length > 0 && (
					<Nav.Section label={t('Rooms')}>
						<Nav.Item
							icon={<IcAll />}
							label={t('All')}
							active={viewMode === 'feed' && !room}
							onClick={() => onRoomChange(undefined)}
						/>
						{rooms.map((r) => {
							const hint = roomTitleHint(r)
							return (
								<Nav.Item
									key={r.name}
									icon={<IcRoom />}
									label={
										<>
											~{r.name}
											{hint && <Text color="secondary"> {hint}</Text>}
										</>
									}
									active={viewMode === 'feed' && room === r.name}
									onClick={() => onRoomChange(r.name)}
								/>
							)
						})}
					</Nav.Section>
				)}
			</Nav>
		</VBox>
	)
})
