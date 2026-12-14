// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * A context (me or a community) as a chip on R `Tag` — the context strip, the
 * community sheet's pinned row (`orientation="vertical"` tile) and the finder cards
 * (`ContextAvatar` alone).
 *
 * The avatar shape follows `ProfilePicture`'s rule (pass `type`). State is never carried by
 * shape alone: the active chip also gets a filled pill and `aria-current`.
 */

import { Badge, BadgeAnchor, mergeClasses, ProfilePicture, Tag } from '@cloudillo/react'
import type { Profile } from '@cloudillo/types'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import './context-strip.css'
import type { ContextColor } from '../context/context-colors.js'
import type { ContextType } from '../context/types.js'
import { IcPending } from '../icons.js'

export interface ContextAvatarProps {
	idTag: string
	profilePic?: string
	/** Profile type (`'community'` draws a squircle; anything else a circle) */
	type?: Profile['type'] | ContextType
	/** DNS propagation still running: a clock instead of the unread badge */
	pending?: boolean
	unread?: boolean
	/** Notification count; shown beside the dot */
	count?: number
	/** Worn hat (the context is entered via this community): hat badge on the avatar */
	hat?: { idTag: string; profilePic?: string }
	className?: string
}

/** A context's avatar (shape by `type`) with its pending clock or unread badge. */
export function ContextAvatar({
	idTag,
	profilePic,
	type,
	pending,
	unread,
	count,
	hat,
	className
}: ContextAvatarProps) {
	const { t } = useTranslation()
	const badge = !pending && !!count && (
		<Badge
			color="error"
			size="sm"
			aria-label={t('{{count}} community notifications', { count })}
		>
			{count}
		</Badge>
	)
	return (
		<BadgeAnchor className={mergeClasses('c-ctx-chip-avatar', className)} badge={badge}>
			<ProfilePicture
				profile={{ profilePic, type: type === 'community' ? 'community' : undefined }}
				srcTag={idTag}
				hat={hat && { ...hat, srcTag: hat.idTag }}
			/>
			{/* A child, not in `badge`: the badge slot is one corner, the dot sits opposite */}
			{!pending && unread && (
				<Badge
					dot
					color="accent"
					className="c-ctx-chip-dot"
					aria-label={t('New content')}
				/>
			)}
			{pending && (
				<span className="c-ctx-chip-pending" title={t('Setting up...')}>
					<IcPending />
				</span>
			)}
		</BadgeAnchor>
	)
}

export interface ContextChipProps
	extends Omit<React.HTMLAttributes<HTMLElement>, 'onClick' | 'color'>,
		Omit<ContextAvatarProps, 'className'> {
	/** Visible label; omit for the icon-only personal tile */
	name?: React.ReactNode
	active?: boolean
	/** The active community when it is not pinned: dashed avatar */
	preview?: boolean
	/** `vertical`: avatar over name, the sheet's pinned-row tile */
	orientation?: 'horizontal' | 'vertical'
	/** The context's swatch (`context-colors.ts`); omit for no tint */
	color?: ContextColor
	/** Without it the chip is static */
	onClick?: React.MouseEventHandler<HTMLElement>
}

export function ContextChip({
	idTag,
	profilePic,
	type,
	pending,
	unread,
	count,
	hat,
	name,
	active,
	preview,
	orientation = 'horizontal',
	color,
	onClick,
	className,
	...props
}: ContextChipProps) {
	return (
		<Tag
			className={mergeClasses(
				'c-ctx-chip',
				orientation === 'vertical' && 'vertical',
				active && 'active',
				preview && 'preview',
				!onClick && 'static',
				className
			)}
			avatar={
				<ContextAvatar
					idTag={idTag}
					profilePic={profilePic}
					type={type}
					pending={pending}
					unread={unread}
					count={count}
					hat={hat}
				/>
			}
			onClick={onClick}
			aria-current={active ? 'true' : undefined}
			data-ctx-chip=""
			data-ctx-color={color}
			{...props}
		>
			{name && <span className="c-ctx-chip-name">{name}</span>}
		</Tag>
	)
}

// vim: ts=4
