// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { ProfileKeys } from '@cloudillo/core'
import type { Profile } from '@cloudillo/types'

export interface RelationshipView {
	/** I blocked them (status==='blocked'). */
	blocked: boolean
	/** My connection / join request awaits their answer. */
	pending: boolean
	/** They follow me (persons only meaningful). */
	followsYou: boolean
	/** Two-way follow. */
	mutual: boolean
	/** I follow them. */
	following: boolean
	/** Social/membership link active. */
	connected: boolean
	/** I muted them (status==='muted'). */
	muted: boolean
}

/** A profile as the profile page holds it: `connected: 'pending'` is the local optimistic state
 *  right after sending a request, or what the `connection=pending` list lookup reports on load
 *  (the wire sends booleans only). */
export type LocalProfile = Omit<Partial<Profile>, 'connected'> & { connected?: boolean | 'pending' }

export function describeRelationship(
	p: Pick<LocalProfile, 'status' | 'connected' | 'following' | 'follower'>
): RelationshipView {
	const following = !!p.following
	const followsYou = !!p.follower
	const connected = p.connected === true
	const pending = p.connected === 'pending'
	const mutual = following && followsYou

	return {
		blocked: p.status === 'blocked',
		pending,
		followsYou,
		mutual,
		following,
		connected,
		muted: p.status === 'muted'
	}
}

/** The relation settings a profile owner publishes (`/api/me/full` `settings`). */
export type ProfileRelationSettings = NonNullable<ProfileKeys['settings']>

export interface RelationOptions {
	/** Connect / Join may be requested (`connectionMode !== 'I'`). */
	connectAllowed: boolean
	/** Following is allowed (`allowFollowers !== false`). */
	followAllowed: boolean
	/** The form offered first; falls back to the other form when the default one is disallowed. */
	defaultRelation: 'connect' | 'follow'
	/** `connectionMode === 'I'`: joining only by invitation. */
	inviteOnly: boolean
}

export function relationOptions(settings: ProfileRelationSettings | undefined): RelationOptions {
	const inviteOnly = settings?.connectionMode === 'I'
	const connectAllowed = !inviteOnly
	const followAllowed = settings?.allowFollowers !== false
	const defaultRelation = !connectAllowed
		? 'follow'
		: !followAllowed
			? 'connect'
			: settings?.defaultRelation === 'follow'
				? 'follow'
				: 'connect'
	return { connectAllowed, followAllowed, defaultRelation, inviteOnly }
}
