// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	Button,
	HBox,
	Heading,
	ProfilePicture,
	Text,
	TimeFormat,
	useApi,
	useAuth,
	VBox
} from '@cloudillo/react'
import type { ActionView, Profile } from '@cloudillo/types'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router-dom'

import { useApiContext, useCtx } from '../../context/index.js'
import { feedPath, profilePath } from '../../routes.js'
import { postText } from './feed-query.js'

const STACK_MAX = 5

function AvatarStack({
	profiles,
	srcTag,
	to,
	label,
	total = profiles.length
}: {
	profiles: Profile[]
	srcTag: string
	to: string
	label: string
	/** Full count when `profiles` is only the first page */
	total?: number
}) {
	if (!profiles.length) return null
	const extra = total - Math.min(profiles.length, STACK_MAX)
	return (
		<VBox gap={1}>
			<Text size="sm" emphasis="muted">
				{label}
			</Text>
			<Link to={to} aria-label={label}>
				<HBox gap={1} align="center">
					{profiles.slice(0, STACK_MAX).map((p) => (
						<ProfilePicture
							key={p.idTag}
							profile={p}
							srcTag={srcTag}
							size="sm"
							alt={p.name || p.idTag}
						/>
					))}
					{extra > 0 && (
						<Text size="sm" emphasis="muted">
							+{extra}
						</Text>
					)}
				</HBox>
			</Link>
		</VBox>
	)
}

function CommunityBlock({ community }: { community: string }) {
	const { t } = useTranslation()
	const { getClientFor } = useApiContext()
	const base = useCtx().base
	const [members, setMembers] = React.useState<Profile[]>([])
	const [total, setTotal] = React.useState(0)
	const [adminTotal, setAdminTotal] = React.useState<number | undefined>()

	React.useEffect(() => {
		const client = getClientFor(community, { auth: 'preferred' })
		if (!client) return
		let cancelled = false
		// Role order puts the admins first; the totals size the `+N`s past the first page.
		// `role` is a minimum role, so `leader` counts every admin.
		Promise.all([
			client.profiles.listWithMeta({
				type: 'person',
				connection: 'connected',
				sort: 'role',
				limit: 12
			}),
			client.profiles.listWithMeta({
				type: 'person',
				connection: 'connected',
				role: 'leader',
				limit: 1
			})
		])
			.then(([{ data, meta }, { meta: adminMeta }]) => {
				if (cancelled) return
				// `connected === true` is the membership signal (as in profile.tsx's member list)
				const list = (data as Profile[]).filter((p) => p.connected === true)
				setMembers(list)
				setTotal(meta.total ?? list.length)
				setAdminTotal(adminMeta.total)
			})
			.catch((err) => console.error('Failed to load community members', err))
		return () => {
			cancelled = true
		}
	}, [community, getClientFor])

	// Empty for a non-member: the server drops `roles` for them.
	const admins = members.filter((p) => p.roles?.includes('leader'))
	const to = profilePath(base, community, 'connections')
	const adminCount = adminTotal ?? admins.length
	if (!members.length) return null
	return (
		<VBox gap={2}>
			<Heading level={3} size="sm">
				{t('Community')}
			</Heading>
			<AvatarStack
				profiles={admins}
				srcTag={community}
				to={to}
				label={t('Admins')}
				total={adminCount}
			/>
			<AvatarStack
				profiles={members.filter((p) => !p.roles?.includes('leader'))}
				srcTag={community}
				to={to}
				label={t('Members')}
				total={total - adminCount}
			/>
		</VBox>
	)
}

function StarredBlock({
	community,
	refreshKey,
	onSeeAll
}: {
	community?: string
	refreshKey: unknown
	onSeeAll: () => void
}) {
	const { t } = useTranslation()
	const [auth] = useAuth()
	// Stars live on the reader's home node only; a community node answers 403.
	const { api: homeApi } = useApi(auth?.idTag ?? null)
	const base = useCtx().base
	const [posts, setPosts] = React.useState<ActionView[] | undefined>()

	React.useEffect(() => {
		if (!homeApi) return
		let cancelled = false
		// `refreshKey` bumps after a star PATCH has landed
		homeApi.actions
			.list({
				starred: true,
				limit: 5,
				type: ['POST', 'REPOST'],
				include: ['subject'],
				...(community ? { audienceIdTag: community } : {})
			})
			.then((list) => {
				if (!cancelled) setPosts(list)
			})
			.catch((err) => console.error('Failed to load starred posts', err))
		return () => {
			cancelled = true
		}
	}, [homeApi, community, refreshKey])

	return (
		<VBox gap={2}>
			<HBox gap={2} align="center">
				<Heading level={3} size="sm" className="flex-fill">
					{t('Starred')}
				</Heading>
				{!!posts?.length && (
					<Button variant="link" size="sm" onClick={onSeeAll}>
						{t('See all')}
					</Button>
				)}
			</HBox>
			{posts && !posts.length && (
				<Text size="sm" emphasis="muted">
					{t('Star a post to keep it here.')}
				</Text>
			)}
			{posts?.map((a) => (
				<Link key={a.id} to={feedPath(base, a.id)}>
					<HBox gap={2}>
						<ProfilePicture
							profile={a.issuer}
							srcTag={a.issuer.idTag}
							size="xs"
							alt={a.issuer.name || a.issuer.idTag}
						/>
						<VBox className="flex-fill w-min-0">
							<HBox className="g-1 text-sm">
								<Text truncate className="flex-fill">
									{a.issuer.name || a.issuer.idTag}
								</Text>
								<Text emphasis="muted">
									<TimeFormat time={a.createdAt} />
								</Text>
							</HBox>
							<Text size="sm" emphasis="muted" truncate>
								{postText(a) ||
									(a.subjectAction ? postText(a.subjectAction) : '') ||
									''}
							</Text>
						</VBox>
					</HBox>
				</Link>
			))}
		</VBox>
	)
}

/** The Feed's right panel (≥ xl): community admins/members and the last 5 starred posts. */
export function FeedInfoPanel({
	community,
	starRefreshKey,
	onSeeAllStarred
}: {
	/** The community context's idTag; undefined on the home feed (Starred block only). */
	community?: string
	/** Changes after every saved star toggle, so the Starred block refetches. */
	starRefreshKey: unknown
	onSeeAllStarred: () => void
}) {
	return (
		<VBox gap={3} padding={2}>
			{/* Keyed: a community switch remounts with empty state, so nothing stale flashes */}
			{community && <CommunityBlock key={community} community={community} />}
			<StarredBlock
				key={`starred:${community ?? '~'}`}
				community={community}
				refreshKey={starRefreshKey}
				onSeeAll={onSeeAllStarred}
			/>
		</VBox>
	)
}

// vim: ts=4
