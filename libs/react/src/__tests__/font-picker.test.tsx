// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { jest } from '@jest/globals'
import { act, fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'

import { FontPicker } from '../components/FontPicker/index.js'
import { Popover } from '../components/Popover/index.js'
import { trustedClick } from './helpers.js'

describe('FontPicker', () => {
	it('picks a font inside a Popover without closing it', () => {
		const onChange = jest.fn()
		render(
			<Popover trigger={<button type="button">Open</button>}>
				<FontPicker aria-label="Font" value="Roboto" onChange={onChange} />
			</Popover>
		)
		fireEvent.click(screen.getByText('Open'))
		fireEvent.click(screen.getByLabelText('Font'))
		const surface = screen.getByRole('dialog')
		const option = screen.getAllByRole('option')[0]
		expect(surface.contains(option)).toBe(true)

		act(() => trustedClick(option))
		expect(onChange).toHaveBeenCalledTimes(1)
		expect(screen.getByRole('dialog')).toBe(surface)
		expect(screen.queryByRole('listbox')).toBeNull()
	})
})

// vim: ts=4
