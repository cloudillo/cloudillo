// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** `ContextAvatar`: the notification count and the activity dot show together. */

import { render, screen } from '@testing-library/react'
import * as React from 'react'

import { ContextAvatar } from '../ui/ContextChip.js'

it('renders both the count and the dot', () => {
	render(<ContextAvatar idTag="c.tld" type="community" count={2} unread />)
	expect(screen.getByLabelText('{{count}} community notifications').textContent).toBe('2')
	expect(screen.getByLabelText('New content')).toBeTruthy()
})

it('renders neither while pending', () => {
	render(<ContextAvatar idTag="c.tld" type="community" count={2} unread pending />)
	expect(screen.queryByLabelText('New content')).toBeNull()
	expect(screen.queryByText('2')).toBeNull()
})

// vim: ts=4
