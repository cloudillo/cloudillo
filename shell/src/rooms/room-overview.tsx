// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { FileView, PorchEntry } from '@cloudillo/core'
import {
	AvatarGroup,
	Button,
	EmptyState,
	List,
	ListItem,
	LoadingSpinner,
	makeChannel,
	Panel,
	ProfilePicture,
	Text,
	TimeFormat,
	VBox
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { postText } from '../apps/feed/feed-query.js'
import { fileAppName, fileSrcIdTag } from '../apps/files/utils.js'
import { useLoaded, useTenantClient } from '../lib/use-loaded.js'
import { appPath, type CtxBase, feedPath, filesPath, roomsPath } from '../routes.js'
import { useAppConfig } from '../utils.js'
import { useRoomMemberIds } from './room-members.js'

export interface RoomOverviewProps {
	room: PorchEntry
	/** The room's tenant idTag */
	idTag: string
	base: CtxBase
	/** Show the member avatar strip (closed rooms, for admins and members) */
	showMembers: boolean
	/** Join control for a non-member (`useRoomActions().joinControl(room)`) */
	joinControl: React.ReactNode
}

function SeeAll({ href }: { href: string }) {
	const { t } = useTranslation()
	return (
		<Button variant="link" href={href}>
			{t('See all')}
		</Button>
	)
}

function RoomPreviews({ room, idTag, base }: { room: PorchEntry; idTag: string; base: CtxBase }) {
	const { t } = useTranslation()
	// The room's tenant, never the active context: that can lag behind the URL
	const api = useTenantClient(idTag)
	const [appConfig] = useAppConfig()
	const channel = makeChannel(idTag, room.name)

	const posts = useLoaded(
		api &&
			(() =>
				api.actions.list({
					type: ['POST'],
					status: ['active'],
					channel,
					sort: 'received',
					limit: 3
				})),
		'room posts',
		channel,
		[api]
	)
	// The files app's room scope, minus folders
	const files = useLoaded(
		api &&
			(() =>
				api.files.list({
					parentId: '__root__',
					channel,
					recursive: true,
					type: 'BLOB,CRDT,RTDB',
					sort: 'modified',
					sortDir: 'desc',
					limit: 5
				})),
		'room files',
		channel,
		[api]
	)

	/** Where `FilesApp.openFile` would open it; undefined with no app for it */
	function fileHref(file: FileView): string | undefined {
		if (!file.contentId) return
		const appName = fileAppName(appConfig?.mime, file)
		if (!appName) return
		return appPath(
			base,
			appName,
			`${fileSrcIdTag(file, { contextIdTag: idTag })}:${file.contentId}`
		)
	}

	return (
		<VBox gap={3}>
			<Panel
				title={t('Recent posts')}
				actions={<SeeAll href={feedPath(base, undefined, { room: room.name })} />}
			>
				{posts === undefined ? (
					<LoadingSpinner />
				) : posts === null ? (
					<EmptyState size="sm" title={t('Failed to load posts')} />
				) : !posts.length ? (
					<EmptyState size="sm" title={t('No posts yet')} />
				) : (
					<List variant="divided">
						{posts.map((post) => (
							<ListItem
								key={post.id}
								leading={
									<ProfilePicture
										profile={post.issuer}
										srcTag={post.issuer.idTag}
										size="sm"
									/>
								}
								href={feedPath(base, post.id)}
								title={post.issuer.name}
								subtitle={postText(post)?.split('\n')[0]}
								meta={<TimeFormat time={post.createdAt} />}
							/>
						))}
					</List>
				)}
			</Panel>
			<Panel
				title={t('Recent files')}
				actions={<SeeAll href={filesPath(base, { room: room.name })} />}
			>
				{files === undefined ? (
					<LoadingSpinner />
				) : files === null ? (
					<EmptyState size="sm" title={t('Failed to load files')} />
				) : !files.length ? (
					<EmptyState size="sm" title={t('No files yet')} />
				) : (
					<List variant="divided">
						{files.map((file) => (
							<ListItem
								key={file.id}
								href={fileHref(file)}
								title={file.fileName}
								meta={<TimeFormat time={file.modifiedAt ?? file.createdAt} />}
							/>
						))}
					</List>
				)}
			</Panel>
		</VBox>
	)
}

function MembersStrip({ room, idTag, base }: { room: PorchEntry; idTag: string; base: CtxBase }) {
	const { t } = useTranslation()
	const members = useRoomMemberIds(idTag, room.name)
	return (
		<Panel
			title={t('Members')}
			actions={<SeeAll href={roomsPath(base, room.name, 'members')} />}
		>
			{members === undefined ? (
				<LoadingSpinner />
			) : members === null ? (
				<EmptyState size="sm" title={t('Failed to load room members')} />
			) : !members.length ? (
				<EmptyState size="sm" title={t('No members yet')} />
			) : (
				<AvatarGroup max={5} size="sm">
					{members.map((member) => (
						<ProfilePicture
							key={member}
							profile={{ idTag: member }}
							srcTag={member}
							size="sm"
						/>
					))}
				</AvatarGroup>
			)}
		</Panel>
	)
}

/** A non-member's view: what the room is and how to get in. */
function RoomAbout({ room, joinControl }: { room: PorchEntry; joinControl: React.ReactNode }) {
	const { t } = useTranslation()
	return (
		<Panel title={t('About this room')}>
			<VBox gap={2}>
				{room.memberCount !== undefined && (
					<Text as="p">{t('{{count}} members', { count: room.memberCount })}</Text>
				)}
				{joinControl}
			</VBox>
		</Panel>
	)
}

/** The room page's default tab: previews for members, the About block for everyone else. */
export function RoomOverview({ room, idTag, base, showMembers, joinControl }: RoomOverviewProps) {
	return (
		<VBox gap={3}>
			{room.status === 'in' ? (
				<RoomPreviews room={room} idTag={idTag} base={base} />
			) : (
				<RoomAbout room={room} joinControl={joinControl} />
			)}
			{showMembers && <MembersStrip room={room} idTag={idTag} base={base} />}
		</VBox>
	)
}

// vim: ts=4
