// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Data validation side panel: rule list of the active sheet (or only the rules touching the
// selection), add/edit/delete. Formulas and limits are typed in A1 as if in the top-left cell of
// the first range. No order: a saved rule takes its cells away from the others.

import { Checkbox, Field, Input, N_, TextArea } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { getSheet, readValidations } from '../crdt/doc'
import { deleteValidation, setValidation } from '../crdt/mutations'
import type { SheetRange } from '../grid/sheet-range'
import type { RuleId, SheetId } from '../model/ids'
import type { SheetSession } from '../session/session'
import { rangeRank, rangesText } from './cond-format'
import {
	Choice,
	RangeRow,
	RuleButtons,
	RuleForm,
	RulePanel,
	touches,
	useRulePanel
} from './rule-panel'
import {
	ALERTS,
	blankDraft,
	draftOf,
	hasOperands,
	hasUpper,
	OPS,
	ruleOf,
	syncDraft,
	TYPES,
	type ValidationDraft
} from './validation'

export interface ValidationPanelProps {
	session: SheetSession
	/** Rules of this sheet are listed and edited */
	sheetId: SheetId
	readOnly?: boolean
	getSelection(): SheetRange | null
	/** Activate the sheet and select the range */
	onJump(r: SheetRange): void
	onClose(): void
}

const LIST_MODES: [ValidationDraft['listMode'], string][] = [
	['items', N_('Items typed here')],
	['range', N_('A range or formula')]
]

/** One-line summary of a rule in the list */
function summary(t: (k: string) => string, d: ValidationDraft): string {
	const type = t(TYPES.find(([k]) => k === d.type)?.[1] ?? d.type)
	if (d.type === 'list') {
		return `${type}: ${d.listMode === 'items' ? d.items.split('\n').join(', ') : d.source}`
	}
	if (d.type === 'custom') return `${type}: ${d.f}`
	const op = t(OPS.find(([k]) => k === d.op)?.[1] ?? d.op)
	return `${type} ${op} ${d.a}${hasUpper(d.op) ? ` – ${d.b}` : ''}`
}

export function ValidationPanel({
	session,
	sheetId,
	readOnly,
	getSelection,
	onJump,
	onClose
}: ValidationPanelProps) {
	const { t } = useTranslation()
	const { yDoc } = session
	const panel = useRulePanel({
		session,
		sheetId,
		readOnly,
		getSelection,
		syncDraft,
		ruleOf,
		write: (id, rule) => {
			setValidation(yDoc, sheetId, id, rule)
		},
		erase: (id) => deleteValidation(yDoc, sheetId, id),
		confirmText: t('Delete this data validation rule?')
	})
	const { draft, ctx, selRange, onlySel, edit, upd, remove } = panel
	const sheet = getSheet(yDoc, sheetId)
	const shown = (sheet ? readValidations(sheet) : []).filter(
		([, rule]) => !onlySel || !selRange || touches(ctx, rule.ranges, selRange)
	)

	const renderRule = ([key, rule]: (typeof shown)[number]) => {
		const id = key as RuleId
		const d = draftOf(rule, ctx, session.locale())
		const first = rule.ranges[0]
		const target = first && rangeRank(ctx, first)
		const title = d ? summary(t, d) : t('Unknown rule')
		const ranges = rangesText(ctx, rule.ranges)
		const name = `${title}, ${ranges}`
		return (
			<div key={id} className="c-hbox g-1">
				<RangeRow
					title={title}
					sub={ranges}
					onJump={target ? () => onJump({ sheetId, range: target }) : undefined}
				/>
				{!readOnly && (
					<RuleButtons
						name={name}
						onEdit={d ? () => edit({ ...d, id }) : undefined}
						onDelete={() => void remove(id)}
					/>
				)}
			</div>
		)
	}

	const form = draft && (
		<RuleForm panel={panel}>
			<Choice
				label={t('Rule type')}
				options={TYPES}
				value={draft.type}
				onChange={(type) => upd({ type })}
			/>
			{draft.type === 'list' && (
				<>
					<Choice
						label={t('List source')}
						options={LIST_MODES}
						value={draft.listMode}
						onChange={(listMode) => upd({ listMode })}
					/>
					{draft.listMode === 'items' ? (
						<TextArea
							aria-label={t('Items')}
							placeholder={t('One item per line')}
							rows={5}
							value={draft.items}
							onChange={(e) => upd({ items: e.target.value })}
						/>
					) : (
						<Input
							size="sm"
							aria-label={t('Range')}
							placeholder={t('=$D$1:$D$10, a name or a formula')}
							value={draft.source}
							onChange={(e) => upd({ source: e.target.value })}
						/>
					)}
				</>
			)}
			{draft.type === 'custom' && (
				<>
					<Input
						size="sm"
						aria-label={t('Formula')}
						placeholder={t('=A1>0, written for the first cell of the range')}
						value={draft.f}
						onChange={(e) => upd({ f: e.target.value })}
					/>
					<small className="text-muted">
						{t('Custom formulas are kept and exported, but input is not checked here.')}
					</small>
				</>
			)}
			{hasOperands(draft.type) && (
				<>
					<Choice
						label={t('Comparison')}
						options={OPS}
						value={draft.op}
						onChange={(op) => upd({ op })}
					/>
					<Field label={t('Value')} size="sm">
						<Input
							placeholder={t('Value or =formula')}
							value={draft.a}
							onChange={(e) => upd({ a: e.target.value })}
						/>
					</Field>
					{hasUpper(draft.op) && (
						<Field label={t('Upper value')} size="sm">
							<Input
								placeholder={t('Value or =formula')}
								value={draft.b}
								onChange={(e) => upd({ b: e.target.value })}
							/>
						</Field>
					)}
				</>
			)}
			<Checkbox
				label={t('Allow blank cells')}
				checked={draft.allowBlank}
				onChange={(e) => upd({ allowBlank: e.target.checked })}
			/>
			{draft.type === 'list' && (
				<Checkbox
					label={t('Show dropdown in the cell')}
					checked={draft.showDropdown}
					onChange={(e) => upd({ showDropdown: e.target.checked })}
				/>
			)}
			<Checkbox
				label={t('Reject or warn about invalid input')}
				checked={draft.alert}
				onChange={(e) => upd({ alert: e.target.checked })}
			/>
			{draft.alert && (
				<>
					<Choice
						label={t('Alert style')}
						options={ALERTS}
						value={draft.errorStyle}
						onChange={(errorStyle) => upd({ errorStyle })}
					/>
					<Input
						size="sm"
						aria-label={t('Alert title')}
						placeholder={t('Alert title')}
						value={draft.errorTitle}
						onChange={(e) => upd({ errorTitle: e.target.value })}
					/>
					<Input
						size="sm"
						aria-label={t('Alert message')}
						placeholder={t('Alert message')}
						value={draft.errorText}
						onChange={(e) => upd({ errorText: e.target.value })}
					/>
				</>
			)}
		</RuleForm>
	)

	return (
		<RulePanel
			panel={panel}
			title={t('Data validation')}
			readOnly={readOnly}
			blankDraft={blankDraft}
			form={form}
			empty={shown.length === 0 ? t('No data validation rules.') : undefined}
			onClose={onClose}
		>
			{shown.map(renderRule)}
		</RulePanel>
	)
}

// vim: ts=4
