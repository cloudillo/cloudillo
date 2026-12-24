// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Named ranges side panel: list, add from selection, rename, edit range, delete, jump to.

import { Button, IcCopyLink, IcRename, useDialog } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { readNames } from '../crdt/doc'
import { addName, deleteName, renameName, updateNameRange } from '../crdt/mutations'
import { formatNav } from '../embed/nav'
import { type SheetRange, toIdRange } from '../grid/sheet-range'
import type { NameId, SheetId } from '../model/ids'
import type { NamedRange } from '../model/records'
import type { SheetSession } from '../session/session'
import { userStep } from '../session/user-step'
import { escapeMarkdown } from './markdown'
import { checkName, nameErrorText, nameRange, nameRangeText, parseRangeText } from './names'
import { RangeRow, RuleButtons } from './rule-panel'
import { SidePanel } from './SidePanel'

export interface NamedRangesPanelProps {
	session: SheetSession
	/** Active sheet: sheet-less range text is read on it */
	sheetId: SheetId
	readOnly?: boolean
	/** Current selection (`openEnds`), or null when there is none */
	getSelection(): SheetRange | null
	/** Activate the sheet and select the range */
	onJump(r: SheetRange): void
	/** Copies the embed link of a nav; without it there is no copy button */
	onCopyLink?(nav: string): void
	onClose(): void
}

export function NamedRangesPanel({
	session,
	sheetId,
	readOnly,
	getSelection,
	onJump,
	onCopyLink,
	onClose
}: NamedRangesPanelProps) {
	const { t } = useTranslation()
	const dialog = useDialog()
	const [, rerender] = React.useReducer((n: number) => n + 1, 0)
	const { yDoc } = session
	// access may be lost while a dialog is open
	const readOnlyRef = React.useRef(readOnly)
	readOnlyRef.current = readOnly

	// name edits and row/col structure both change what is listed
	React.useEffect(() => session.subscribe(rerender), [session])

	const names = Array.from(readNames(yDoc))
	names.sort((a, b) => a[1].name.localeCompare(b[1].name))

	const fail = (title: string, msg: string) => void dialog.tell(title, msg)

	/** Validated name typed by the user, or undefined (cancelled / error shown) */
	const askName = async (title: string, current = '', exceptId?: NameId) => {
		const name = (await dialog.askText(title, t('Name'), { defaultValue: current }))?.trim()
		if (!name || name === current || readOnlyRef.current) return undefined
		const err = checkName(yDoc, name, exceptId)
		if (err) {
			fail(title, nameErrorText(t, err))
			return undefined
		}
		return name
	}

	const add = async () => {
		const title = t('New named range')
		const sel = getSelection()
		const range = sel && toIdRange(session, sel)
		if (!range) return fail(title, t('Select a range first'))
		const name = await askName(title)
		if (!name) return
		userStep(session, range.sheet, null, () => addName(yDoc, name, range))
	}

	const rename = async (id: NameId, nr: NamedRange) => {
		const name = await askName(t('Rename range'), nr.name, id)
		if (!name) return
		userStep(session, nr.sheetId, null, () => renameName(yDoc, id, name))
	}

	const editRange = async (id: NameId, nr: NamedRange) => {
		const title = t('Edit range')
		const current = nameRangeText(session, nr) ?? ''
		const text = await dialog.askText(title, t('Range, e.g. Sheet1!A1:B10'), {
			defaultValue: current
		})
		if (!text || text === current || readOnlyRef.current) return
		const parsed = parseRangeText(session, text, sheetId)
		const range = parsed && toIdRange(session, parsed)
		if (!range) return fail(title, t('Not a valid range'))
		userStep(session, range.sheet, null, () => updateNameRange(yDoc, id, range))
	}

	const remove = async (id: NameId, nr: NamedRange) => {
		const ok = await dialog.confirm(
			t('Delete range'),
			t(
				'Delete named range “{{name}}”? Formulas using it will show #REF!, and embeds using it will show “View missing”.',
				{ name: escapeMarkdown(nr.name) }
			),
			{ color: 'error', confirmLabel: t('Delete') }
		)
		if (!ok || readOnlyRef.current) return
		userStep(session, nr.sheetId, null, () => deleteName(yDoc, id))
	}

	return (
		<SidePanel
			width="16rem"
			title={t('Named ranges')}
			addLabel={t('Name selection…')}
			onAdd={readOnly ? undefined : () => void add()}
			onClose={onClose}
		>
			{names.length === 0 && (
				<p className="text-muted">
					{t('No named ranges yet. Select cells and use “Name selection…”.')}
				</p>
			)}
			{names.map(([id, nr]) => {
				const target = nameRange(session, nr)
				return (
					<div key={id} className="c-hbox g-1">
						<RangeRow
							title={nr.name}
							sub={nameRangeText(session, nr) ?? t('Broken reference')}
							broken={!target}
							onJump={target ? () => onJump(target) : undefined}
						/>
						{onCopyLink && (
							<Button
								variant="link"
								// a later clipboard write is no longer part of the click
								immediate
								icon={<IcCopyLink />}
								title={t('Copy embed link')}
								aria-label={`${nr.name}: ${t('Copy embed link')}`}
								onClick={() => onCopyLink(formatNav({ nameId: id }))}
							/>
						)}
						{!readOnly && (
							<>
								<Button
									variant="link"
									icon={<IcRename />}
									title={t('Rename')}
									aria-label={`${nr.name}: ${t('Rename')}`}
									onClick={() => void rename(id, nr)}
								/>
								<RuleButtons
									name={nr.name}
									editTitle={t('Edit range')}
									onEdit={() => void editRange(id, nr)}
									onDelete={() => void remove(id, nr)}
								/>
							</>
						)}
					</div>
				)
			})}
		</SidePanel>
	)
}

// vim: ts=4
