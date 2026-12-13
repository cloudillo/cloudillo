// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { decodePartners, getFileUrl, type ProfileKeys, type PublicProfile } from '@cloudillo/core'
import * as React from 'react'

import { aboutExcerpt, useFullProfile } from '../../full-profile.js'
import { useLibTranslation } from '../../i18n.js'
import { liveBadges } from '../../profile-cache.js'
import { CommunityBadgeRow } from '../Badge/CommunityBadge.js'
import { Badge } from '../Badge/index.js'
import { IdentityTag } from '../Profile/IdentityTag.js'
import { ProfilePicture } from '../Profile/ProfilePicture.js'
import { mergeClasses } from '../utils.js'
import { PersonActionsContext } from './PersonActionsContext.js'

export interface PersonCardProps {
	profile: PublicProfile
	/** The anonymous full profile (`useFullProfile`): cover, About, partner. `null`/absent = none. */
	full?: ProfileKeys | null
	/** Makes the partner row a button; called with the partner's idTag. */
	onPartnerClick?: (idTag: string) => void
	/** The primary action (or its status text), on its own row under the identity. */
	primary?: React.ReactNode
	/** Context lines under the identity, e.g. a community role or a file permission. */
	extra?: React.ReactNode
	/** Action buttons, rendered in a row at the bottom. */
	actions?: React.ReactNode
	/** Node serving the picture (`ProfilePicture` `srcTag`). */
	srcTag?: string
	className?: string
}

/** Who someone is: cover, picture, name, identity tag, About, partner, optional context and
 *  actions. Presentational. */
export function PersonCard({
	profile,
	full,
	onPartnerClick,
	primary,
	extra,
	actions,
	srcTag,
	className
}: PersonCardProps) {
	const { t } = useLibTranslation()
	// Batch-served (home node, owner only): already in the cached profile ProfilePopover passes.
	// Only where a provider names the home node — never inside apps.
	const homeTag = React.useContext(PersonActionsContext).node?.tag
	const badges = homeTag ? liveBadges(profile) : []

	const coverUrl = full?.coverPic ? getFileUrl(profile.idTag, full.coverPic, 'vis.tn') : undefined
	const about = aboutExcerpt(full?.extra)
	const partner =
		profile.type === 'community'
			? decodePartners(full?.partners).find((p) => p.type === 'community')
			: undefined
	// Name and picture from the partner's own node, not the viewed community's mirror
	const partnerFull = useFullProfile(partner?.idTag)
	const partnerName = partnerFull?.name ?? partner?.idTag

	const partnerBody = partner && (
		<>
			<span className="c-person-card__partner-label">{t('Partner community')}</span>
			<span className="c-person-card__partner-id">
				{partnerFull && (
					<>
						<ProfilePicture profile={partnerFull} size="sm" srcTag={partner.idTag} />
						<span className="c-person-card__partner-name">{partnerFull.name}</span>
					</>
				)}
				<IdentityTag className="c-person-card__tag" idTag={partner.idTag} />
			</span>
		</>
	)

	return (
		<div className={mergeClasses('c-person-card', className)}>
			<div className="c-person-card__cover">{coverUrl && <img src={coverUrl} alt="" />}</div>
			<div className="c-person-card__head">
				<ProfilePicture
					className="c-person-card__avatar"
					profile={profile}
					size="lg"
					srcTag={srcTag}
				/>
				<div className="c-person-card__id">
					<span className="c-person-card__name">{profile.name ?? profile.idTag}</span>
					<IdentityTag className="c-person-card__tag" idTag={profile.idTag} />
					{profile.type === 'community' && (
						<span>
							<Badge variant="soft" size="xs">
								{t('Community')}
							</Badge>
						</span>
					)}
					<CommunityBadgeRow badges={badges} size={20} srcTag={homeTag} />
				</div>
			</div>
			{primary && <div className="c-person-card__primary">{primary}</div>}
			{about && <p className="c-person-card__about">{about}</p>}
			{partner &&
				(onPartnerClick ? (
					<button
						type="button"
						className="c-person-card__partner"
						aria-label={t('Partner community: {{name}}', { name: partnerName })}
						onClick={() => onPartnerClick(partner.idTag)}
					>
						{partnerBody}
					</button>
				) : (
					<div className="c-person-card__partner">{partnerBody}</div>
				))}
			{extra && <div className="c-person-card__extra">{extra}</div>}
			{actions && <div className="c-person-card__actions">{actions}</div>}
		</div>
	)
}

// vim: ts=4
