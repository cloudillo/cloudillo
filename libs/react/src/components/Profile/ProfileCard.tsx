// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { Profile, ProfileInfo } from '@cloudillo/types'
import * as React from 'react'

import { useAuth } from '../../hooks.js'
import { useProfileBadges } from '../../profile-cache.js'
import { CommunityBadgeRow } from '../Badge/CommunityBadge.js'
import { Text } from '../Text/Text.js'
import { mergeClasses } from '../utils.js'
import { HatVia } from './HatVia.js'
import { IdentityTag } from './IdentityTag.js'
import { ProfilePicture } from './ProfilePicture.js'

export interface ProfileCardProps {
	className?: string
	profile: Profile
	srcTag?: string
	/** Defaults to `''`: the adjacent name and identity tag already carry the
	 *  information, so the picture is decorative. */
	alt?: string
	/** The community the actor speaks for: badges the picture and adds "via ▣ Name". */
	hat?: ProfileInfo
	/** Show the person's community badges (home node only; nothing inside apps). Default true. */
	badges?: boolean
}

export function ProfileCard({
	className,
	profile,
	srcTag,
	alt = '',
	hat,
	badges = true
}: ProfileCardProps) {
	const [auth] = useAuth()
	// Hook unconditionally; an opted-out card asks for no tag.
	const profileBadges = useProfileBadges(badges ? profile.idTag : undefined)

	return (
		<div className={mergeClasses('c-profile-card', className)}>
			<ProfilePicture profile={profile} srcTag={srcTag} alt={alt} hat={hat} />
			<div className="body">
				<Text className="name" weight="semibold" truncate>
					{profile.name}
				</Text>
				{hat && <HatVia hat={hat} srcTag={srcTag} />}
				<CommunityBadgeRow badges={profileBadges} max={3} size={18} srcTag={auth?.idTag} />
				<div className="tag">
					<IdentityTag idTag={profile.idTag} />
				</div>
			</div>
		</div>
	)
}

// vim: ts=4
