// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { Button, IcCheck, type RelationshipTargetLike, Text, useAuth } from '@cloudillo/react'
import { useAtom } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from 'react-router-dom'

import { useEnterContext } from '../context/hat-entry.js'
import { activeContextAtom, useCtx } from '../context/index.js'
import { IcConnect, IcFollow, IcMessage, IcPending } from '../icons.js'
import { messagesPath } from '../routes.js'
import { describeRelationship } from './relationship.js'
import { useRelationship } from './use-relationship.js'

/** `idTag` is me, or the community I am acting as. Case-insensitive. */
export function isSelfTag(
	idTag: string,
	authTag: string | undefined,
	contextTag: string | undefined
): boolean {
	const tag = idTag.toLowerCase()
	return tag === authTag?.toLowerCase() || tag === contextTag?.toLowerCase()
}

/**
 * The person card's one primary button (or status label) for the shell: the next step in my
 * relationship to `idTag`, picked like `RelationshipControl` picks its controls. `profile`
 * undefined means the card is still loading. Nothing for guests, my own card, or blocked.
 */
export function ProfilePrimaryAction({
	idTag,
	profile,
	onDone
}: {
	idTag: string
	profile: RelationshipTargetLike | undefined
	/** Called before an action that leaves the page (Message, Enter). */
	onDone?: () => void
}) {
	const { t } = useTranslation()
	const [auth] = useAuth()
	const [activeContext] = useAtom(activeContextAtom)
	const navigate = useNavigate()
	const { base } = useCtx()
	const enterContext = useEnterContext()
	const own = isSelfTag(idTag, auth?.idTag, activeContext?.idTag)
	const { localProfile, incomingRequest, pendingInvite, options, cmds } = useRelationship(
		own || !auth ? undefined : idTag,
		profile,
		{ enabled: !!auth && !own && !!profile }
	)

	if (!auth || own) return null
	if (!profile || !localProfile) {
		return (
			<Button size="sm" loading disabled>
				{t('Follow')}
			</Button>
		)
	}

	const rel = describeRelationship(localProfile)
	if (rel.blocked) return null

	const isCommunity = profile.type === 'community'
	const actingAs = activeContext?.type === 'community' ? activeContext.name : undefined
	// Without settings (the full profile failed to load) the allowed relations are unknown
	const settingsKnown = !!profile.settings
	const canRequest = settingsKnown && options.connectAllowed && !incomingRequest && !pendingInvite
	const disabled = !!cmds.busy
	const status = (icon: React.ReactNode, label: string) => (
		<Text className="c-person-card__status">
			{icon}
			{label}
		</Text>
	)
	const connectBtn = (
		<Button
			size="sm"
			color="primary"
			icon={<IcConnect />}
			loading={cmds.busy === 'connect'}
			disabled={disabled}
			onClick={cmds.onConnect}
		>
			{isCommunity ? t('Join') : t('Connect')}
		</Button>
	)

	if (isCommunity && pendingInvite) {
		return (
			<Button
				size="sm"
				color="primary"
				loading={cmds.busy === 'acceptInvite'}
				disabled={disabled}
				onClick={cmds.onAcceptInvite}
			>
				{actingAs
					? t('Accept invitation as {{name}}', { name: actingAs })
					: t('Accept invitation')}
			</Button>
		)
	}
	if (incomingRequest) {
		return (
			<Button
				size="sm"
				color="primary"
				loading={cmds.busy === 'acceptRequest'}
				disabled={disabled}
				onClick={cmds.onAcceptRequest}
			>
				{actingAs ? t('Accept as {{name}}', { name: actingAs }) : t('Accept')}
			</Button>
		)
	}
	if (rel.connected) {
		if (!isCommunity) {
			return (
				<Button
					size="sm"
					color="primary"
					icon={<IcMessage />}
					onClick={() => {
						onDone?.()
						navigate(messagesPath(base, idTag))
					}}
				>
					{t('Message')}
				</Button>
			)
		}
		return (
			<Button
				size="sm"
				color="primary"
				onClick={() => {
					onDone?.()
					void enterContext(idTag, { hat: '', feed: true })
				}}
			>
				{t('Enter')}
			</Button>
		)
	}
	if (rel.pending) return status(<IcPending />, t('Request sent'))
	if (rel.following) return canRequest ? connectBtn : status(<IcCheck />, t('Following'))

	// No relation yet: the default form among the allowed ones, as RelationshipControl's face
	if (!settingsKnown) return null
	const followBtn = options.followAllowed && (
		<Button
			size="sm"
			color="primary"
			icon={<IcFollow />}
			loading={cmds.busy === 'follow'}
			disabled={disabled}
			onClick={cmds.onFollow}
		>
			{rel.followsYou ? t('Follow back') : t('Follow')}
		</Button>
	)
	if (!canRequest) return followBtn || null
	if (followBtn && options.defaultRelation === 'follow') return followBtn
	return connectBtn
}

// vim: ts=4
