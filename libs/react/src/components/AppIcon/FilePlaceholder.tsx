// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { ink, TEXT_PLACEHOLDER } from '@cloudillo/core'
import type { FilePlaceholderSpec } from '@cloudillo/types'
import * as React from 'react'

import { own, renderShapes, useAppVisuals } from './shapes.js'

export interface FilePlaceholderProps {
	/** MIME type; picks the sketch (`cloudillo/folder`, `cloudillo/calcillo`, `video/mp4`, …) */
	contentType?: string
}

// All on a 120×90 (4:3) box. `fp-paper` is the sheet, `fp-ink` the faint content, `fp-line` stroked ink.
const BASES = {
	portrait: (
		<>
			<path
				className="fp-paper"
				d="M38 12h34l12 12v54a2 2 0 0 1-2 2H38a2 2 0 0 1-2-2V14a2 2 0 0 1 2-2z"
			/>
			<path className="fp-fold" d="M72 12v10a2 2 0 0 0 2 2h10z" />
		</>
	),
	landscape: <rect className="fp-paper" x="22" y="18" width="76" height="54" rx="3" />
}

/** Sketches for the types no app owns. App types bring theirs in `contentTypes[].placeholder`. */
const BUILTINS: Record<'text' | 'generic' | 'pdf' | 'media' | 'image', FilePlaceholderSpec> = {
	text: TEXT_PLACEHOLDER,
	generic: { base: 'portrait', shapes: [ink(43, 26, 18), ink(43, 32, 12)] },
	pdf: {
		base: 'portrait',
		shapes: [
			ink(43, 26, 26, 9),
			ink(43, 42, 34),
			ink(43, 50, 34),
			ink(43, 58, 22),
			ink(43, 66, 34)
		]
	},
	media: {
		shapes: [
			{ el: 'circle', cls: 'fp-paper', cx: 60, cy: 45, r: 24 },
			{ el: 'path', cls: 'fp-ink', d: 'M53 33l20 12-20 12z' }
		]
	},
	image: {
		base: 'landscape',
		shapes: [
			{ el: 'path', cls: 'fp-ink', d: 'M28 66l18-22 12 13 10-11 24 20z' },
			{ el: 'circle', cls: 'fp-ink', cx: 82, cy: 32, r: 5 }
		]
	}
}

function builtin(ct: string): keyof typeof BUILTINS {
	if (ct.startsWith('audio/') || ct.startsWith('video/')) return 'media'
	if (ct.startsWith('image/')) return 'image'
	if (ct === 'application/pdf') return 'pdf'
	if (ct.startsWith('text/')) return 'text'
	return 'generic'
}

/** Full-bleed, decorative stand-in for a file preview: a big folder, or a muted sheet sketching
 *  the content type (text lines, a cell grid, a slide…). Colors come from the theme. */
export function FilePlaceholder({ contentType = '' }: FilePlaceholderProps) {
	const owner = own(useAppVisuals().types, contentType)
	if (contentType === 'cloudillo/folder') {
		return (
			<svg
				className="c-file-placeholder fp-folder"
				viewBox="0 0 120 90"
				preserveAspectRatio="xMidYMid meet"
				aria-hidden="true"
			>
				<rect className="fp-tab" x="10" y="10" width="40" height="16" rx="4" />
				<rect className="fp-body" x="10" y="18" width="100" height="64" rx="5" />
				<rect className="fp-shine" x="15" y="23" width="90" height="2" rx="1" />
			</svg>
		)
	}
	const name = owner?.placeholder ? owner.app : builtin(contentType)
	const spec = owner?.placeholder ?? BUILTINS[builtin(contentType)]
	return (
		<svg
			className={`c-file-placeholder fp-${name}`}
			viewBox="0 0 120 90"
			preserveAspectRatio="xMidYMid meet"
			aria-hidden="true"
		>
			{spec.base && BASES[spec.base]}
			{renderShapes(spec.shapes)}
		</svg>
	)
}

// vim: ts=4
