// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * The compact feed card's right-aligned thumbnail: first image, video poster, document
 * thumbnail, or a file-type tile for a live document. Text posts get none. A leaf module,
 * like PostMedia — no import back from feed.tsx.
 */

import { getFileUrl, getOptimalImageVariant } from '@cloudillo/core'
import { FileTypeIcon, HBox, Image } from '@cloudillo/react'
import type { ActionView } from '@cloudillo/types'
import * as React from 'react'

import type { LiveDocRef } from './live-doc.js'
import { videoPosterVariant } from './PostMedia.js'

const THUMB_SIZE = '6rem'

export interface PostThumbProps {
	action: ActionView
	/** Where the attachments live (the issuer's node while the post is pending). */
	idTag: string | undefined
	token?: string
	/** Parsed `POST:LDOC` reference, if any. */
	liveDoc?: LiveDocRef
}

export function PostThumb({ action, idTag, token, liveDoc }: PostThumbProps) {
	const style: React.CSSProperties = {
		width: THUMB_SIZE,
		height: THUMB_SIZE,
		flexShrink: 0,
		borderRadius: 'var(--radius, 0.5rem)'
	}

	// No thumbnail URL exists for a live document, so it gets its file-type icon.
	if (liveDoc) {
		return (
			<HBox align="center" justify="center" style={style}>
				<FileTypeIcon contentType={liveDoc.contentType} size="md" />
			</HBox>
		)
	}

	const att = action.attachments?.[0]
	if (!idTag || !att) return null

	let src: string | undefined
	if (action.subType === 'VIDEO') {
		// A still poster frame, never a stream variant. None yet = still processing.
		const poster = videoPosterVariant(att.localVariants)
		if (!poster) return null
		src = getFileUrl(idTag, att.contentId, poster)
	} else if (action.subType === 'DOC') {
		src = getFileUrl(idTag, att.contentId, 'vis.tn', { token })
	} else {
		src = getFileUrl(idTag, att.contentId, getOptimalImageVariant('preview', att.localVariants))
	}

	return <Image src={src} alt="" fit="cover" style={style} />
}
