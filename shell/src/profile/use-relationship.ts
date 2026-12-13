// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	Button,
	friendlyError,
	type RelationshipTargetLike,
	useApi,
	useAuth,
	useDialog,
	useToast
} from '@cloudillo/react'
import { type ActionView, type NewAction, ROLE_LEVELS, roleLevel } from '@cloudillo/types'
import { useAtom } from 'jotai'
import React from 'react'
import { useTranslation } from 'react-i18next'

import {
	activeContextAtom,
	useApiContext,
	useCommunitiesList,
	useProfileTrust
} from '../context/index.js'
import { useWsBus } from '../ws-bus.js'
import type { ProfileCmd, ProfileConnectionCmds } from './RelationshipControl.js'
import { type LocalProfile, type RelationOptions, relationOptions } from './relationship.js'

/** The profile fields the relationship commands read. */
export type RelationshipTarget = RelationshipTargetLike

/**
 * My relationship to `idTag`: the local profile row, incoming request / pending invite, and the
 * commands that change it (with their dialogs, toasts and the Undo-unfollow toast).
 */
export function useRelationship(
	idTag: string | undefined,
	profile: RelationshipTarget | undefined,
	opts?: {
		enabled?: boolean
		reloadKey?: number
		own?: boolean
		onMembershipChanged?: () => void
	}
): {
	localProfile: LocalProfile | undefined
	setLocalProfile: React.Dispatch<React.SetStateAction<LocalProfile | undefined>>
	incomingRequest?: { actionId: string }
	pendingInvite?: { actionId: string }
	options: RelationOptions
	cmds: ProfileConnectionCmds
} {
	const { t } = useTranslation()
	const [auth] = useAuth()
	const [activeContext] = useAtom(activeContextAtom)
	const { api } = useApi()
	const { getTokenFor } = useApiContext()
	const { rememberStoredTrust } = useProfileTrust()
	const dialog = useDialog()
	const toast = useToast()
	const enabled = opts?.enabled ?? true
	const reloadKey = opts?.reloadKey
	const own = opts?.own ?? idTag == auth?.idTag

	const [localProfile, setLocalProfile] = React.useState<LocalProfile>()
	// The relationship command in flight (guards re-entry, drives button/menu busy state)
	const [busy, setBusy] = React.useState<ProfileCmd>()
	// Incoming CONN request from the viewed person / my pending INVT to the viewed community
	const [incomingRequest, setIncomingRequest] = React.useState<{ actionId: string }>()
	const [pendingInvite, setPendingInvite] = React.useState<{ actionId: string }>()
	// The routed idTag, for the Undo toast whose closure outlives this render
	const idTagRef = React.useRef(idTag)
	idTagRef.current = idTag
	// The open Undo-unfollow toast: it holds this profile's `api`, so it goes with them
	const undoToastRef = React.useRef<string | undefined>(undefined)
	const { dismiss: dismissToast } = toast
	React.useEffect(
		function dismissUndoToast() {
			return () => {
				if (undoToastRef.current) dismissToast(undoToastRef.current)
				undoToastRef.current = undefined
			}
		},
		[idTag, api, dismissToast]
	)

	// Another profile: nothing of the previous one's relationship carries over
	React.useEffect(
		function resetOnIdTag() {
			setLocalProfile(undefined)
			setIncomingRequest(undefined)
			setPendingInvite(undefined)
		},
		[idTag]
	)

	React.useEffect(
		function loadLocalProfile() {
			if (!idTag || !api || !enabled) return
			if (!auth) {
				setLocalProfile({})
				return
			}
			let cancelled = false
			api.profiles
				.get(idTag)
				.then((p) => {
					if (cancelled) return
					setLocalProfile(p ?? {})
					// Populate the stored-trust cache from the local profile row so
					// the fetch gate can answer "always / never / ask" synchronously.
					if (!own) rememberStoredTrust(idTag, p?.trust ?? null)
					// `connected` is a bool on the wire, so a sent request reads `false`;
					// the `connection=pending` filter is what still knows about it.
					if (!own && p && p.connected !== true) {
						api.profiles
							.list({ idTag, connection: 'pending' })
							.then((rows) => {
								if (!cancelled && rows.length) {
									// Functional: a connect/accept meanwhile must not be overwritten
									setLocalProfile((cur) =>
										cur && cur.connected !== true
											? { ...cur, connected: 'pending' }
											: cur
									)
								}
							})
							.catch(() => {})
					}
				})
				.catch(() => {
					if (!cancelled) setLocalProfile({})
				})
			return () => {
				cancelled = true
			}
		},
		// getTokenFor: unused here, but a dep so a trust change reloads
		[api, idTag, auth?.idTag, reloadKey, own, enabled, rememberStoredTrust, getTokenFor]
	)

	// Things waiting for my answer: an incoming connection request from this person, or an
	// invitation to this community. Only when logged in, not own, and not already connected/member.
	const relationLoaded = localProfile !== undefined
	const isConnected = localProfile?.connected === true
	const profileType = profile?.idTag === idTag ? profile?.type : undefined
	// `api` targets the active context's node: only its moderators answer for a community
	const answersForContext =
		activeContext?.type !== 'community' ||
		roleLevel(activeContext.roles) >= ROLE_LEVELS.moderator
	// Community to community, an incoming CONN is a partnership proposal: answered only through
	// the leader-only PartnershipMenu (AsCommunityMenu), never from the header
	const partnership = activeContext?.type === 'community' && profileType === 'community'
	// A community joining another community is a partnership too: leader-only, like PTNR
	const answersInvites =
		activeContext?.type !== 'community' || roleLevel(activeContext.roles) >= ROLE_LEVELS.leader
	React.useEffect(
		function loadIncoming() {
			const clear = () => {
				setIncomingRequest(undefined)
				setPendingInvite(undefined)
			}
			if (!api || !auth || !idTag || own || !enabled || !relationLoaded || isConnected)
				return clear()
			if (!answersForContext) return clear()
			let cancelled = false
			const firstId = (rows: { id: string; subType?: string | null }[]) => {
				const row = rows.find((r) => !r.subType)
				return row ? { actionId: row.id } : undefined
			}
			if (!partnership) {
				api.actions
					.list({ type: 'CONN', issuerIdTag: idTag, status: 'confirmation' })
					.then((rows) => {
						if (!cancelled) setIncomingRequest(firstId(rows))
					})
					.catch(() => {})
			} else setIncomingRequest(undefined)
			if (profileType === 'community' && answersInvites) {
				api.actions
					.list({ type: 'INVT', status: 'confirmation', subject: '@' + idTag })
					.then((rows) => {
						if (!cancelled) setPendingInvite(firstId(rows))
					})
					.catch(() => {})
			} else setPendingInvite(undefined)
			return () => {
				cancelled = true
			}
		},
		[
			api,
			auth?.idTag,
			idTag,
			own,
			enabled,
			relationLoaded,
			isConnected,
			profileType,
			reloadKey,
			answersForContext,
			answersInvites,
			partnership
		]
	)

	// Listen for connection acceptance via WsBus
	const { loadCommunities } = useCommunitiesList()

	useWsBus({ types: ['action'] }, (msg) => {
		const action = msg.data as ActionView
		if (action.type === 'CONN' && action.subType === 'ACC') {
			// Connection accepted — update profile if we're viewing the acceptor
			if (action.issuer?.idTag === idTag) {
				setLocalProfile((p) => (p ? { ...p, connected: true } : p))
				// Refresh communities list if it's a community
				if (profile?.type === 'community') {
					loadCommunities()
				}
			}
		}
	})

	// Every relationship write: re-entry guard, busy state, success toast (if any), friendly error.
	// `live()` turns false once the user has navigated to another profile: gate per-profile state on it.
	async function run(
		cmd: ProfileCmd,
		fn: (live: () => boolean) => Promise<void>,
		successMsg?: string
	) {
		if (busy) return
		setBusy(cmd)
		const target = idTagRef.current
		try {
			await fn(() => idTagRef.current === target)
			if (successMsg) toast.success(successMsg)
		} catch (err) {
			console.error(`Profile: ${cmd} failed`, err)
			toast.error(friendlyError(t, err))
		} finally {
			setBusy(undefined)
		}
	}

	async function onFollow() {
		if (!profile || localProfile?.following) return
		const followAction: NewAction = { type: 'FLLW', audienceTag: profile.idTag }
		await run('follow', async (live) => {
			await api!.actions.create(followAction)
			if (live()) setLocalProfile((p) => (p ? { ...p, following: true } : p))
			// The pending Undo-unfollow would re-create the FLLW
			if (undoToastRef.current) {
				toast.dismiss(undoToastRef.current)
				undoToastRef.current = undefined
			}
		})
	}

	async function onUnfollow() {
		if (!profile || !localProfile?.following) return
		const unfollowAction: NewAction = {
			type: 'FLLW',
			subType: 'DEL',
			audienceTag: profile.idTag
		}
		const target = profile.idTag
		let undone = false
		let toastId = ''
		// No confirm: the success toast carries an Undo that re-follows. It re-creates the FLLW
		// directly — `onFollow`/`run` would read this render's stale `following`/`busy`.
		async function undo() {
			if (undone) return
			undone = true
			toast.dismiss(toastId)
			try {
				await api!.actions.create({ type: 'FLLW', audienceTag: target })
				if (idTagRef.current === target) {
					setLocalProfile((p) => (p ? { ...p, following: true } : p))
				}
			} catch (err) {
				console.error('Profile: undo unfollow failed', err)
				toast.error(friendlyError(t, err))
			}
		}
		await run('unfollow', async (live) => {
			await api!.actions.create(unfollowAction)
			if (live()) setLocalProfile((p) => (p ? { ...p, following: false } : p))
			// Persistent until dismissed (WCAG 2.2.1), like the VersionsPanel Undo toast
			toastId = toast.success(t('Unfollowed {{name}}', { name: profile.name }), {
				duration: 0,
				dismissible: true,
				actions: React.createElement(Button, {
					size: 'sm',
					variant: 'ghost',
					onClick: undo,
					// biome-ignore lint/correctness/noChildrenProp: plain .ts; Button's props type requires children, which createElement's 3rd arg does not satisfy
					children: t('Undo')
				})
			})
			if (undoToastRef.current) toast.dismiss(undoToastRef.current)
			undoToastRef.current = toastId
		})
	}

	async function onConnect() {
		if (!profile || localProfile?.connected) return

		let content: string | undefined
		// Auto-accept community: the join takes effect immediately.
		const autoJoin = profile.type === 'community' && profile.settings?.connectionMode === 'A'

		if (autoJoin) {
			// Auto-accept community: simple confirm, no message
			const confirmed = await dialog.confirm(
				t('Join community'),
				t('Do you want to join this community?')
			)
			if (!confirmed) return
			content = ''
		} else {
			// Person or manual-approve community: text dialog with optional message
			const title = profile.type === 'community' ? t('Join request') : t('Connection request')
			const description =
				profile.type === 'community'
					? t('Send a join request to this community?')
					: t('Are you sure you want to send a connection request?')
			content = await dialog.askText(title, description, {
				placeholder: t('Personalize the connection request'),
				multiline: true
			})
			if (content == undefined) return
		}

		const connectAction: NewAction = {
			type: 'CONN',
			audienceTag: profile.idTag,
			content
		}
		await run(
			'connect',
			async (live) => {
				await api!.actions.create(connectAction)
				if (live())
					setLocalProfile((p) =>
						p ? { ...p, connected: autoJoin ? true : 'pending' } : p
					)
			},
			autoJoin ? t('Joined {{name}}', { name: profile.name }) : t('Request sent')
		)
	}

	async function onDisconnect() {
		if (!profile || !localProfile?.connected) return
		const pending = localProfile.connected === 'pending'
		const isComm = profile.type === 'community'
		const [title, descr] = pending
			? [t('Cancel request'), t('Do you want to withdraw your request?')]
			: isComm
				? [
						t('Leave community'),
						t('Are you sure you want to leave {{name}}?', { name: profile.name })
					]
				: [
						t('Disconnect'),
						t('Are you sure you want to disconnect from {{name}}?', {
							name: profile.name
						})
					]
		if (!(await dialog.confirm(title, descr))) return
		const disconnectAction: NewAction = {
			type: 'CONN',
			subType: 'DEL',
			audienceTag: profile.idTag
		}
		const successMsg = pending
			? t('Request withdrawn')
			: isComm
				? t('You left {{name}}', { name: profile.name })
				: t('Disconnected')
		await run(
			'disconnect',
			async (live) => {
				await api!.actions.create(disconnectAction)
				if (live()) setLocalProfile((p) => (p ? { ...p, connected: undefined } : p))
			},
			successMsg
		)
	}

	/** Set my connection status to them; `from` limits it to undoing that status. */
	async function setStatus(
		cmd: ProfileCmd,
		status: 'blocked' | 'muted' | 'active',
		msg: string,
		from?: 'blocked' | 'muted'
	) {
		if (!profile || localProfile?.status === status) return
		if (from && localProfile?.status !== from) return
		await run(
			cmd,
			async (live) => {
				await api!.profiles.updateConnection(profile.idTag, { status })
				if (live()) setLocalProfile((p) => (p ? { ...p, status } : p))
			},
			msg
		)
	}

	async function onAcceptRequest() {
		if (!profile || !incomingRequest) return
		await run(
			'acceptRequest',
			async (live) => {
				await api!.actions.accept(incomingRequest.actionId)
				if (live()) {
					setIncomingRequest(undefined)
					setLocalProfile((p) => (p ? { ...p, connected: true } : p))
				}
			},
			t('Connected with {{name}}', { name: profile.name })
		)
	}

	async function decline(kind: 'request' | 'invite') {
		const pending = kind === 'request' ? incomingRequest : pendingInvite
		if (!pending) return
		const clear = kind === 'request' ? setIncomingRequest : setPendingInvite
		await run(
			kind === 'request' ? 'declineRequest' : 'declineInvite',
			async (live) => {
				await api!.actions.reject(pending.actionId)
				if (live()) clear(undefined)
			},
			kind === 'request' ? t('Request declined') : t('Invitation declined')
		)
	}

	async function onAcceptInvite() {
		if (!profile || !pendingInvite) return
		await run(
			'acceptInvite',
			async (live) => {
				await api!.actions.accept(pendingInvite.actionId)
				if (live()) {
					setPendingInvite(undefined)
					setLocalProfile((p) => (p ? { ...p, connected: true } : p))
				}
				// My membership changes my roles there and my communities list; a community
				// joining as a partner changes neither
				if (activeContext?.type !== 'community') loadCommunities()
				opts?.onMembershipChanged?.()
			},
			t('Joined {{name}}', { name: profile.name })
		)
	}

	return {
		localProfile,
		setLocalProfile,
		incomingRequest,
		pendingInvite,
		options: relationOptions(profile?.settings ?? undefined),
		cmds: {
			onFollow,
			onUnfollow,
			onConnect,
			onDisconnect,
			onBlock: () => setStatus('block', 'blocked', t('Blocked')),
			onUnblock: () => setStatus('unblock', 'active', t('Unblocked'), 'blocked'),
			onMute: () => setStatus('mute', 'muted', t('Muted')),
			onUnmute: () => setStatus('unmute', 'active', t('Unmuted'), 'muted'),
			onAcceptRequest,
			onDeclineRequest: () => decline('request'),
			onAcceptInvite,
			onDeclineInvite: () => decline('invite'),
			busy
		}
	}
}
