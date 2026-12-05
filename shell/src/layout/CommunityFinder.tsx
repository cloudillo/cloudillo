// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The community finder body, shared by the desktop `[▦]` popup and the mobile community
 * sheet: search over the user's own communities, a list of cards (tap switches; ⋮ pins or
 * opens the profile),
 * and — sheet only — the pinned row with the personal tile first.
 *
 * The DOM order is always pinned → search → list → footer, so Tab order reads the same on
 * both. The sheet flips it visually (`column-reverse`) to put the pinned row and the
 * search field next to the thumb, with the best match right above the input.
 */

import {
	Badge,
	Button,
	HBox,
	Heading,
	IcMore,
	IcPin,
	IdentityTag,
	Menu,
	MenuItem,
	mergeClasses,
	SearchInput,
	SortableList,
	Text,
	useAuth,
	VBox
} from '@cloudillo/react'
import { useAtomValue } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'

import { resolveContextColor } from '../context/context-colors.js'
import { useEnterPin } from '../context/hat-entry.js'
import {
	activeContextAtom,
	activePinKey,
	type CommunityRef,
	ContextTools,
	communitiesAtom,
	contextColorsAtom,
	partnerCommunitiesAtom,
	pinKeyFor,
	recentCommunitiesAtom,
	useCommunitiesList,
	useContextSwitchNav,
	useCtx
} from '../context/index.js'
import { ProfileContextMenu, useProfileContextMenu } from '../context/profile-context-menu.js'
import { IcProfile, IcUnpin } from '../icons.js'
import { unreadCountAtom } from '../read-position.js'
import { communityMapPath, HOME_BASE, profilePath, scopePath } from '../routes.js'
import { useSearch } from '../search.js'
import { ContextAvatar, ContextChip } from '../ui/ContextChip.js'
import { buildCommunitySections } from './community-sections.js'

interface CommunityCardProps {
	community: CommunityRef
	isActive: boolean
	isPinned: boolean
	onSwitch: () => void
	onTogglePin: () => void
	onProfile: () => void
}

function CommunityCard({
	community,
	isActive,
	isPinned,
	onSwitch,
	onTogglePin,
	onProfile
}: CommunityCardProps) {
	const { t } = useTranslation()
	const unreadCounts = useAtomValue(unreadCountAtom)
	const { idTag, name, isPending, unreadCount } = community

	return (
		<HBox
			className={mergeClasses('c-community-card', isActive && 'active')}
			aria-current={isActive ? 'true' : undefined}
		>
			<Button variant="ghost" className="c-community-card-main" onClick={onSwitch}>
				<ContextAvatar
					idTag={idTag}
					profilePic={community.profilePic}
					type="community"
					pending={isPending}
					unread={!!unreadCounts[idTag]}
				/>
				<VBox className="c-community-card-text">
					<Text weight="medium" truncate>
						{name}
					</Text>
					<Text size="xs" emphasis="muted" truncate>
						<IdentityTag idTag={idTag} />
						{isPending && ` · ${t('Setting up...')}`}
					</Text>
				</VBox>
				{!isPending && unreadCount > 0 && <Badge color="error">{unreadCount}</Badge>}
			</Button>
			<Menu
				placement="bottom-end"
				trigger={
					<Button
						kind="nav-link"
						className="c-community-card-action"
						aria-label={t('Actions for {{name}}', { name })}
					>
						<IcMore />
					</Button>
				}
			>
				<MenuItem
					icon={isPinned ? <IcUnpin /> : <IcPin />}
					label={isPinned ? t('Unpin from strip') : t('Pin to strip')}
					onClick={onTogglePin}
				/>
				<MenuItem icon={<IcProfile />} label={t('View profile')} onClick={onProfile} />
			</Menu>
		</HBox>
	)
}

/** Sheet only: the personal tile, then the pinned communities, as a horizontal scroller. */
function PinnedRow({ onDone }: { onDone: () => void }) {
	const { t } = useTranslation()
	const [auth] = useAuth()
	const activeContext = useAtomValue(activeContextAtom)
	const partners = useAtomValue(partnerCommunitiesAtom)
	const unreadCounts = useAtomValue(unreadCountAtom)
	const colors = useAtomValue(contextColorsAtom)
	const { pinnedEntries, pinnedKeys } = useCommunitiesList()
	const handleSwitch = useContextSwitchNav()
	const enterPin = useEnterPin()
	const { menuState, closeMenu, getTriggerProps, wrapClick } = useProfileContextMenu()

	if (!auth?.idTag) return null

	const activeKey = activePinKey(pinnedKeys, activeContext, partners)
	const entries = [
		{
			idTag: auth.idTag,
			name: auth.name ?? auth.idTag,
			profilePic: auth.profilePic,
			isPending: false,
			unreadCount: 0,
			pinKey: auth.idTag,
			hat: undefined,
			type: 'me' as const
		},
		...pinnedEntries.map((c) => ({
			...c,
			isPending: !!c.isPending,
			type: 'community' as const
		}))
	]

	return (
		<HBox
			scroll
			gap={2}
			className="c-community-pinned"
			role="toolbar"
			aria-label={t('Pinned communities')}
		>
			{entries.map((entry) => {
				const label = entry.type === 'me' ? t('My profile') : entry.name
				const active =
					entry.type === 'me'
						? activeContext?.idTag === entry.idTag
						: entry.pinKey === activeKey
				return (
					<ContextChip
						key={entry.pinKey}
						orientation="vertical"
						idTag={entry.idTag}
						profilePic={entry.profilePic}
						type={entry.type}
						pending={entry.isPending}
						unread={!!unreadCounts[entry.idTag]}
						count={entry.unreadCount || undefined}
						name={entry.name}
						hat={active ? activeContext?.hat : entry.hat}
						active={active}
						color={resolveContextColor(colors, entry.pinKey, entry.type === 'me')}
						aria-label={
							entry.isPending ? t('{{name}} (setting up)', { name: label }) : label
						}
						title={entry.name}
						onClick={wrapClick(() => {
							if (entry.type === 'me') handleSwitch(entry.idTag)
							else enterPin(entry.pinKey)
							onDone()
						})}
						{...getTriggerProps({
							idTag: entry.idTag,
							name: entry.name,
							type: entry.type,
							pinKey: entry.type === 'community' ? entry.pinKey : undefined
						})}
					/>
				)
			})}
			{menuState && (
				<ProfileContextMenu
					target={menuState.target}
					position={menuState.position}
					onClose={closeMenu}
				/>
			)}
		</HBox>
	)
}

export interface CommunityFinderProps {
	variant: 'popup' | 'sheet'
	/** Close the surface — after a switch or a navigation. */
	onDone: () => void
	/** Inside a `SortableGroup` (desktop popup): cards drag onto the context strip. */
	draggable?: boolean
}

/** Source-only card lists never receive a reorder; the strip's list handles the drop. */
const noReorder = () => {}

export function CommunityFinder({ variant, onDone, draggable }: CommunityFinderProps) {
	const { t } = useTranslation()
	const ctx = useCtx()
	const navigate = useNavigate()
	const activeContext = useAtomValue(activeContextAtom)
	const communities = useAtomValue(communitiesAtom)
	const recentCommunities = useAtomValue(recentCommunitiesAtom)
	const { pinnedKeys, togglePinCommunity } = useCommunitiesList()
	const handleSwitch = useContextSwitchNav()
	const [query, setQuery] = React.useState('')
	const [, setSearch] = useSearch()

	const sections = buildCommunitySections(communities, recentCommunities, query)
	const titles = { recent: t('Recent'), all: t('All'), results: t('Results') }

	const renderCard = (community: CommunityRef) => {
		const pinKey = pinKeyFor(community.idTag, pinnedKeys)
		return (
			<CommunityCard
				key={community.idTag}
				community={community}
				isActive={activeContext?.idTag === community.idTag}
				isPinned={!!pinKey}
				onSwitch={() => {
					handleSwitch(community.idTag)
					onDone()
				}}
				onTogglePin={() => togglePinCommunity(community.idTag)}
				onProfile={() => {
					navigate(profilePath(ctx.base, community.idTag))
					onDone()
				}}
			/>
		)
	}

	return (
		<VBox className={mergeClasses('c-community-finder', variant)}>
			{variant === 'sheet' && <PinnedRow onDone={onDone} />}
			<SearchInput
				value={query}
				placeholder={t('Find a community…')}
				aria-label={t('Find a community…')}
				// The popup is opened to type into; on mobile, don't pop the keyboard
				// over the list unasked.
				autoFocus={variant === 'popup'}
				onChange={(evt) => setQuery(evt.target.value)}
			/>
			<VBox className="c-community-finder-list">
				{sections.map((section) => (
					<VBox key={section.key} className="c-community-finder-section">
						<Heading level={6} overline>
							{titles[section.key]}
						</Heading>
						{draggable ? (
							// Keys are bare idTags: the sections are disjoint, and the strip
							// reads the key of a dropped card as its idTag.
							<SortableList
								items={section.rows}
								getKey={(c) => c.idTag}
								getLabel={(c) => c.name}
								group={`finder-${section.key}`}
								sortable={false}
								handle={false}
								onReorder={noReorder}
								className="c-community-finder-rows"
								renderItem={renderCard}
							/>
						) : (
							<VBox className="c-community-finder-rows">
								{section.rows.map(renderCard)}
							</VBox>
						)}
					</VBox>
				))}
				{!sections.length && (
					<Text as="p" emphasis="muted" className="p-2">
						{communities.length
							? t('No community matches.')
							: t('You are not a member of any community yet.')}
					</Text>
				)}
			</VBox>
			<VBox className="c-community-finder-footer">
				{variant === 'sheet' && <ContextTools onNavigate={onDone} />}
				<HBox justify="between" align="center" className="c-community-finder-links">
					<Button
						variant="link"
						onClick={() => {
							const q = query.trim()
							setSearch({ query: q ? `@${q}` : '@' })
							onDone()
						}}
					>
						{t('Find a community')}
					</Button>
					<Button
						variant="link"
						href={scopePath(ctx.base, 'communities')}
						onClick={onDone}
					>
						{t('Manage all')} →
					</Button>
					<Button variant="link" href={communityMapPath(HOME_BASE)} onClick={onDone}>
						{t('Community map')} →
					</Button>
				</HBox>
			</VBox>
		</VBox>
	)
}

// vim: ts=4
