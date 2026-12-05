// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { render } from '@testing-library/react'
import * as React from 'react'

import { ChatBubble } from '../components/ChatBubble/ChatBubble.js'

const avatar = <span className="test-avatar">A</span>

describe('ChatBubble gutter', () => {
	it('renders leading content in the gutter cell', () => {
		const { container } = render(
			<ChatBubble side="start" gutter leading={avatar}>
				Hi
			</ChatBubble>
		)
		const cell = container.querySelector('.c-chat-bubble.has-gutter > .c-chat-bubble-gutter')
		expect(cell?.querySelector('.test-avatar')).not.toBeNull()
	})

	it('keeps an empty gutter cell without leading', () => {
		const { container } = render(
			<ChatBubble side="start" gutter>
				Hi
			</ChatBubble>
		)
		const cell = container.querySelector('.c-chat-bubble.has-gutter > .c-chat-bubble-gutter')
		expect(cell).not.toBeNull()
		expect(cell?.childNodes.length).toBe(0)
	})

	it('ignores leading without gutter', () => {
		const { container } = render(
			<ChatBubble side="start" leading={avatar}>
				Hi
			</ChatBubble>
		)
		expect(container.querySelector('.has-gutter')).toBeNull()
		expect(container.querySelector('.c-chat-bubble-gutter')).toBeNull()
		expect(container.querySelector('.test-avatar')).toBeNull()
	})
})

// vim: ts=4
