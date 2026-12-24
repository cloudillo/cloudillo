// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Formula bar: name box (A1 of the selection; type a name or A1 range + Enter to jump) and a second input on the in-cell editor's buffer.
// Focusing the input starts an edit of the active cell (or takes the running one over).

import { Input, TextArea, useToast } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { type CommitMove, editKeys } from '../grid/Editor'
import { useFormulaHints } from './FormulaHints'

export interface FormulaBarProps {
	/** `B3` or `A1:C4` */
	nameBox: string
	/** The edit buffer while editing, else the active cell's `session.formulaText` */
	text: string
	readOnly?: boolean
	/** Focus and place the caret after the parent changed the text; a new object each time */
	focusAt?: { caret: number }
	/** The input got focus: start editing or take the buffer over from the cell editor */
	onFocus(): void
	onChange(text: string, caret: number): void
	onCommit(move: CommitMove): void
	onCancel(): void
	/** Name box committed: select the named range or A1 range; false when it resolves to nothing */
	onNameBox?(text: string): boolean
	/** Caret in `text` while the bar holds the edit; undefined turns the formula hints off */
	caret?: number
	/** Whether a typed word is a defined name: it then gets no function suggestions */
	isName?(word: string): boolean
}

export function FormulaBar(props: FormulaBarProps) {
	const { t } = useTranslation()
	const toast = useToast()
	const { nameBox, text, readOnly, focusAt, onFocus, onChange } = props
	const ref = React.useRef<HTMLTextAreaElement>(null)
	const hints = useFormulaHints(ref, text, props.caret, onChange, props.isName)
	// typed name-box text while focused; null shows the selection
	const [draft, setDraft] = React.useState<string | null>(null)
	const [bad, setBad] = React.useState(false)

	React.useLayoutEffect(() => {
		const ta = ref.current
		if (!ta || !focusAt) return
		ta.focus({ preventScroll: true })
		ta.setSelectionRange(focusAt.caret, focusAt.caret)
	}, [focusAt])

	const changed = (e: React.SyntheticEvent<HTMLTextAreaElement>) => {
		if (document.activeElement !== e.currentTarget) return
		const ta = e.currentTarget
		onChange(ta.value, ta.selectionStart ?? ta.value.length)
	}

	return (
		<div className="c-hbox g-1 p-1 calcillo-formula-bar">
			<Input
				size="sm"
				aria-label={t('Name box')}
				value={draft ?? nameBox}
				readOnly={!props.onNameBox}
				aria-invalid={bad || undefined}
				onFocus={(e) => e.currentTarget.select()}
				onChange={(e) => {
					setDraft(e.currentTarget.value)
					setBad(false)
				}}
				onBlur={() => {
					setDraft(null)
					setBad(false)
				}}
				onKeyDown={(e) => {
					if (e.key === 'Escape') {
						setDraft(null)
						setBad(false)
						e.currentTarget.blur()
					} else if (e.key === 'Enter' && draft !== null) {
						e.preventDefault()
						if (props.onNameBox?.(draft)) e.currentTarget.blur()
						else {
							setBad(true)
							toast.warning(t('No such cell, range or name'))
						}
					}
				}}
				style={{ width: '7rem', flex: 'none' }}
			/>
			<div className="flex-fill calcillo-hints-anchor">
				<TextArea
					ref={ref}
					className="sm w-100"
					aria-label={t('Formula')}
					rows={1}
					spellCheck={false}
					value={text}
					readOnly={readOnly}
					{...hints.inputProps}
					onFocus={readOnly ? undefined : onFocus}
					onChange={changed}
					onSelect={changed}
					onKeyDown={(e) => {
						if (!hints.onKeyDown(e)) editKeys(e, props)
					}}
					style={{ resize: 'none', whiteSpace: 'pre', overflow: 'hidden' }}
				/>
				{hints.popup}
			</div>
		</div>
	)
}

// vim: ts=4
