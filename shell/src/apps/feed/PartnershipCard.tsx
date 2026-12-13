// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	Card,
	HBox,
	ProfilePicture,
	ProfilePopover,
	Text,
	TimeFormat,
	VBox
} from '@cloudillo/react'
import type { ActionView } from '@cloudillo/types'
import * as React from 'react'
import { Trans } from 'react-i18next'
import { Link } from 'react-router-dom'

import { useCtx } from '../../context/index.js'
import { profilePath } from '../../routes.js'

export interface PartnershipCardProps {
	/** A PTNR action: issuer = community A, `subject` = `@<B idTag>`. */
	action: ActionView
	className?: string
}

/** The partner (B) of a PTNR action, falling back to the bare idTag. */
function partnerOf(action: ActionView): { idTag: string; name?: string; profilePic?: string } {
	return action.subjectProfile ?? { idTag: (action.subject ?? '').replace(/^@/, '') }
}

/**
 * Both sides of a partnership emit a PTNR, so a follower of both would see the
 * same news twice. Keeps the first PTNR of each unordered {A, B} pair.
 */
export function collapsePartnerships<T extends ActionView>(list: T[]): T[] {
	const seen = new Set<string>()
	return list.filter((a) => {
		if (a.type !== 'PTNR') return true
		const key = [a.issuer.idTag, partnerOf(a).idTag].sort().join('|')
		if (seen.has(key)) return false
		seen.add(key)
		return true
	})
}

/**
 * A name link that opens the profile card. `Trans` replaces each component's
 * children with the translated text, so the popover cannot sit in `components`
 * directly — it would lose its `Link` child.
 */
function NameLink({ idTag, children }: { idTag: string; children?: React.ReactNode }) {
	const urlContext = useCtx().base
	return (
		<ProfilePopover idTag={idTag}>
			<Link to={profilePath(urlContext, idTag)} className="font-semibold">
				{children}
			</Link>
		</ProfilePopover>
	)
}

/** Feed card: "<A> and <B> are now partners". */
export function PartnershipCard({ action, className }: PartnershipCardProps) {
	const urlContext = useCtx().base
	const a = action.issuer
	const b = partnerOf(action)

	return (
		<Card className={className}>
			<VBox gap={2}>
				<HBox align="center" gap={2}>
					<ProfilePopover idTag={a.idTag}>
						<Link
							to={profilePath(urlContext, a.idTag)}
							tabIndex={-1}
							aria-hidden="true"
						>
							<ProfilePicture profile={a} small />
						</Link>
					</ProfilePopover>
					<ProfilePopover idTag={b.idTag}>
						<Link
							to={profilePath(urlContext, b.idTag)}
							tabIndex={-1}
							aria-hidden="true"
						>
							<ProfilePicture profile={b} small />
						</Link>
					</ProfilePopover>
					<Text as="div" className="flex-fill w-min-0">
						<Trans
							i18nKey="<0>{{a}}</0> and <1>{{b}}</1> are now partners"
							values={{ a: a.name || a.idTag, b: b.name || b.idTag }}
							components={[
								<NameLink key="a" idTag={a.idTag} />,
								<NameLink key="b" idTag={b.idTag} />
							]}
						/>
					</Text>
					<TimeFormat time={action.createdAt} />
				</HBox>
			</VBox>
		</Card>
	)
}

// vim: ts=4
