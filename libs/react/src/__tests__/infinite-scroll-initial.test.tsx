// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { jest } from '@jest/globals'
import * as React from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

import { type UseInfiniteScrollReturn, useInfiniteScroll } from '../hooks.js'

;(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true

describe('useInfiniteScroll initial', () => {
	it('seeds items/cursor from `initial` without fetching on mount', () => {
		const fetchPage = jest.fn(async () => ({ items: ['x'] }))
		const result = { current: undefined as unknown as UseInfiniteScrollReturn<string> }
		function Probe() {
			result.current = useInfiniteScroll<string>({
				fetchPage,
				initial: { items: ['a', 'b'], cursor: 'c1', hasMore: true }
			})
			return null
		}
		const root = createRoot(document.createElement('div'))
		act(() => {
			root.render(React.createElement(Probe))
		})

		expect(fetchPage).not.toHaveBeenCalled()
		expect(result.current.items).toEqual(['a', 'b'])
		expect(result.current.cursor).toBe('c1')
		expect(result.current.hasMore).toBe(true)
		expect(result.current.isPending).toBe(false)
		act(() => {
			root.unmount()
		})
	})
})
