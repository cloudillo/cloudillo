// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getFileUrl, idHue } from '@cloudillo/core'
import type { Profile } from '@cloudillo/types'
import * as React from 'react'

import { useAuth } from '../../hooks.js'
import { Avatar, initialsFor } from '../Avatar/Avatar.js'
import { monogramFor } from '../Avatar/InitialsAvatar.js'
import type { AvatarShape, AvatarSize } from '../types.js'
import { mergeClasses } from '../utils.js'

export interface ProfilePictureProps {
	className?: string
	profile: { profilePic?: string; idTag?: string; name?: string; type?: Profile['type'] }
	size?: AvatarSize
	shape?: AvatarShape
	/** @deprecated Use `size="sm"`. */
	small?: boolean
	/** @deprecated Use `size="xs"`. */
	tiny?: boolean
	/** Tenant serving the picture; defaults to the signed-in user. Also the colour seed when `profile.idTag` is absent. */
	srcTag?: string
	/** Accessible name; omit for a decorative picture that sits next to its own label. */
	alt?: string
	/** The community the person speaks for, as a squircle badge bottom-right (not at `xs`:
	 *  too small to read). Its picture is served by `hat.srcTag`, else by the avatar's node. */
	hat?: { idTag?: string; name?: string; profilePic?: string; srcTag?: string }
}

/** Picture, monogram fallback and identity hue of one avatar served by `node`. */
function avatarLook(
	p: { idTag?: string; name?: string; profilePic?: string },
	node: string | undefined,
	seed: string | undefined
) {
	return {
		src: node && p.profilePic ? getFileUrl(node, p.profilePic, 'vis.pf') : undefined,
		fallback: p.idTag ? monogramFor(p.idTag, p.name) : initialsFor(p.name),
		style: { '--id-hue': idHue(seed ?? p.name ?? '') } as React.CSSProperties
	}
}

/** The avatar shape rule: a community is a squircle, anything else the default circle. */
export function shapeForType(type?: Profile['type']): AvatarShape | undefined {
	return type === 'community' ? 'squircle' : undefined
}

/**
 * A profile's avatar: its picture, or its monogram on its identity colour
 * (`idHue`, the same hue presence uses).
 *
 * Shape rule: a community (`profile.type === 'community'`) is a squircle, anything
 * else (person, unknown, missing type) is a circle. Pass `type`, not `shape`; an
 * explicit `shape` overrides the rule.
 *
 * With `hat` (and a size above `xs`), the hat community is overlaid as a small
 * decorative squircle badge (`c-hat-badge`, half the avatar's size). The badge is
 * only a visual cue: pair it with `HatVia` text, which carries the meaning.
 *
 * The `c-profile-card` wrapper and the `picture` class are kept for the shell
 * styles that still target them.
 */
export function ProfilePicture({
	className,
	profile,
	size,
	shape,
	small,
	tiny,
	srcTag,
	alt,
	hat
}: ProfilePictureProps) {
	const [auth] = useAuth()

	const idTag = srcTag ?? auth?.idTag
	// The monogram is only trusted from the profile or an explicit srcTag — the
	// signed-in user's own tag would put their initials on someone else.
	const personTag = profile.idTag ?? srcTag
	const seedTag = personTag ?? idTag
	const legacyClass = tiny ? 'tiny' : small ? 'small' : undefined
	const resolvedSize = size ?? (tiny ? 'xs' : small ? 'sm' : 'md')
	const badge = hat && resolvedSize !== 'xs' ? hat : undefined

	return (
		<div className={mergeClasses('c-profile-card', badge && 'has-hat', className)}>
			<Avatar
				className={mergeClasses('picture', legacyClass, 'c-id-color')}
				size={resolvedSize}
				shape={shape ?? shapeForType(profile.type)}
				alt={alt ?? ''}
				{...avatarLook({ ...profile, idTag: personTag }, idTag, seedTag)}
			/>
			{badge && (
				<Avatar
					className="c-hat-badge c-id-color"
					size="xs"
					shape="squircle"
					alt=""
					{...avatarLook(badge, badge.srcTag ?? idTag, badge.idTag)}
				/>
			)}
		</div>
	)
}

// vim: ts=4
