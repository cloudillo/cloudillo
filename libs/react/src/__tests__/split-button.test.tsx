// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { jest } from '@jest/globals'
import { fireEvent, render, screen } from '@testing-library/react'
import * as React from 'react'

import { MenuItem } from '../components/Menu/index.js'
import { SplitButton } from '../components/SplitButton/index.js'

function setup(props: Partial<React.ComponentProps<typeof SplitButton>> = {}) {
	const onClick = jest.fn()
	const onDecline = jest.fn()
	render(
		<SplitButton label="Accept" immediate onClick={onClick} menuLabel="More options" {...props}>
			<MenuItem label="Decline" onClick={onDecline} />
		</SplitButton>
	)
	return {
		onClick,
		onDecline,
		primary: screen.getByRole('button', { name: 'Accept' }),
		caret: screen.getByRole('button', { name: 'More options' })
	}
}

describe('SplitButton', () => {
	it('groups both halves and fires the primary action', () => {
		const { onClick, primary } = setup()
		expect(screen.getByRole('group', { name: 'Accept' })).toBeTruthy()
		fireEvent.click(primary)
		expect(onClick).toHaveBeenCalledTimes(1)
	})

	it('opens the menu from the caret and runs the item', async () => {
		const { onDecline, caret } = setup()
		expect(caret.getAttribute('aria-haspopup')).toBe('menu')
		fireEvent.click(caret)
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Decline' }))
		expect(onDecline).toHaveBeenCalledTimes(1)
	})

	it('disabled disables both halves', () => {
		const { primary, caret } = setup({ disabled: true })
		expect((primary as HTMLButtonElement).disabled).toBe(true)
		expect((caret as HTMLButtonElement).disabled).toBe(true)
	})

	it('primaryDisabled leaves the caret usable', () => {
		const { primary, caret } = setup({ primaryDisabled: true })
		expect((primary as HTMLButtonElement).disabled).toBe(true)
		expect((caret as HTMLButtonElement).disabled).toBe(false)
	})

	it('names an icon-only primary by aria-label, with no native title on top of the tooltip', () => {
		render(
			<SplitButton aria-label="Present" menuLabel="More">
				<MenuItem label="x" />
			</SplitButton>
		)
		expect(screen.getByRole('button', { name: 'Present' }).getAttribute('title')).toBeNull()
		expect(screen.getByRole('button', { name: 'More' }).getAttribute('title')).toBeNull()
	})

	it('disabledReason alone does not block the primary', () => {
		const { primary, onClick } = setup({ disabledReason: 'Not now' })
		expect(primary.getAttribute('aria-disabled')).toBeNull()
		fireEvent.click(primary)
		expect(onClick).toHaveBeenCalledTimes(1)
	})

	it('disabledReason on the primary leaves the caret usable', async () => {
		const { primary, caret, onDecline } = setup({
			primaryDisabled: true,
			disabledReason: 'Not now'
		})
		expect(primary.getAttribute('aria-disabled')).toBe('true')
		expect(caret.getAttribute('aria-disabled')).toBeNull()
		fireEvent.click(caret)
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Decline' }))
		expect(onDecline).toHaveBeenCalledTimes(1)
	})

	it('loading disables the caret', () => {
		const { caret } = setup({ loading: true })
		expect((caret as HTMLButtonElement).disabled).toBe(true)
	})
})

// vim: ts=4
