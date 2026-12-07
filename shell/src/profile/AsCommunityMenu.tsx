// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * "As community ▾" on a profile header: what I can do here wearing a community I run.
 * Community target → partnership rows for each community I lead; person target → invite rows
 * for each community I moderate that the person has not joined. Every row acts through that
 * community's own client, never the home one. Renders nothing without rows.
 */

import type { ApiClient } from '@cloudillo/core'
import { Button, Dialog, IcCheck, Menu, MenuItem, useAuth, useToast } from '@cloudillo/react'
import type { ActionView } from '@cloudillo/types'
import { useSetAtom } from 'jotai'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import {
	AcceptBody,
	incomingPartnershipRequest,
	ProposePartnershipDialog,
	usePartnershipStates
} from '../communities/partners.js'
import {
	type CommunityRef,
	partnerRequestsVersionAtom,
	useApiContext,
	useLedCommunities,
	useModeratedCommunities
} from '../context/index.js'
import { IcPartner } from '../icons.js'
import { contextPath, ctxBase } from '../routes.js'
import { inviteToCommunity, listCommunityInvites } from './community-invitations.js'

interface Target {
	idTag: string
	name?: string
}

export function AsCommunityMenu({ target, isCommunity }: { target: Target; isCommunity: boolean }) {
	return isCommunity ? (
		<PartnershipMenu target={target} />
	) : (
		<InviteMenu key={target.idTag} target={target} />
	)
}

function AsCommunityTrigger({ children }: { children: React.ReactNode }) {
	const { t } = useTranslation()
	return (
		<Menu
			trigger={
				<Button variant="ghost" caret>
					{t('As community')}
				</Button>
			}
		>
			{children}
		</Menu>
	)
}

function PartnershipMenu({ target }: { target: Target }) {
	const { t } = useTranslation()
	const [auth] = useAuth()
	const toast = useToast()
	const { getClientFor } = useApiContext()
	const bumpRequests = useSetAtom(partnerRequestsVersionAtom)
	const led = useLedCommunities()
	const options = React.useMemo(
		() => led.filter((c) => c.idTag !== target.idTag),
		[led, target.idTag]
	)
	const states = usePartnershipStates(options, target.idTag)
	const [proposeFrom, setProposeFrom] = React.useState<string>()
	const [answering, setAnswering] = React.useState<{ client: ApiClient; action: ActionView }>()

	// The state only says "incoming"; the accept needs the request itself, on the leading
	// community's explicit client as `PartnersManager` does
	async function openAccept(from: string) {
		const client = getClientFor(from, { explicit: true })
		if (!client) return
		try {
			const action = await incomingPartnershipRequest(client, from, target.idTag)
			if (action) setAnswering({ client, action })
			else bumpRequests((n) => n + 1) // withdrawn meanwhile: refresh the rows
		} catch (err) {
			console.error('Failed to load partnership request', err)
			toast.error(t('Failed to load request'))
		}
	}

	// A row appears once its lookup settles; a failed lookup gets none
	const rows = options.filter((o) => o.idTag in states && states[o.idTag] !== 'unknown')

	return (
		<>
			{rows.length > 0 && (
				<AsCommunityTrigger>
					{rows.map((c) => {
						const name = c.name || c.idTag
						switch (states[c.idTag]) {
							case 'partner':
								return (
									<MenuItem
										key={c.idTag}
										label={name}
										description={t('Partner')}
										trailing={<IcCheck />}
										href={contextPath(
											ctxBase(c.idTag, auth?.idTag),
											'communities'
										)}
									/>
								)
							case 'sent':
								return (
									<MenuItem
										key={c.idTag}
										label={name}
										description={t('Request sent')}
										disabled
									/>
								)
							case 'incoming':
								return (
									<MenuItem
										key={c.idTag}
										icon={<IcPartner />}
										label={name}
										description={t('Accept partnership')}
										onClick={() => openAccept(c.idTag)}
									/>
								)
							default:
								return (
									<MenuItem
										key={c.idTag}
										icon={<IcPartner />}
										label={name}
										description={t('Propose partnership')}
										onClick={() => setProposeFrom(c.idTag)}
									/>
								)
						}
					})}
				</AsCommunityTrigger>
			)}
			<ProposePartnershipDialog
				open={!!proposeFrom}
				onClose={() => setProposeFrom(undefined)}
				target={target}
				from={proposeFrom}
				fromOptions={options}
			/>
			<Dialog
				open={!!answering}
				onClose={() => setAnswering(undefined)}
				size="md"
				title={answering && (answering.action.issuer.name || answering.action.issuer.idTag)}
			>
				{answering && (
					<AcceptBody
						client={answering.client}
						action={answering.action}
						onDone={() => {
							setAnswering(undefined)
							bumpRequests((n) => n + 1)
						}}
					/>
				)}
			</Dialog>
		</>
	)
}

export type InviteState = 'member' | 'invited' | null

// 2 requests per moderated community on every person-profile view; a backend batch query if
// moderators of many communities make this noticeable
export async function inviteState(
	client: ApiClient,
	community: string,
	target: string
): Promise<InviteState> {
	const [members, invites] = await Promise.all([
		client.profiles.list({ idTag: target, connection: 'connected' }),
		listCommunityInvites(client, community, target)
	])
	if (members?.some((m) => m.idTag === target)) return 'member'
	return invites.some((a) => a.audience?.idTag === target && !a.subType) ? 'invited' : null
}

function InviteMenu({ target }: { target: Target }) {
	const { t } = useTranslation()
	const toast = useToast()
	const { getClientFor, getTokenFor } = useApiContext()
	const moderated = useModeratedCommunities()
	// Keyed on target.idTag by the caller, so a new target starts empty
	const [states, setStates] = React.useState<Record<string, InviteState>>({})

	React.useEffect(
		function loadInviteStates() {
			let cancelled = false
			const put = (idTag: string, s: InviteState) =>
				setStates((prev) => ({ ...prev, [idTag]: s }))
			for (const c of moderated) {
				// Passive read: through the trust gate, like `usePartnershipStates`
				;(async () => {
					const client = (await getTokenFor(c.idTag)) && getClientFor(c.idTag)
					if (!client) return
					const s = await inviteState(client, c.idTag, target.idTag)
					if (!cancelled) put(c.idTag, s)
				})().catch((err) => {
					console.warn('Failed to read invitation state', err)
					// Fall back to "Invite to …": the server rejects a bad invite
					if (!cancelled) put(c.idTag, null)
				})
			}
			return () => {
				cancelled = true
			}
		},
		[moderated, target.idTag, getClientFor, getTokenFor]
	)

	async function invite(c: CommunityRef) {
		const client = getClientFor(c.idTag, { explicit: true })
		if (!client) return
		try {
			await inviteToCommunity(client, target.idTag, c.idTag, c.name)
			setStates((prev) => ({ ...prev, [c.idTag]: 'invited' }))
			toast.success(t('Invitation sent'))
		} catch (err) {
			console.error('Failed to send invitation', err)
			toast.error(t('Failed to send invitation'))
		}
	}

	// Members and unsettled lookups get no row
	const rows = moderated.filter((c) => states[c.idTag] === null || states[c.idTag] === 'invited')
	if (!rows.length) return null

	return (
		<AsCommunityTrigger>
			{rows.map((c) => {
				const name = c.name || c.idTag
				// "Invited" can't tell a member who left from one still invited: offer a resend
				return (
					<MenuItem
						key={c.idTag}
						label={
							states[c.idTag] === 'invited'
								? t('Invite again to {{community}}', { community: name })
								: t('Invite to {{community}}', { community: name })
						}
						onClick={() => invite(c)}
					/>
				)
			})}
		</AsCommunityTrigger>
	)
}
