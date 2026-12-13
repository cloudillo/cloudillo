// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

import type { VisualShape } from '@cloudillo/types'

import { mergeClasses } from '../utils.js'
import { BUILTIN_GLYPHS } from './glyphs.js'
import { own, renderShapes, useAppVisuals } from './shapes.js'

/** Only the sizes the atlas glyphs were drawn and checked at (px, so strokes stay on the grid) */
export type AppIconSize = 'sm' | 'md' | 'lg'
const SIZE_PX: Record<AppIconSize, number> = { sm: 20, md: 32, lg: 56 }

// the squircle tile on a 64 box, and the glyph's 48 box scaled onto it
const TILE = 'M32 0C57 0 64 7 64 32S57 64 32 64 0 57 0 32 7 0 32 0z'
const GLYPH_ON_TILE = 'translate(2 2) scale(1.25)'

interface GlyphIconProps extends Omit<React.SVGAttributes<SVGSVGElement>, 'children'> {
	/** Default `md` (32px) */
	size?: AppIconSize
	/** Fixed-light squircle tile (default, except AppIcon); `false` draws the bare glyph for list rows and inline mentions */
	tile?: boolean
	/** Accessible name; without it the icon is decorative */
	label?: string
}

export interface AppIconProps extends GlyphIconProps {
	/** App id; a manifest's `glyph`, else a builtin (`qrscan`). Unknown ids draw the generic glyph */
	app: string
}

/** Shared by AppIcon and FileTypeIcon */
export const GlyphIcon = React.forwardRef<
	SVGSVGElement,
	GlyphIconProps & { shapes: VisualShape[] }
>(function GlyphIcon({ shapes, size = 'md', tile = true, label, className, ...props }, ref) {
	const px = SIZE_PX[size]
	return (
		<svg
			ref={ref}
			className={mergeClasses('c-app-icon', tile && 'tile', className)}
			viewBox={tile ? '0 0 64 64' : '0 0 48 48'}
			width={px}
			height={px}
			{...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
			{...props}
		>
			{tile ? (
				<>
					<path className="c-app-icon-tile" d={TILE} />
					<g transform={GLYPH_ON_TILE}>{renderShapes(shapes)}</g>
				</>
			) : (
				<g>{renderShapes(shapes)}</g>
			)}
		</svg>
	)
})

export const AppIcon = React.forwardRef<SVGSVGElement, AppIconProps>(function AppIcon(
	{ app, tile = false, ...props },
	ref
) {
	// Iframes get the visuals only at `auth:init` (never under an older shell), so no blank chips meanwhile
	const shapes =
		own(useAppVisuals().glyphs, app) ??
		own<VisualShape[]>(BUILTIN_GLYPHS, app) ??
		BUILTIN_GLYPHS.generic
	return <GlyphIcon ref={ref} shapes={shapes} tile={tile} {...props} />
})

// vim: ts=4
