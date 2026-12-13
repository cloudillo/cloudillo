// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { PorchEntry } from '@cloudillo/core'
import {
	Button,
	EmptyState,
	Fcd,
	HBox,
	IcAdd,
	List,
	ListItem,
	LoadingSpinner,
	Panel,
	roomTitleHint,
	Text,
	VBox
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'

import {
	CommunityGroupsBrowser,
	useIsCommunityMember
} from '../apps/messages/details/CommunityGroupsBrowser.js'
import { IcMute, IcRoom, IcUnmute } from '../icons.js'
import { messagesPath, roomsPath } from '../routes.js'
import { useRoomsOutlet } from './layout.js'
import { useRoomActions } from './room-home.js'

/** `/<ctx>/rooms`: the context's porch; each row links to the room page. */
export function RoomsDirectory() {
	const { t } = useTranslation()
	const navigate = useNavigate()
	const { idTag, base, rooms, error, reload, create } = useRoomsOutlet()
	const actions = useRoomActions(idTag, rooms, reload)
	// Community members (above follower) also see the community's listed group chats.
	const showGroups = useIsCommunityMember(idTag)

	// Status and mute, or join; the row itself links to the room page
	function rowActions(room: PorchEntry) {
		if (room.status !== 'in') return actions.joinControl(room)
		const status = (
			<Text size="sm" emphasis="muted">
				{room.memberCount !== undefined
					? t('Joined · {{count}} members', { count: room.memberCount })
					: t('Joined')}
			</Text>
		)
		if (!actions.canMute(room)) return status
		const muted = actions.isMuted(room)
		return (
			<HBox gap={1}>
				{status}
				<Button
					variant="ghost"
					pressed={muted}
					icon={muted ? <IcMute /> : <IcUnmute />}
					aria-label={muted ? t('Unmute') : t('Mute')}
					onClick={() => actions.toggleMute(room)}
				/>
			</HBox>
		)
	}

	let body: React.ReactNode
	if (!rooms && error) {
		body = (
			<EmptyState
				icon={<IcRoom />}
				title={t('Could not load rooms')}
				actions={<Button onClick={reload}>{t('Retry')}</Button>}
			/>
		)
	} else if (!rooms) {
		body = <LoadingSpinner />
	} else if (rooms.length === 0) {
		body = (
			<EmptyState
				icon={<IcRoom />}
				title={t('No rooms yet')}
				description={t('Rooms group posts and files for a subset of people.')}
				actions={
					create && (
						<Button color="primary" icon={<IcAdd />} onClick={create}>
							{t('Create a room')}
						</Button>
					)
				}
			/>
		)
	} else {
		body = (
			<List>
				{rooms.map((room) => {
					const hint = roomTitleHint(room)
					return (
						<ListItem
							key={room.name}
							href={roomsPath(base, room.name)}
							leading={<IcRoom />}
							title={hint ?? `~${room.name}`}
							subtitle={
								[hint && `~${room.name}`, room.descr].filter(Boolean).join(' · ') ||
								undefined
							}
							trailing={rowActions(room)}
						/>
					)
				})}
			</List>
		)
	}

	return (
		<Fcd.Content width="wide" surface="raised">
			<VBox className="p-3">
				{body}
				{showGroups && idTag && (
					<Panel
						variant="plain"
						className="mt-3"
						title={t('Group chats')}
						headingLevel={3}
					>
						<CommunityGroupsBrowser
							communityTag={idTag}
							onJoined={(convId) => navigate(messagesPath(base, convId))}
						/>
					</Panel>
				)}
			</VBox>
		</Fcd.Content>
	)
}

// vim: ts=4
