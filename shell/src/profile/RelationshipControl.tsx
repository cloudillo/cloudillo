// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { Button, IcCancel, IcCheck, Menu, MenuItem, SplitButton } from '@cloudillo/react'
import { useAtom } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { activeContextAtom, useCtx } from '../context/index.js'
import { IcConnect, IcFollow, IcMessage } from '../icons.js'
import { messagesPath } from '../routes.js'
import { describeRelationship, type LocalProfile, type RelationOptions } from './relationship.js'

export type ProfileCmd =
	| 'follow'
	| 'unfollow'
	| 'connect'
	| 'disconnect'
	| 'block'
	| 'unblock'
	| 'mute'
	| 'unmute'
	| 'acceptRequest'
	| 'declineRequest'
	| 'acceptInvite'
	| 'declineInvite'

export interface ProfileConnectionCmds {
	onFollow: () => void
	onUnfollow: () => void
	onConnect: () => void
	onDisconnect: () => void
	onBlock: () => void
	onUnblock: () => void
	onMute: () => void
	onUnmute: () => void
	/** Accept / decline the incoming CONN request from the viewed person (`incomingRequest`). */
	onAcceptRequest: () => void
	onDeclineRequest: () => void
	/** Accept / decline my pending invitation to the viewed community (`pendingInvite`). */
	onAcceptInvite: () => void
	onDeclineInvite: () => void
	/** The relationship command in flight, if any; its button shows busy, the rest disable. */
	busy?: ProfileCmd
}

export interface RelationshipControlProps {
	idTag: string
	profileType: 'person' | 'community'
	localProfile?: LocalProfile
	options: RelationOptions
	incomingRequest?: { actionId: string }
	pendingInvite?: { actionId: string }
	cmds: ProfileConnectionCmds
}

const RELATION_CMDS: ReadonlySet<ProfileCmd | undefined> = new Set([
	'follow',
	'unfollow',
	'connect',
	'disconnect'
])

/**
 * The header's person-actor controls: the filled next-step button (Message / Accept ▾ /
 * Accept invitation ▾) followed by the relationship control — a split button while no
 * relation exists, a state button with independent Following / Connected items once one does.
 * Render only for a logged-in viewer on someone else's profile; renders nothing when blocked.
 */
export function RelationshipControl({
	idTag,
	profileType,
	localProfile,
	options,
	incomingRequest,
	pendingInvite,
	cmds
}: RelationshipControlProps) {
	const { t } = useTranslation()
	const ctx = useCtx()
	const [activeContext] = useAtom(activeContextAtom)
	if (!localProfile) return null
	// Answering in a community context answers for the community: say so on the button
	const actingAs = activeContext?.type === 'community' ? activeContext.name : undefined

	const rel = describeRelationship(localProfile)
	if (rel.blocked) return null

	const isCommunity = profileType === 'community'
	const { pending } = rel
	const disabled = !!cmds.busy
	const connectLabel = isCommunity ? t('Join') : t('Connect')
	// An incoming request / invitation is answered with the next-step button, not a second request.
	const canRequest = options.connectAllowed && !incomingRequest && !pendingInvite

	// --- Next-step button ---
	const accept = (
		label: string,
		busy: ProfileCmd,
		onAccept: () => void,
		onDecline: () => void
	) => (
		<SplitButton
			color="primary"
			label={label}
			loading={cmds.busy === busy}
			disabled={disabled}
			onClick={onAccept}
			menuLabel={t('More options')}
		>
			<MenuItem icon={<IcCancel />} label={t('Decline')} onClick={onDecline} />
		</SplitButton>
	)
	const nextStep =
		isCommunity && pendingInvite ? (
			accept(
				actingAs
					? t('Accept invitation as {{name}}', { name: actingAs })
					: t('Accept invitation'),
				'acceptInvite',
				cmds.onAcceptInvite,
				cmds.onDeclineInvite
			)
		) : incomingRequest ? (
			accept(
				actingAs ? t('Accept as {{name}}', { name: actingAs }) : t('Accept'),
				'acceptRequest',
				cmds.onAcceptRequest,
				cmds.onDeclineRequest
			)
		) : !isCommunity && rel.connected ? (
			<Button color="primary" href={messagesPath(ctx.base, idTag)} icon={<IcMessage />}>
				{t('Message')}
			</Button>
		) : null

	// --- Relationship control ---
	let control: React.ReactNode = null
	if (!rel.following && !rel.connected && !pending) {
		// No relation yet: split button, face = the default form, ▾ = the other allowed form.
		const follow = {
			label: rel.followsYou ? t('Follow back') : t('Follow'),
			icon: <IcFollow />,
			busy: 'follow' as const,
			onClick: cmds.onFollow
		}
		const connect = {
			label: connectLabel,
			icon: <IcConnect />,
			busy: 'connect' as const,
			onClick: cmds.onConnect
		}
		const forms = [...(canRequest ? [connect] : []), ...(options.followAllowed ? [follow] : [])]
		if (forms.length === 2 && options.defaultRelation === 'follow') forms.reverse()
		const [face, other] = forms
		if (face) {
			const faceProps = {
				icon: face.icon,
				loading: cmds.busy === face.busy,
				disabled,
				onClick: face.onClick
			}
			control = other ? (
				<SplitButton {...faceProps} label={face.label} menuLabel={t('More options')}>
					<MenuItem icon={other.icon} label={other.label} onClick={other.onClick} />
				</SplitButton>
			) : (
				<Button {...faceProps}>{face.label}</Button>
			)
		}
	} else {
		// Some relation exists: one state button carrying both axes, independent items.
		const connectedLabel = isCommunity ? t('Member') : t('Connected')
		const parts = [
			pending ? t('Request sent') : rel.connected ? connectedLabel : undefined,
			rel.following ? t('Following') : undefined
		].filter(Boolean)
		control = (
			<Menu
				trigger={
					<Button
						icon={rel.connected || rel.following ? <IcCheck /> : undefined}
						loading={RELATION_CMDS.has(cmds.busy)}
						disabled={disabled}
						caret
					>
						{parts.join(' · ')}
					</Button>
				}
			>
				{(options.followAllowed || rel.following) && (
					<MenuItem
						checked={rel.following}
						label={t('Following')}
						onClick={rel.following ? cmds.onUnfollow : cmds.onFollow}
					/>
				)}
				{pending ? (
					<MenuItem
						icon={<IcCancel />}
						label={t('Cancel request')}
						onClick={cmds.onDisconnect}
					/>
				) : rel.connected ? (
					<MenuItem checked label={connectedLabel} onClick={cmds.onDisconnect} />
				) : (
					canRequest && (
						<MenuItem
							checked={false}
							label={isCommunity ? t('Join') : t('Request connection')}
							onClick={cmds.onConnect}
						/>
					)
				)}
			</Menu>
		)
	}

	return (
		<>
			{nextStep}
			{control}
		</>
	)
}

// vim: ts=4
