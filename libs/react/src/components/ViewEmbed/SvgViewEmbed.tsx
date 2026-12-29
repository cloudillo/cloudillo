// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * `DocViewEmbed` inside an SVG `foreignObject`, for canvas hosts. The canvas object's box is
 * the frame, so sizing is always `box`.
 */

import * as React from 'react'

import { DocViewEmbed, type DocViewEmbedProps } from './ViewEmbed.js'

export interface SvgViewEmbedProps extends Omit<DocViewEmbedProps, 'box'> {
	x: number
	y: number
	width: number
	height: number
	/** Goes to the `foreignObject`, for hosts that animate it */
	'data-anim-shape'?: string
}

export function SvgViewEmbed({
	x,
	y,
	width,
	height,
	settings,
	'data-anim-shape': animShape,
	...props
}: SvgViewEmbedProps) {
	return (
		<foreignObject
			x={x}
			y={y}
			width={width}
			height={height}
			className="cl-view-embed-fo"
			data-anim-shape={animShape}
		>
			<DocViewEmbed
				{...props}
				settings={{ ...settings, sizing: 'box' }}
				box={{ w: width, h: height }}
				tabIndex={-1}
			/>
		</foreignObject>
	)
}

// vim: ts=4
