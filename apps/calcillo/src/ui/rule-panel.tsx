// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Parts the side panels (conditional formats, validations, named ranges) share

import {
	Button,
	Checkbox,
	Field,
	IcDelete,
	IcEdit,
	Input,
	NativeSelect,
	useDialog
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { readCodecCtx } from '../crdt/doc'
import type { CodecCtx } from '../engine/codec'
import type { SheetRange } from '../grid/sheet-range'
import { formatRangeA1 } from '../model/a1'
import type { RuleId, SheetId } from '../model/ids'
import { type IdRange, intersectRanges, type RankRange } from '../model/range'
import type { SheetSession } from '../session/session'
import { userStep } from '../session/user-step'
import { rangeRank } from './cond-format'
import { SidePanel } from './SidePanel'

/** Whether any of a rule's `ranges` overlaps the selection */
export const touches = (ctx: CodecCtx, ranges: IdRange[], selRange: RankRange): boolean =>
	ranges.some((r) => {
		const rr = rangeRank(ctx, r)
		return !!rr && !!intersectRanges(rr, selRange)
	})

/** Title and sub line of a list row; activating it selects its range */
export function RangeRow({
	title,
	sub,
	broken,
	onJump
}: {
	title: React.ReactNode
	sub: React.ReactNode
	/** The sub line is an error */
	broken?: boolean
	/** Absent: there is no range to select */
	onJump?: () => void
}) {
	const { t } = useTranslation()
	const text = (
		<>
			<span className="text-truncate">{title}</span>
			<small className={broken ? 'text-error' : 'text-muted'}>{sub}</small>
		</>
	)
	if (!onJump) return <div className="flex-fill calcillo-range-row">{text}</div>
	return (
		<Button
			variant="link"
			className="flex-fill calcillo-range-row"
			immediate
			title={t('Select range')}
			onClick={onJump}
		>
			{text}
		</Button>
	)
}

/** A `<select>` over `[value, label key]` pairs */
export function Choice<T extends string>({
	label,
	options,
	value,
	onChange
}: {
	label: string
	options: [T, string][]
	value: T
	onChange(v: T): void
}) {
	const { t } = useTranslation()
	return (
		<NativeSelect
			size="sm"
			aria-label={label}
			value={value}
			onChange={(e) => onChange(e.target.value as T)}
		>
			{options.map(([k, l]) => (
				<option key={k} value={k}>
					{t(l)}
				</option>
			))}
		</NativeSelect>
	)
}

/** Edit and delete of a list row, named after its rule */
export function RuleButtons({
	name,
	editTitle,
	onEdit,
	onDelete
}: {
	name: string
	/** Translated; default "Edit" */
	editTitle?: string
	/** Absent: the rule cannot be edited */
	onEdit?: () => void
	onDelete(): void
}) {
	const { t } = useTranslation()
	const edit = editTitle ?? t('Edit')
	return (
		<>
			{onEdit && (
				<Button
					variant="link"
					icon={<IcEdit />}
					title={edit}
					aria-label={`${name}: ${edit}`}
					onClick={onEdit}
				/>
			)}
			<Button
				variant="link"
				icon={<IcDelete />}
				title={t('Delete')}
				aria-label={`${name}: ${t('Delete')}`}
				onClick={onDelete}
			/>
		</>
	)
}

/** What the drafts of both panels have */
interface RuleDraft {
	/** Absent: a new rule */
	id?: RuleId
	ranges: string
}

export interface RulePanelOptions<D, R> {
	session: SheetSession
	sheetId: SheetId
	readOnly?: boolean
	getSelection(): SheetRange | null
	/** Must be a stable function */
	syncDraft(d: D, now: CodecCtx): D
	ruleOf(
		d: D,
		session: SheetSession,
		sheetId: SheetId,
		ctx: CodecCtx
	): { rule: R } | { error: string }
	/** Store a rule; without an id a new one */
	write(id: RuleId | undefined, rule: R): void
	erase(id: RuleId): void
	/** Question asked before a rule is deleted */
	confirmText: string
}

/**
 * State of a rule panel: the form in progress (`draft`; null = the list shows), its error and the
 * selection filter. Re-renders the panel when the document changes.
 */
export function useRulePanel<D extends RuleDraft, R>({
	session,
	sheetId,
	readOnly,
	getSelection,
	syncDraft,
	ruleOf,
	write,
	erase,
	confirmText
}: RulePanelOptions<D, R>) {
	const { t } = useTranslation()
	const dialog = useDialog()
	const [, rerender] = React.useReducer((n: number) => n + 1, 0)
	const [draft, setDraft] = React.useState<D | null>(null)
	const [error, setError] = React.useState<string>()
	const [onlySel, setOnlySel] = React.useState(false)
	const { yDoc } = session
	// may change while the delete confirmation is open
	const readOnlyRef = React.useRef(readOnly)
	readOnlyRef.current = readOnly

	// rule edits and row/col structure both change what is listed; an open form follows its cells
	React.useEffect(
		() =>
			session.subscribe(() => {
				rerender()
				setDraft((d) => d && syncDraft(d, readCodecCtx(yDoc, sheetId)))
			}),
		[session, yDoc, sheetId, syncDraft]
	)
	// a form in progress belongs to the sheet it was opened on
	React.useEffect(() => {
		setDraft(null)
		setError(undefined)
	}, [sheetId])

	const sel = getSelection()
	const selRange = sel?.sheetId === sheetId ? sel.range : null

	const edit = (d: D) => {
		setError(undefined)
		setDraft(d)
	}
	const upd = (p: Partial<D>) => setDraft((d) => (d ? { ...d, ...p } : d))

	const save = () => {
		if (!draft || readOnly) return
		// the subscription is batched: a row change may not have reached the draft yet
		const now = readCodecCtx(yDoc, sheetId)
		const r = ruleOf(syncDraft(draft, now), session, sheetId, now)
		if ('error' in r) return setError(r.error)
		userStep(session, sheetId, null, () => write(draft.id, r.rule))
		setDraft(null)
	}

	const remove = async (id: RuleId) => {
		const ok = await dialog.confirm(t('Delete rule'), confirmText, {
			color: 'error',
			confirmLabel: t('Delete')
		})
		if (!ok || readOnlyRef.current) return
		userStep(session, sheetId, null, () => erase(id))
	}

	return {
		/** The form to show, if any */
		draft: readOnly ? null : draft,
		error,
		ctx: readCodecCtx(yDoc, sheetId),
		selRange,
		onlySel,
		setOnlySel,
		edit,
		upd,
		save,
		cancel: () => setDraft(null),
		remove
	}
}

type RulePanelState<D extends RuleDraft> = ReturnType<typeof useRulePanel<D, unknown>>

/** The form of `panel.draft`: `children` are the fields between its range and the buttons */
export function RuleForm<D extends RuleDraft>({
	panel,
	children
}: {
	panel: RulePanelState<D>
	children: React.ReactNode
}) {
	const { t } = useTranslation()
	const { draft, error } = panel
	if (!draft) return null
	return (
		<>
			<Field label={t('Applies to')} size="sm">
				<Input
					placeholder={t('Applies to, e.g. A1:B10, D1:D10')}
					value={draft.ranges}
					onChange={(e) => panel.upd({ ranges: e.target.value } as Partial<D>)}
				/>
			</Field>
			{children}
			{error && (
				<small className="text-error" role="alert">
					{t(error)}
				</small>
			)}
			<div className="c-hbox g-1">
				<Button color="primary" onClick={panel.save}>
					{draft.id ? t('Save') : t('Add')}
				</Button>
				<Button onClick={panel.cancel}>{t('Cancel')}</Button>
			</div>
		</>
	)
}

/** Frame of a rule panel, around its form or else its list (`children`) */
export function RulePanel<D extends RuleDraft>({
	panel,
	title,
	readOnly,
	blankDraft,
	form,
	empty,
	onClose,
	children
}: {
	panel: RulePanelState<D>
	title: string
	readOnly?: boolean
	blankDraft(ranges: string, ctx: CodecCtx): D
	/** Absent: the list shows */
	form: React.ReactNode
	/** Shown above an empty list */
	empty?: string
	onClose(): void
	children: React.ReactNode
}) {
	const { t } = useTranslation()
	const { draft, selRange, ctx } = panel
	return (
		<SidePanel
			title={title}
			addLabel={t('New rule')}
			onAdd={
				readOnly || draft
					? undefined
					: () => panel.edit(blankDraft(selRange ? formatRangeA1(selRange) : '', ctx))
			}
			onClose={onClose}
		>
			{form || (
				<>
					<Checkbox
						label={t('Only rules touching the selection')}
						checked={panel.onlySel}
						onChange={(e) => panel.setOnlySel(e.target.checked)}
					/>
					{empty && <p className="text-muted">{empty}</p>}
					{children}
				</>
			)}
		</SidePanel>
	)
}

// vim: ts=4
