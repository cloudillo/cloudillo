// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Function autocomplete and argument hints for a formula input (the in-cell editor and the
// formula bar); the scanning lives in `hints.ts`.

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { callAt, nameToken, signatureParts, suggest } from './hints'

type InputEl = HTMLTextAreaElement | HTMLInputElement

export interface FormulaHints {
	/** Handles the key when the suggestion list owns it; true → skip the input's own keys */
	onKeyDown(e: React.KeyboardEvent<InputEl>): boolean
	/** Ties the popup to the input, a textbox: a `<textarea>` may not have the role `combobox` */
	inputProps: React.TextareaHTMLAttributes<HTMLTextAreaElement>
	/** The list or the signature line, absolutely placed under the input's box */
	popup: React.ReactNode
}

/**
 * `caret` undefined (the input is not the one editing) turns the hints off. A word that `isName` knows
 * as a defined name gets no suggestions, so Enter commits it instead of making it a function
 */
export function useFormulaHints(
	ref: React.RefObject<InputEl | null>,
	text: string,
	caret: number | undefined,
	onChange: (text: string, caret: number) => void,
	isName?: (word: string) => boolean
): FormulaHints {
	const { t } = useTranslation()
	const id = React.useId()
	const token = caret === undefined ? null : nameToken(text, caret)
	const list = token && !isName?.(token.prefix) ? suggest(token.prefix) : []
	const [active, setActive] = React.useState(0)
	/** Token start Esc closed the list at; typing on in the same word keeps it closed */
	const [closedAt, setClosedAt] = React.useState<number | null>(null)
	// a new list starts at the top (reset during render, like closedAt below)
	const key = list.join()
	const [listKey, setListKey] = React.useState(key)
	if (listKey !== key) {
		setListKey(key)
		setActive(0)
	}
	if (closedAt !== null && token?.start !== closedAt) setClosedAt(null)
	const open = !!token && list.length > 0 && closedAt !== token.start
	const call = !open && caret !== undefined ? callAt(text, caret) : null
	const sig = call ? signatureParts(call.name, t('value')) : []

	const insert = (el: InputEl | null, name: string) => {
		if (!el || !token || caret === undefined) return
		el.setRangeText(`${name}(`, token.start, caret, 'end')
		onChange(el.value, el.selectionStart ?? el.value.length)
	}

	const onKeyDown = (e: React.KeyboardEvent<InputEl>) => {
		if (!open || e.nativeEvent.isComposing) return false
		const n = list.length
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : n - 1)) % n)
		} else if ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'Enter' && !e.altKey)) {
			const name = list[active]
			if (name) insert(e.currentTarget, name)
		} else if (e.key === 'Escape') {
			setClosedAt(token.start)
		} else return false
		e.preventDefault()
		return true
	}

	const optId = (i: number) => `${id}-opt-${i}`
	const inputProps: FormulaHints['inputProps'] = {
		'aria-autocomplete': 'list',
		'aria-haspopup': 'listbox',
		...(open
			? { 'aria-controls': `${id}-list`, 'aria-activedescendant': optId(active) }
			: sig.length
				? { 'aria-describedby': `${id}-sig` }
				: {})
	}

	const popup = open ? (
		<div
			id={`${id}-list`}
			role="listbox"
			className="calcillo-hints"
			aria-label={t('Functions')}
		>
			{list.map((name, i) => (
				<div
					key={name}
					id={optId(i)}
					role="option"
					tabIndex={-1}
					aria-selected={i === active}
					className="calcillo-hint"
					// keep the focus (and caret) in the input
					onMouseDown={(e) => {
						e.preventDefault()
						insert(ref.current, name)
					}}
				>
					{name}
				</div>
			))}
		</div>
	) : call ? (
		<div id={`${id}-sig`} className="calcillo-hints calcillo-signature">
			{call.name}(
			{sig.map((p, i) => (
				<React.Fragment key={p}>
					{i > 0 && ', '}
					{i === call.arg && p !== '…' ? <b>{p}</b> : p}
				</React.Fragment>
			))}
			)
		</div>
	) : null

	return { onKeyDown, inputProps, popup }
}

// vim: ts=4
