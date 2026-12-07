// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ApiClient } from '@cloudillo/core'
import {
	Badge,
	Button,
	EmptyState,
	List,
	ListItem,
	ProfilePicture,
	TimeFormat,
	useDialog,
	useToast
} from '@cloudillo/react'
import type { ActionView } from '@cloudillo/types'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

/**
 * Open INVTs a community has issued, optionally to one invitee. The community-home INVT copy
 * rests at 'A' and never changes on acceptance (INVT has requires_acceptance:false), so status
 * is not a usable "accepted" signal: acceptance shows as the invitee becoming a connected member.
 * The status filter excludes revoked/declined ('D'/'R') rows server-side.
 */
export async function listCommunityInvites(
	client: ApiClient,
	community: string,
	audienceIdTag?: string
): Promise<ActionView[]> {
	return (await client.actions.list({
		type: 'INVT',
		subject: '@' + community,
		...(audienceIdTag ? { audienceIdTag } : {}),
		status: ['confirmation', 'pending', 'active']
	})) as ActionView[]
}

/** Member invitation into `community` for `audienceTag`. */
export function inviteToCommunity(
	client: ApiClient,
	audienceTag: string,
	community: string,
	groupName?: string,
	message?: string
) {
	return client.actions.create({
		type: 'INVT',
		audienceTag,
		subject: '@' + community,
		content: {
			role: 'member',
			groupName: groupName || community,
			...(message ? { message } : {})
		}
	})
}

interface InvitationsListProps {
	communityIdTag: string
	getClientFor: (
		idTag: string,
		opts?: { auth?: 'required' | 'preferred' | 'none'; explicit?: boolean }
	) => ApiClient | null
	/** Id tags of invitees who have already accepted (connected members). */
	connectedMemberTags: Set<string>
	onChange: () => void
}

export function InvitationsList({
	communityIdTag,
	getClientFor,
	connectedMemberTags,
	onChange
}: InvitationsListProps) {
	const { t } = useTranslation()
	const dialog = useDialog()
	const toast = useToast()
	const [invitations, setInvitations] = React.useState<ActionView[] | undefined>(undefined)
	const [busyId, setBusyId] = React.useState<string | undefined>()

	const reload = React.useCallback(async () => {
		// Explicit: leader-only management data, unreadable anonymously.
		const client = getClientFor(communityIdTag, { explicit: true })
		if (!client) {
			setInvitations([])
			return
		}
		try {
			// Status says nothing about acceptance: drop invitees who are already members
			const rs = await listCommunityInvites(client, communityIdTag)
			const pending = rs.filter(
				(a) => !(a.audience?.idTag && connectedMemberTags.has(a.audience.idTag))
			)
			setInvitations(pending)
		} catch (err) {
			console.error('Failed to load invitations', err)
			toast.error(t('Failed to load invitations'))
			setInvitations([])
		}
	}, [communityIdTag, getClientFor, connectedMemberTags, toast, t])

	React.useEffect(() => {
		reload()
	}, [reload])

	async function handleRevoke(action: ActionView) {
		const confirmed = await dialog.confirm(
			t('Revoke invitation'),
			t('Are you sure you want to revoke this invitation?'),
			{ color: 'error', confirmLabel: t('Revoke') }
		)
		if (!confirmed) return
		const client = getClientFor(communityIdTag, { explicit: true })
		if (!client) return
		setBusyId(action.id)
		try {
			await client.actions.delete(action.id)
			toast.success(t('Invitation revoked'))
			setInvitations((prev) => prev?.filter((r) => r.id !== action.id))
			onChange()
		} catch (err) {
			console.error('Failed to revoke invitation', err)
			toast.error(t('Failed to revoke invitation'))
		} finally {
			setBusyId(undefined)
		}
	}

	if (invitations === undefined) return null
	if (invitations.length === 0) {
		return <EmptyState className="auto-bg" size="sm" title={t('No invitations sent')} />
	}

	return (
		<List variant="divided" aria-label={t('Invitations')}>
			{invitations.map((action) => {
				const busy = busyId === action.id
				const invitee = action.audience
				return (
					<ListItem
						key={action.id}
						leading={invitee && <ProfilePicture profile={invitee} />}
						title={invitee ? invitee.name || invitee.idTag : t('(unknown)')}
						subtitle={
							action.issuer &&
							t('invited by {{name}}', {
								name: action.issuer.name || action.issuer.idTag
							})
						}
						meta={<TimeFormat time={action.createdAt} />}
						trailing={
							<>
								<Badge variant="soft">{t('Pending')}</Badge>
								<Button
									variant="ghost"
									color="error"
									disabled={busy}
									onClick={() => handleRevoke(action)}
								>
									{t('Revoke')}
								</Button>
							</>
						}
					/>
				)
			})}
		</List>
	)
}

// vim: ts=4
