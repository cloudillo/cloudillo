// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

import { Panel } from '../Panel/index.js'
import type { ColorVariant } from '../types.js'
import { createComponent, mergeClasses } from '../utils.js'

export interface ChatBubbleProps extends React.HTMLAttributes<HTMLDivElement> {
	/** `end` = own message (right in LTR), `start` = someone else's */
	side: 'start' | 'end'
	/** Defaults to `primary` on `end`, `secondary` on `start` */
	color?: ColorVariant
	/** Reserve a leading column (2rem) beside the bubble, e.g. for the sender avatar. */
	gutter?: boolean
	/** Content of the leading column; ignored without `gutter`. */
	leading?: React.ReactNode
}

/** A chat message bubble. Ref and rest props land on the outer, aligned element. */
export const ChatBubble = createComponent<HTMLDivElement, ChatBubbleProps>(
	'ChatBubble',
	({ side, color, gutter, leading, className, children, ...props }, ref) => (
		<div
			ref={ref}
			className={mergeClasses('c-chat-bubble', side, gutter && 'has-gutter', className)}
			{...props}
		>
			{gutter && <div className="c-chat-bubble-gutter">{leading}</div>}
			<Panel
				color={color ?? (side === 'end' ? 'primary' : 'secondary')}
				padding={2}
				className="px-3"
			>
				{children}
			</Panel>
		</div>
	)
)

// vim: ts=4
