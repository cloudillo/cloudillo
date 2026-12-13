// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

/**
 * A bar search box: local `text`, written to the URL `q` through `onSearch`, debounced.
 * Expanded while open (focused or opened by a button), or whenever `q` or `text` is set.
 * A change of `resetKey` (e.g. the browsed folder) drops a pending keystroke.
 * `inputProps` wires a `<SearchInput>`: Escape clears the text, then closes the box.
 */
export function useBarSearch(
	q: string | undefined,
	onSearch: (q: string | null) => void,
	resetKey?: unknown
) {
	const [text, setText] = React.useState(q ?? '')
	const [open, setOpen] = React.useState(false)
	// A ref, so a parent re-render (new `onSearch` identity) does not restart the timer
	const onSearchRef = React.useRef(onSearch)
	onSearchRef.current = onSearch
	// The value last sent to `onSearch` (undefined: none pending), so its echo back
	// through `q` doesn't overwrite what was typed meanwhile
	const sentRef = React.useRef<string | null | undefined>(undefined)
	const send = React.useCallback((v: string | null) => {
		sentRef.current = v
		onSearchRef.current(v)
	}, [])

	React.useEffect(() => {
		sentRef.current = undefined
		setText(q ?? '')
	}, [resetKey])
	React.useEffect(() => {
		const echo = sentRef.current !== undefined && (q || null) === sentRef.current
		sentRef.current = undefined
		if (!echo) setText(q ?? '')
	}, [q])
	React.useEffect(() => {
		if (text === (q ?? '')) return
		const timer = setTimeout(() => send(text || null), 300)
		return () => clearTimeout(timer)
	}, [text, q, send])

	const clear = React.useCallback(() => {
		setText('')
		send(null)
	}, [send])

	const inputProps = {
		value: text,
		onChange: (evt: React.ChangeEvent<HTMLInputElement>) => setText(evt.target.value),
		onKeyDown: (evt: React.KeyboardEvent<HTMLInputElement>) => {
			if (evt.key !== 'Escape') return
			evt.preventDefault()
			if (text) {
				clear()
				return
			}
			setOpen(false)
			evt.currentTarget.blur()
		},
		onFocus: () => setOpen(true),
		onBlur: () => {
			if (!text) setOpen(false)
		}
	}

	return { text, setText, open, setOpen, expanded: open || !!q || !!text, clear, inputProps }
}

// vim: ts=4
