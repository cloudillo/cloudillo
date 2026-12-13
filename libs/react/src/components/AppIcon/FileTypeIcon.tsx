// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppVisuals, VisualShape } from '@cloudillo/types'
import * as React from 'react'

import { type AppIconProps, GlyphIcon } from './AppIcon.js'
import { BUILTIN_GLYPHS } from './glyphs.js'
import { own, useAppVisuals } from './shapes.js'

export interface FileTypeIconProps extends Omit<AppIconProps, 'app'> {
	/** MIME type; `cloudillo/<app>` draws that app's icon, unknown types the generic glyph */
	contentType?: string
}

// contentType comes from federated metadata, so only manifest-known types may pick an app glyph
export function fileTypeGlyph(visuals: AppVisuals, contentType = ''): VisualShape[] {
	if (contentType === 'cloudillo/folder') return BUILTIN_GLYPHS.folder
	if (contentType.startsWith('cloudillo/')) {
		return own(visuals.glyphs, own(visuals.types, contentType)?.app) ?? BUILTIN_GLYPHS.generic
	}
	if (contentType.startsWith('image/')) return BUILTIN_GLYPHS.image
	if (contentType.startsWith('video/')) return BUILTIN_GLYPHS.video
	if (contentType === 'application/pdf') return BUILTIN_GLYPHS.pdf
	return BUILTIN_GLYPHS.generic
}

export const FileTypeIcon = React.forwardRef<SVGSVGElement, FileTypeIconProps>(
	function FileTypeIcon({ contentType, ...props }, ref) {
		const shapes = fileTypeGlyph(useAppVisuals(), contentType)
		return <GlyphIcon ref={ref} shapes={shapes} {...props} />
	}
)

// vim: ts=4
