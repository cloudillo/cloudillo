// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient, PorchEntry } from '@cloudillo/core'
import {
	Button,
	EmptyState,
	Fcd,
	IcDelete,
	IcLink,
	IcMore,
	LoadingSpinner,
	Menu,
	MenuDivider,
	MenuItem,
	makeChannel,
	PageHeader,
	roomTitleHint,
	Tab,
	Tabs,
	Text,
	useApi,
	useAuth,
	useDialog,
	useToast,
	VBox
} from '@cloudillo/react'
import type { NewAction } from '@cloudillo/types'
import { useAtom } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useParams } from 'react-router-dom'

import { activeContextAtom } from '../context/index.js'
import { IcLeave, IcMute, IcRoom, IcUnmute } from '../icons.js'
import { useMutedRooms } from '../lib/room-mute.js'
import { floorText } from '../profile/role-labels.js'
import { type CtxBase, ctxBase, type RoomTab, roomsPath } from '../routes.js'
import { describeRoom } from '../settings/room-form.js'
import { useRoomsClient, useRoomsOutlet, useRoomsTenant } from './layout.js'
import { RoomMembers } from './room-members.js'
import { RoomOverview } from './room-overview.js'
import { RoomSettingsTab, useDeleteRoom } from './room-settings.js'

export interface RoomActions {
	/** Join controls for a non-member: Sign in, the partner-hat note, Requested / Ask to join, or the floor */
	joinControl: (room: PorchEntry) => React.ReactNode
	isMuted: (room: PorchEntry) => boolean
	toggleMute: (room: PorchEntry) => void
	/** Signed in and in the room */
	canMute: (room: PorchEntry) => boolean
	canLeave: (room: PorchEntry) => boolean
	/** Confirm, then SUBS DEL */
	leave: (room: PorchEntry) => Promise<void>
}

/**
 * Join / leave / mute for the rooms of `idTag`, shared by `RoomsDirectory`'s rows and the room
 * home, which each place the pieces themselves.
 */
export function useRoomActions(
	idTag: string | undefined,
	rooms: PorchEntry[] | undefined,
	reload: () => void
): RoomActions {
	const { t } = useTranslation()
	const { api } = useApi()
	const [auth] = useAuth()
	const dialog = useDialog()
	const toast = useToast()
	const me = auth?.idTag
	const { muted, mute, unmute } = useMutedRooms()
	// Subjects of my live outgoing SUBS: "Requested" on a closed door
	const [knocked, setKnocked] = React.useState<Set<string>>(new Set())
	const [knockedOf, setKnockedOf] = React.useState(idTag)
	if (knockedOf !== idTag) {
		setKnockedOf(idTag)
		setKnocked(new Set())
	}
	const [activeContext] = useAtom(activeContextAtom)
	// Wearing a partner hat here: closed rooms admit members only, so no knocking
	const hatted = activeContext?.idTag === idTag && !!activeContext?.hat
	const channelOf = (name: string) => makeChannel(idTag ?? '', name)
	const subjectsKey = rooms?.map((r) => r.name).join(',')

	React.useEffect(
		function loadMyKnocks() {
			if (!api || !me || !idTag || !subjectsKey) return
			let cancelled = false
			api.actions
				.list({
					type: 'SUBS',
					issuerIdTag: me,
					subject: subjectsKey.split(',').map((name) => makeChannel(idTag, name))
				})
				.then((list) => {
					if (cancelled) return
					setKnocked(
						new Set(
							list
								.filter((a) => !a.subType && a.status !== 'deleted' && a.subject)
								.map((a) => a.subject as string)
						)
					)
				})
				.catch((err) => console.error('Failed to load room requests:', err))
			return () => {
				cancelled = true
			}
		},
		[api, me, idTag, subjectsKey]
	)

	async function onKnock(room: PorchEntry) {
		if (!api || !idTag) return
		const channel = channelOf(room.name)
		try {
			const action: NewAction = { type: 'SUBS', audienceTag: idTag, subject: channel }
			await api.actions.create(action)
			setKnocked((prev) => new Set(prev).add(channel))
		} catch (err) {
			console.error('Failed to send room request:', err)
			toast.error(t('Failed to send request'))
		}
	}

	async function leave(room: PorchEntry) {
		if (!api || !idTag) return
		const title = room.title || `~${room.name}`
		if (
			!(await dialog.confirm(
				t('Leave room'),
				t('Leave {{room}}? You will need an invitation or approval to come back.', {
					room: title
				})
			))
		)
			return
		const channel = channelOf(room.name)
		try {
			const action: NewAction = {
				type: 'SUBS',
				subType: 'DEL',
				audienceTag: idTag,
				subject: channel
			}
			await api.actions.create(action)
			setKnocked((prev) => {
				const next = new Set(prev)
				next.delete(channel)
				return next
			})
			reload()
		} catch (err) {
			console.error('Failed to leave room:', err)
			toast.error(t('Failed to leave room'))
		}
	}

	async function toggleMute(room: PorchEntry) {
		const channel = channelOf(room.name)
		try {
			await (muted.has(channel) ? unmute(channel) : mute(channel))
		} catch (err) {
			console.error('Failed to change room mute:', err)
			toast.error(t('Failed to update setting'))
		}
	}

	function isMuted(room: PorchEntry) {
		return muted.has(channelOf(room.name))
	}

	function canLeave(room: PorchEntry) {
		return canLeaveRoom(room, me, idTag)
	}

	function canMute(room: PorchEntry) {
		return !!me && room.status === 'in'
	}

	function joinControl(room: PorchEntry) {
		if (room.status === 'in') return null
		if (room.status === 'invitation-only') {
			// plain /login like RequireAuth; no return URL until login supports one
			if (!me) {
				return (
					<Button size="sm" href="/login">
						{t('Sign in to join')}
					</Button>
				)
			}
			if (hatted) {
				return (
					<Text size="sm" emphasis="muted">
						{t('Members only — not open to partner communities')}
					</Text>
				)
			}
			return knocked.has(channelOf(room.name)) ? (
				<Button size="sm" disabled>
					{t('Requested')}
				</Button>
			) : (
				<Button size="sm" color="primary" onClick={() => onKnock(room)}>
					{t('Ask to join')}
				</Button>
			)
		}
		return (
			<Text size="sm" emphasis="muted">
				{floorText(t, room.status.slice('needs:'.length))}
			</Text>
		)
	}

	return { joinControl, isMuted, toggleMute, canMute, canLeave, leave }
}

interface RoomHeaderProps {
	room: PorchEntry
	idTag: string
	base: CtxBase
	adminClient: ApiClient | null
	actions: RoomActions
	/** Reload the porch, so a deleted room leaves the rail at once */
	reload: () => void
}

/** The room page header: title and subline; mute bell and the "⋯" menu on the right. */
function RoomHeader({ room, idTag, base, adminClient, actions, reload }: RoomHeaderProps) {
	const { t } = useTranslation()
	const toast = useToast()
	const deleteRoom = useDeleteRoom(adminClient, idTag, room, base, reload)
	const muted = actions.isMuted(room)
	const subline = [
		roomTitleHint(room) && `~${room.name}`,
		// `visibility` reaches admins only; without it describeRoom would guess
		room.visibility !== undefined && describeRoom(room, t)
	]
		.filter(Boolean)
		.join(' · ')

	async function copyLink() {
		// Always the explicit `@idTag` form: a `/~` link would open the recipient's own home
		const url = new URL(roomsPath(ctxBase(idTag, undefined), room.name), location.origin)
		try {
			await navigator.clipboard.writeText(url.href)
			toast.success(t('Link copied to clipboard'))
		} catch (err) {
			console.error('Failed to copy link:', err)
			toast.error(t('Failed to copy link'))
		}
	}

	return (
		<PageHeader
			title={roomTitleHint(room) ?? `~${room.name}`}
			subtitle={subline || undefined}
			actions={
				<>
					{actions.canMute(room) && (
						<Button
							variant="ghost"
							pressed={muted}
							icon={muted ? <IcMute /> : <IcUnmute />}
							aria-label={muted ? t('Unmute') : t('Mute')}
							onClick={() => actions.toggleMute(room)}
						/>
					)}
					<Menu
						trigger={
							<Button
								variant="ghost"
								icon={<IcMore />}
								aria-label={t('Room actions')}
							/>
						}
					>
						<MenuItem icon={<IcLink />} label={t('Copy link')} onClick={copyLink} />
						{actions.canLeave(room) && (
							<MenuItem
								icon={<IcLeave />}
								label={t('Leave room')}
								onClick={() => actions.leave(room)}
							/>
						)}
						{adminClient && <MenuDivider />}
						{adminClient && (
							<MenuItem
								icon={<IcDelete />}
								label={t('Delete room…')}
								color="error"
								onClick={deleteRoom}
							/>
						)}
					</Menu>
				</>
			}
		/>
	)
}

/** The room page's tabs for this viewer: members when there is a roster to show, settings for admins. */
export function roomTabs(showMembers: boolean, admin: boolean): RoomTab[] {
	const tabs: RoomTab[] = ['overview']
	if (showMembers) tabs.push('members')
	if (admin) tabs.push('settings')
	return tabs
}

/** Unknown tabs, and tabs this viewer doesn't get, land on the default, the overview. */
export function pickRoomTab(tabs: RoomTab[], tab: string | undefined): RoomTab {
	return tabs.find((id) => id === tab) ?? 'overview'
}

/** Whether `me` may leave `room` of tenant `idTag`: a member of a closed room, other than the tenant itself. */
export function canLeaveRoom(
	room: PorchEntry,
	me: string | undefined,
	idTag: string | undefined
): boolean {
	return room.status === 'in' && !!me && me !== idTag && !!room.closed
}

/** `/<ctx>/rooms/:name/:tab?`: one room's header, then its Overview, Members and Settings tabs. */
export function RoomHome() {
	const { t } = useTranslation()
	const { name = '', tab } = useParams()
	const { idTag, base, rooms, error, reload } = useRoomsOutlet()
	const actions = useRoomActions(idTag, rooms, reload)
	const client = useRoomsClient()
	const tenant = useRoomsTenant()
	// `useRoomsClient` follows the active context; it administers this page only for that tenant
	const adminClient = idTag && tenant === idTag ? client : null

	if (!rooms && error) {
		return (
			<Fcd.Content width="wide" surface="raised">
				<EmptyState
					icon={<IcRoom />}
					title={t('Could not load rooms')}
					actions={<Button onClick={reload}>{t('Retry')}</Button>}
				/>
			</Fcd.Content>
		)
	}
	if (!rooms) {
		return (
			<Fcd.Content width="wide" surface="raised">
				<LoadingSpinner />
			</Fcd.Content>
		)
	}
	const room = rooms.find((r) => r.name === name)
	if (!idTag || !room) {
		return (
			<Fcd.Content width="wide" surface="raised">
				<EmptyState
					icon={<IcRoom />}
					title={t('Room not found')}
					actions={<Button href={roomsPath(base)}>{t('All rooms')}</Button>}
				/>
			</Fcd.Content>
		)
	}

	const member = room.status === 'in'
	const showMembers = !!room.closed && (member || !!adminClient)
	const tabs = roomTabs(showMembers, !!adminClient)
	const current = pickRoomTab(tabs, tab)
	const tabLabels: Record<RoomTab, string> = {
		overview: t('Overview'),
		members:
			room.memberCount !== undefined
				? t('Members · {{count}}', { count: room.memberCount })
				: t('Members'),
		settings: t('Settings')
	}

	return (
		<Fcd.Content
			width="wide"
			surface="raised"
			header={
				<RoomHeader
					room={room}
					idTag={idTag}
					base={base}
					adminClient={adminClient}
					actions={actions}
					reload={reload}
				/>
			}
		>
			<VBox className="p-3">
				{room.descr && (
					<Text as="p" className="mb-3">
						{room.descr}
					</Text>
				)}
				{tabs.length > 1 && (
					<Tabs className="mb-3">
						{tabs.map((id) => (
							<Tab
								key={id}
								href={roomsPath(base, room.name, id)}
								active={id === current}
							>
								{tabLabels[id]}
							</Tab>
						))}
					</Tabs>
				)}
				{current === 'settings' && adminClient ? (
					<RoomSettingsTab
						client={adminClient}
						room={room}
						base={base}
						onChanged={reload}
					/>
				) : current === 'members' ? (
					<RoomMembers
						room={room}
						client={adminClient}
						tenant={idTag}
						channel={makeChannel(idTag, room.name)}
					/>
				) : (
					<RoomOverview
						room={room}
						idTag={idTag}
						base={base}
						showMembers={showMembers}
						joinControl={actions.joinControl(room)}
					/>
				)}
			</VBox>
		</Fcd.Content>
	)
}

// vim: ts=4
