// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// In-cell editor: a plain <textarea> (native IME) rendered into the slot
// `<Grid>` positions over the edited cell or merge. The buffer is owned by the parent so the
// formula bar can edit the same text; this only grows with the content and maps the keys.

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { useFormulaHints } from '../ui/FormulaHints'

/** Where the selection moves after a commit */
export type CommitMove = 'down' | 'up' | 'right' | 'left' | 'none'

/** Row and column step of each move */
export const COMMIT_MOVES: Record<CommitMove, [number, number]> = {
	down: [1, 0],
	up: [-1, 0],
	right: [0, 1],
	left: [0, -1],
	none: [0, 0]
}

export interface EditorProps {
	text: string
	/** Inline parse error of the last rejected commit */
	error?: string
	/** Focus and place the caret after the parent changed the text (reference pointing); a new object each time */
	focusAt?: { caret: number }
	/** Text or caret changed by the user */
	onChange(text: string, caret: number): void
	onCommit(move: CommitMove): void
	onCancel(): void
	/** Focus moved into the textarea (the formula bar hands the buffer back) */
	onFocus?(): void
	autoFocus?: boolean
	/** Caret in `text` while this input holds the edit; undefined turns the formula hints off */
	caret?: number
	/** Whether a typed word is a defined name: it then gets no function suggestions */
	isName?(word: string): boolean
}

/** Shared by the editor and the formula bar: Enter/Tab commit, Esc cancels, Alt+Enter newline */
export function editKeys(
	e: React.KeyboardEvent<HTMLTextAreaElement | HTMLInputElement>,
	props: Pick<EditorProps, 'onChange' | 'onCommit' | 'onCancel'>
): void {
	if (e.nativeEvent.isComposing) return
	const el = e.currentTarget
	if (e.key === 'Enter' && e.altKey) {
		e.preventDefault()
		el.setRangeText('\n', el.selectionStart ?? 0, el.selectionEnd ?? 0, 'end')
		props.onChange(el.value, el.selectionStart ?? el.value.length)
	} else if (e.key === 'Enter') {
		e.preventDefault()
		props.onCommit(e.shiftKey ? 'up' : 'down')
	} else if (e.key === 'Tab') {
		e.preventDefault()
		props.onCommit(e.shiftKey ? 'left' : 'right')
	} else if (e.key === 'Escape') {
		e.preventDefault()
		props.onCancel()
	}
}

export function Editor(props: EditorProps) {
	const { text, error, focusAt, onChange, onFocus, autoFocus, caret, isName } = props
	const { t } = useTranslation()
	const ref = React.useRef<HTMLTextAreaElement>(null)
	const hints = useFormulaHints(ref, text, caret, onChange, isName)

	// grow with the content; the slot's size (the cell) is the minimum via min-width/height
	React.useLayoutEffect(() => {
		const ta = ref.current
		if (!ta) return
		ta.style.width = '0px'
		ta.style.height = '0px'
		ta.style.width = `${ta.scrollWidth + 4}px`
		ta.style.height = `${ta.scrollHeight}px`
	}, [text])

	React.useLayoutEffect(() => {
		const ta = ref.current
		if (!ta || !focusAt) return
		ta.focus({ preventScroll: true })
		ta.setSelectionRange(focusAt.caret, focusAt.caret)
	}, [focusAt])

	React.useEffect(() => {
		if (!autoFocus) return
		const ta = ref.current
		ta?.focus({ preventScroll: true })
		ta?.setSelectionRange(ta.value.length, ta.value.length)
	}, [autoFocus])

	const changed = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
		const ta = e.currentTarget
		onChange(ta.value, ta.selectionStart ?? ta.value.length)
	}

	return (
		<>
			<textarea
				ref={ref}
				value={text}
				spellCheck={false}
				{...hints.inputProps}
				aria-label={t('Cell editor')}
				aria-invalid={error ? true : undefined}
				aria-describedby={
					error ? 'calcillo-editor-error' : hints.inputProps['aria-describedby']
				}
				onChange={changed}
				onSelect={changed}
				onFocus={onFocus}
				onKeyDown={(e) => {
					if (!hints.onKeyDown(e)) editKeys(e, props)
				}}
				style={{
					position: 'absolute',
					left: 0,
					top: 0,
					minWidth: '100%',
					minHeight: '100%',
					boxSizing: 'border-box',
					margin: 0,
					padding: '1px 3px',
					border: '2px solid var(--col-primary)',
					outline: 'none',
					resize: 'none',
					overflow: 'hidden',
					whiteSpace: 'pre',
					font: 'inherit',
					lineHeight: 1.3,
					color: 'var(--col-on)',
					background: 'var(--col-bg)'
				}}
			/>
			{!error && hints.popup}
			{error && (
				<div
					id="calcillo-editor-error"
					role="alert"
					style={{
						position: 'absolute',
						left: 0,
						top: '100%',
						marginTop: 2,
						padding: '2px 6px',
						whiteSpace: 'nowrap',
						font: 'initial',
						fontSize: '0.8rem',
						color: 'var(--col-on-error, #fff)',
						background: 'var(--col-error, #c62828)'
					}}
				>
					{error}
				</div>
			)}
		</>
	)
}

// vim: ts=4
