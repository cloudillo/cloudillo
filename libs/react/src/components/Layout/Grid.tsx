// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

import type { Spacing } from '../Box/HBox.js'
import { createComponent, mergeClasses } from '../utils.js'

export interface GridProps extends React.HTMLAttributes<HTMLDivElement> {
	/** Minimum column width (CSS length); columns fit the container, not the viewport */
	min?: string
	/** Fixed column width (CSS length): as many columns as fit, start-aligned, never stretched.
	 *  Overrides `min`. */
	fixed?: string
	gap?: Spacing
	children?: React.ReactNode
}

export const Grid = createComponent<HTMLDivElement, GridProps>(
	'Grid',
	({ className, style, min, fixed, gap, children, ...props }, ref) => (
		<div
			ref={ref}
			className={mergeClasses(
				'c-grid',
				fixed ? 'fixed' : 'auto-fit',
				gap !== undefined && `g-${gap}`,
				className
			)}
			style={
				fixed
					? ({ '--grid-fixed': fixed, ...style } as React.CSSProperties)
					: min
						? ({ '--grid-min': min, ...style } as React.CSSProperties)
						: style
			}
			{...props}
		>
			{children}
		</div>
	)
)

// vim: ts=4
