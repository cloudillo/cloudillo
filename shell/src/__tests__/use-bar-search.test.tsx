// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { jest } from '@jest/globals'
import { act, renderHook } from '@testing-library/react'

import { useBarSearch } from '../ui/use-bar-search.js'

type Props = { q?: string; resetKey?: unknown }

function setup(initial: Props) {
	const onSearch = jest.fn<(q: string | null) => void>()
	const hook = renderHook(({ q, resetKey }: Props) => useBarSearch(q, onSearch, resetKey), {
		initialProps: initial
	})
	return { onSearch, ...hook }
}

beforeEach(() => {
	jest.useFakeTimers()
})
afterEach(() => {
	jest.useRealTimers()
})

describe('useBarSearch', () => {
	it('debounces typing into one onSearch call', () => {
		const { result, onSearch } = setup({})
		act(() => result.current.setText('he'))
		act(() => result.current.setText('hello'))
		act(() => jest.advanceTimersByTime(299))
		expect(onSearch).not.toHaveBeenCalled()
		act(() => jest.advanceTimersByTime(1))
		expect(onSearch).toHaveBeenCalledTimes(1)
		expect(onSearch).toHaveBeenCalledWith('hello')
	})

	it('sends null for an emptied box', () => {
		const { result, onSearch } = setup({ q: 'x' })
		act(() => result.current.setText(''))
		act(() => jest.advanceTimersByTime(300))
		expect(onSearch).toHaveBeenCalledWith(null)
	})

	it('clear() searches null at once', () => {
		const { result, onSearch } = setup({ q: 'x' })
		act(() => result.current.clear())
		expect(onSearch).toHaveBeenCalledWith(null)
		expect(result.current.text).toBe('')
	})

	it('follows a new q', () => {
		const { result, rerender } = setup({ q: 'a' })
		rerender({ q: 'b' })
		expect(result.current.text).toBe('b')
	})

	it('a resetKey change resets the text and drops the pending search', () => {
		const { result, rerender, onSearch } = setup({ q: 'a', resetKey: 1 })
		act(() => result.current.setText('abc'))
		rerender({ q: 'a', resetKey: 2 })
		expect(result.current.text).toBe('a')
		act(() => jest.advanceTimersByTime(1000))
		expect(onSearch).not.toHaveBeenCalled()
	})

	it('keeps a keystroke typed while its own q echo lands', () => {
		const { result, rerender, onSearch } = setup({})
		act(() => result.current.setText('ab'))
		act(() => jest.advanceTimersByTime(300))
		expect(onSearch).toHaveBeenCalledWith('ab')
		act(() => result.current.setText('abc'))
		rerender({ q: 'ab' })
		expect(result.current.text).toBe('abc')
	})

	it('Escape clears the text', () => {
		const { result, onSearch } = setup({ q: 'x' })
		const evt = { key: 'Escape', preventDefault: jest.fn(), currentTarget: { blur: jest.fn() } }
		act(() => result.current.inputProps.onFocus())
		act(() => result.current.inputProps.onKeyDown(evt as never))
		expect(result.current.text).toBe('')
		expect(onSearch).toHaveBeenCalledWith(null)
		expect(result.current.open).toBe(true)
	})

	it('Escape on an empty box closes it', () => {
		const { result } = setup({})
		const blur = jest.fn()
		const evt = { key: 'Escape', preventDefault: jest.fn(), currentTarget: { blur } }
		act(() => result.current.inputProps.onFocus())
		expect(result.current.open).toBe(true)
		act(() => result.current.inputProps.onKeyDown(evt as never))
		expect(result.current.open).toBe(false)
		expect(blur).toHaveBeenCalled()
	})
})

// vim: ts=4
