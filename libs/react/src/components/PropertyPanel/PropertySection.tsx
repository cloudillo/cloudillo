// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

import { IcDisclosure } from '../../icons.js'
import { createComponent, mergeClasses } from '../utils.js'

/** Expanded state by `persistKey`, kept until the page reloads */
const expandedByKey = new Map<string, boolean>()

export interface PropertySectionProps extends React.HTMLAttributes<HTMLDivElement> {
	title: string
	defaultExpanded?: boolean
	/** Remembers the expanded state across mounts, for every section with the same key */
	persistKey?: string
	children?: React.ReactNode
}

export const PropertySection = createComponent<HTMLDivElement, PropertySectionProps>(
	'PropertySection',
	({ className, title, defaultExpanded = true, persistKey, children, ...props }, ref) => {
		const [expanded, setExpanded] = React.useState(
			() => (persistKey ? expandedByKey.get(persistKey) : undefined) ?? defaultExpanded
		)

		function toggle() {
			setExpanded(!expanded)
			if (persistKey) expandedByKey.set(persistKey, !expanded)
		}

		return (
			<div ref={ref} className={mergeClasses('c-property-section', className)} {...props}>
				<button type="button" className="c-property-section-header" onClick={toggle}>
					<IcDisclosure
						size={14}
						style={expanded ? { transform: 'rotate(90deg)' } : undefined}
					/>
					<span className="c-property-section-title">{title}</span>
				</button>
				{expanded && <div className="c-property-section-content g-1">{children}</div>}
			</div>
		)
	}
)

// vim: ts=4
