// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** FilterBar's "Show originals": its chip, Clear, and its absence without `onShowKept`. */

import { jest } from '@jest/globals'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import * as React from 'react'

import { mockCloudilloReact, mockI18n, mockRealCore } from './helpers/mocks.js'

await mockRealCore()
await mockCloudilloReact({ useIsMobile: () => false })
mockI18n(true)

const clearAll = jest.fn()
const filtersModule = await import('../apps/files/hooks/useFilesFilters.js')
jest.unstable_mockModule('../apps/files/hooks/useFilesFilters.js', () => ({
	...filtersModule,
	useFilesFilters: () => {
		const filters = filtersModule.parseFilesFilters(new URLSearchParams())
		return {
			filters,
			effectiveScope: filtersModule.resolveScope(filters),
			finderActive: false,
			activeCount: 0,
			setFilter: jest.fn(),
			setScope: jest.fn(),
			clearAll,
			toListQuery: jest.fn()
		}
	}
}))
jest.unstable_mockModule('../ui/TagFilter.js', () => ({ TagFilter: () => null }))

const { FilterBar } = await import('../apps/files/components/FilterBar.js')

beforeEach(() => {
	clearAll.mockClear()
})

describe('FilterBar originals', () => {
	it('shows the Originals chip, whose removal turns it off', () => {
		const onShowKept = jest.fn()
		render(<FilterBar roomName="Room" showKept onShowKept={onShowKept} />)
		fireEvent.click(screen.getByRole('button', { name: 'Remove Originals filter' }))
		expect(onShowKept).toHaveBeenCalledWith(false)
	})

	// Buttons fire after their press animation
	it('Clear turns originals off and clears the URL filters', async () => {
		const onShowKept = jest.fn()
		render(<FilterBar roomName="Room" showKept onShowKept={onShowKept} />)
		fireEvent.click(screen.getByRole('button', { name: 'Clear' }))
		await waitFor(() => expect(clearAll).toHaveBeenCalled())
		expect(onShowKept).toHaveBeenCalledWith(false)
	})

	it('offers "Show originals" only with onShowKept', async () => {
		const { unmount } = render(<FilterBar roomName="Room" onShowKept={jest.fn()} />)
		fireEvent.click(screen.getByRole('button', { name: 'More filters' }))
		expect(await screen.findByText('Show originals')).toBeTruthy()
		unmount()

		render(<FilterBar roomName="Room" />)
		fireEvent.click(screen.getByRole('button', { name: 'More filters' }))
		// Its other entries open, this one never comes
		await screen.findByText('Owner')
		expect(screen.queryByText('Show originals')).toBeNull()
	})
})

// vim: ts=4
