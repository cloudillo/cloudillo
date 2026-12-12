// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * useSettingsDetails: null outside the settings layout, registers while mounted, and returns
 * the layout's target; two pages count separately.
 */

import { jest } from '@jest/globals'
import { render } from '@testing-library/react'
import * as React from 'react'

import { SettingsDetailsContext, useSettingsDetails } from '../settings/details-slot.js'

let seen: HTMLElement | null | undefined
function Consumer() {
	seen = useSettingsDetails()
	return null
}

/** Ref count built as in `Settings` */
function Counted({
	children,
	onCount
}: {
	children: React.ReactNode
	onCount: (n: number) => void
}) {
	const [users, setUsers] = React.useState(0)
	const register = React.useCallback(() => {
		setUsers((n) => n + 1)
		return () => setUsers((n) => n - 1)
	}, [])
	React.useEffect(() => onCount(users), [users, onCount])
	const value = React.useMemo(() => ({ target: null, register }), [register])
	return (
		<SettingsDetailsContext.Provider value={value}>{children}</SettingsDetailsContext.Provider>
	)
}

describe('useSettingsDetails', () => {
	it('returns null outside a provider', () => {
		render(<Consumer />)
		expect(seen).toBeNull()
	})

	it('registers while mounted and returns the target', () => {
		const target = document.createElement('div')
		const unregister = jest.fn()
		const register = jest.fn(() => unregister)
		const { unmount } = render(
			<SettingsDetailsContext.Provider value={{ target, register }}>
				<Consumer />
			</SettingsDetailsContext.Provider>
		)
		expect(seen).toBe(target)
		expect(register).toHaveBeenCalledTimes(1)
		expect(unregister).not.toHaveBeenCalled()
		unmount()
		expect(unregister).toHaveBeenCalledTimes(1)
	})

	it('counts each consumer', () => {
		const onCount = jest.fn()
		const { rerender } = render(
			<Counted onCount={onCount}>
				<Consumer />
				<Consumer />
			</Counted>
		)
		expect(onCount).toHaveBeenLastCalledWith(2)
		rerender(
			<Counted onCount={onCount}>
				<Consumer />
			</Counted>
		)
		expect(onCount).toHaveBeenLastCalledWith(1)
	})
})

// vim: ts=4
