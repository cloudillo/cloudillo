// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Conditional formatting side panel: rule list of the active sheet (or only
// the rules touching the selection), add/edit/delete, priority by the row's handle (drag or Move
// menu), one form per rule kind with a live preview. Formulas and value operands are typed in A1 as if in the
// top-left cell of the first range; the evaluator shifts them per cell.

import {
	Checkbox,
	ColorInput,
	Field,
	Input,
	N_,
	NativeSelect,
	NumberInput,
	type SortableItemState,
	SortableList
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { fromTopLeft } from '../crdt/anchor'
import { getSheet } from '../crdt/doc'
import { addCFRule, deleteCFRule, moveCFRule, updateCFRule } from '../crdt/mutations'
import { type CfIcon, ICONS, mixColor } from '../format/condfmt'
import type { SheetRange } from '../grid/sheet-range'
import { CELL_PAD, iconShape } from '../layout/cells'
import { decodeCondFormatRule } from '../model/condfmt'
import type { RuleId, SheetId } from '../model/ids'
import { type CfThreshold, type CondFormatPatch, isReadableRule } from '../model/records'
import type { SheetSession } from '../session/session'
import { userStep } from '../session/user-step'
import {
	blankDraft,
	type Draft,
	draftOf,
	type Kind,
	OPS,
	rangeRank,
	ruleOf,
	SCALE3,
	type Stop,
	syncDraft,
	type TextOp
} from './cond-format'
import {
	Choice,
	RangeRow,
	RuleButtons,
	RuleForm,
	RulePanel,
	touches,
	useRulePanel
} from './rule-panel'

export interface CondFormatPanelProps {
	session: SheetSession
	/** Rules of this sheet are listed and edited */
	sheetId: SheetId
	readOnly?: boolean
	getSelection(): SheetRange | null
	/** Activate the sheet and select the range */
	onJump(r: SheetRange): void
	onClose(): void
}

const KINDS: [Kind, string][] = [
	['value', N_('Cell value')],
	['text', N_('Text')],
	['formula', N_('Formula')],
	['colorScale', N_('Colour scale')],
	['dataBar', N_('Data bar')],
	['iconSet', N_('Icon set')]
]
const TEXT_OPS: [TextOp, string][] = [
	['contains', N_('contains')],
	['begins', N_('begins with')],
	['ends', N_('ends with')]
]
const THRESHOLDS: [CfThreshold['type'], string][] = [
	['min', N_('Minimum')],
	['max', N_('Maximum')],
	['num', N_('Number')],
	['percent', N_('Percent')],
	['percentile', N_('Percentile')]
]

/** px */
const ICON_SIZE = 14
/** `iconShape` draws an icon of this size at (0, 0) in it */
const ICON_BOX = { x: -CELL_PAD, y: -3, h: ICON_SIZE + 6, style: {} }

/** An icon as the grid paints it */
function Icon({ name }: { name: CfIcon }) {
	const s = iconShape(ICON_BOX, name)
	if (!s) return null
	return (
		<svg
			data-cf-icon={name}
			aria-hidden
			width={ICON_SIZE}
			height={ICON_SIZE}
			style={{ marginRight: '0.25rem', verticalAlign: 'middle' }}
		>
			{s.points ? (
				<polygon fill={s.fill} points={s.points.join(' ')} />
			) : (
				<circle fill={s.fill} cx={s.cx} cy={s.cy} r={s.r} />
			)}
		</svg>
	)
}

/** Live preview of what the rule paints (cell sample, gradient, bar or icons) */
function Preview({ d, small }: { d: Draft; small?: boolean }) {
	const box: React.CSSProperties = {
		minWidth: small ? '2rem' : undefined,
		height: '1.5rem',
		lineHeight: '1.5rem',
		padding: '0 0.25rem',
		flexShrink: 0,
		border: '1px solid var(--col-outline)',
		borderRadius: '0.25rem',
		overflow: 'hidden',
		whiteSpace: 'nowrap'
	}
	switch (d.kind) {
		case 'colorScale':
			return (
				<div
					style={{
						...box,
						background: `linear-gradient(to right, ${d.stops.map((s) => s.color).join(', ')})`
					}}
				/>
			)
		case 'dataBar':
			return (
				<div style={box}>
					<div
						style={{
							width: '70%',
							height: '100%',
							background: `linear-gradient(to right, ${d.barColor}, ${mixColor(d.barColor, '#ffffff', 0.8)})`
						}}
					/>
				</div>
			)
		case 'iconSet': {
			const icons = d.reverse ? [...ICONS[d.icons]].reverse() : ICONS[d.icons]
			return (
				<div style={box}>
					{icons.map((name) => (
						<Icon key={name} name={name} />
					))}
				</div>
			)
		}
		default:
			return (
				<div
					style={{
						...box,
						background: d.patch.fill,
						color: d.patch.color,
						fontWeight: d.patch.bold ? 'bold' : undefined,
						fontStyle: d.patch.italic ? 'italic' : undefined,
						textDecoration: d.patch.strike ? 'line-through' : undefined
					}}
				>
					{small ? 'Ab' : 'AaBbCc 123'}
				</div>
			)
	}
}

/** Text mode of `NumberInput`: a half-typed `-` or `1,` must not be committed or reset */
function parseThreshold(text: string): number | undefined {
	const s = text.trim().replace(',', '.')
	const v = Number(s)
	return s && Number.isFinite(v) ? v : undefined
}

function ThresholdInput({
	label,
	value,
	onChange,
	disabled
}: {
	label: string
	value: CfThreshold
	onChange(v: CfThreshold): void
	disabled?: boolean
}) {
	const { t } = useTranslation()
	const fixed = value.type === 'min' || value.type === 'max'
	return (
		<div className="c-hbox g-1 align-items-end">
			<Field label={label} size="sm" style={{ flex: 'none' }}>
				<NativeSelect
					value={value.type}
					disabled={disabled}
					onChange={(e) => {
						const type = e.target.value as CfThreshold['type']
						onChange(
							type === 'min' || type === 'max'
								? { type }
								: { type, value: value.value ?? 0 }
						)
					}}
				>
					{THRESHOLDS.map(([k, l]) => (
						<option key={k} value={k}>
							{t(l)}
						</option>
					))}
				</NativeSelect>
			</Field>
			{/* outside: a Field gives its id to every control in it */}
			{!fixed && (
				<NumberInput
					size="sm"
					aria-label={`${label}: ${t('Value')}`}
					value={value.value ?? 0}
					parse={parseThreshold}
					disabled={disabled}
					onChange={(v) => onChange({ ...value, value: v })}
				/>
			)}
		</div>
	)
}

function PatchInput({
	value,
	onChange,
	disabled
}: {
	value: CondFormatPatch
	onChange(p: CondFormatPatch): void
	disabled?: boolean
}) {
	const { t } = useTranslation()
	const set = (p: Partial<CondFormatPatch>) => {
		const next = { ...value, ...p }
		for (const k of Object.keys(p) as (keyof CondFormatPatch)[]) {
			if (next[k] === undefined || next[k] === false) delete next[k]
		}
		onChange(next)
	}
	const color = (key: 'fill' | 'color', label: string, dflt: string) => (
		<div className="c-hbox g-1">
			<Checkbox
				label={t(label)}
				checked={value[key] !== undefined}
				disabled={disabled}
				onChange={(e) => set({ [key]: e.target.checked ? dflt : undefined })}
			/>
			{value[key] !== undefined && (
				<ColorInput
					size="sm"
					showHex={false}
					aria-label={t(label)}
					value={value[key]}
					disabled={disabled}
					onChange={(c) => set({ [key]: c })}
				/>
			)}
		</div>
	)
	return (
		<>
			{color('fill', N_('Fill colour'), '#ffc7ce')}
			{color('color', N_('Text colour'), '#9c0006')}
			<div className="c-hbox g-2">
				{(['bold', 'italic', 'strike'] as const).map((k) => (
					<Checkbox
						key={k}
						label={t(
							k === 'bold'
								? N_('Bold')
								: k === 'italic'
									? N_('Italic')
									: N_('Strikethrough')
						)}
						checked={!!value[k]}
						disabled={disabled}
						onChange={(e) => set({ [k]: e.target.checked })}
					/>
				))}
			</div>
		</>
	)
}

/** One-line summary of a rule in the list */
function summary(t: (k: string) => string, d: Draft): string {
	switch (d.kind) {
		case 'value': {
			const op = OPS.find(([k]) => k === d.op)?.[1] ?? d.op
			return d.op === 'between'
				? `${t('Cell value')} ${t('between')} ${d.a} – ${d.b}`
				: `${t('Cell value')} ${t(op)} ${d.a}`
		}
		case 'text': {
			const op = TEXT_OPS.find(([k]) => k === d.textOp)?.[1] ?? d.textOp
			return `${t('Text')} ${t(op)} “${d.text}”`
		}
		case 'formula':
			return d.f
		default:
			return t(KINDS.find(([k]) => k === d.kind)?.[1] ?? d.kind)
	}
}

export function CondFormatPanel({
	session,
	sheetId,
	readOnly,
	getSelection,
	onJump,
	onClose
}: CondFormatPanelProps) {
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
			if (id) updateCFRule(yDoc, sheetId, id, rule)
			else addCFRule(yDoc, sheetId, rule)
		},
		erase: (id) => deleteCFRule(yDoc, sheetId, id),
		confirmText: t('Delete this conditional formatting rule?')
	})
	const { draft, ctx, selRange, onlySel, edit, upd, remove } = panel
	const rules = getSheet(yDoc, sheetId)?.condFormats.toArray() ?? []
	const shown = rules
		.map((rule, index) => ({ rule, index }))
		.filter(
			({ rule }) =>
				isReadableRule(rule) &&
				decodeCondFormatRule(rule) &&
				(!onlySel || !selRange || touches(ctx, rule.ranges, selRange))
		)
		.map(({ rule, index }) => {
			const axes = ctx.axes.get(sheetId)
			return { rule: axes ? fromTopLeft(rule, sheetId, axes) : rule, index }
		})

	const move = (id: RuleId, index: number) => {
		userStep(session, sheetId, null, () => moveCFRule(yDoc, sheetId, id, index))
	}

	type Shown = (typeof shown)[number]
	// repair keeps rules with an empty id
	const keyOf = ({ rule, index }: Shown) => rule.id || `#${index}`
	const renderRule = ({ rule }: Shown, state?: SortableItemState) => {
		const d = draftOf(rule, ctx, session.locale())
		const first = rule.ranges[0]
		const target = first && rangeRank(ctx, first)
		const title = summary(t, d)
		const name = `${title}, ${d.ranges}`
		return (
			<div className="c-hbox g-1">
				{state?.handle}
				<Preview d={d} small />
				<RangeRow
					title={title}
					sub={d.ranges}
					onJump={target ? () => onJump({ sheetId, range: target }) : undefined}
				/>
				{!readOnly && (
					<RuleButtons
						name={name}
						onEdit={() => edit(d)}
						onDelete={() => void remove(rule.id)}
					/>
				)}
			</div>
		)
	}

	const form = draft && (
		<RuleForm panel={panel}>
			<Choice
				label={t('Rule type')}
				options={KINDS}
				value={draft.kind}
				onChange={(kind) => upd({ kind })}
			/>
			{draft.kind === 'value' && (
				<>
					<Choice
						label={t('Comparison')}
						options={OPS}
						value={draft.op}
						onChange={(op) => upd({ op })}
					/>
					<Field label={t('Value')} size="sm">
						<Input
							placeholder={t('Number, text or =formula')}
							value={draft.a}
							onChange={(e) => upd({ a: e.target.value })}
						/>
					</Field>
					{draft.op === 'between' && (
						<Field label={t('Upper value')} size="sm">
							<Input
								placeholder={t('Number, text or =formula')}
								value={draft.b}
								onChange={(e) => upd({ b: e.target.value })}
							/>
						</Field>
					)}
				</>
			)}
			{draft.kind === 'text' && (
				<>
					<Choice
						label={t('Comparison')}
						options={TEXT_OPS}
						value={draft.textOp}
						onChange={(textOp) => upd({ textOp })}
					/>
					<Input
						size="sm"
						aria-label={t('Text')}
						value={draft.text}
						onChange={(e) => upd({ text: e.target.value })}
					/>
				</>
			)}
			{draft.kind === 'formula' && (
				<Input
					size="sm"
					aria-label={t('Formula')}
					placeholder={t('=A1>0, written for the first cell of the range')}
					value={draft.f}
					onChange={(e) => upd({ f: e.target.value })}
				/>
			)}
			{(draft.kind === 'value' || draft.kind === 'text' || draft.kind === 'formula') && (
				<PatchInput value={draft.patch} onChange={(patch) => upd({ patch })} />
			)}
			{draft.kind === 'colorScale' && (
				<>
					<Checkbox
						label={t('Midpoint colour')}
						checked={draft.stops.length === 3}
						onChange={(e) => {
							const [lo, , hi] =
								draft.stops.length === 3
									? draft.stops
									: [draft.stops[0], null, draft.stops[1]]
							upd({
								stops: e.target.checked
									? [
											lo as Stop,
											{
												at: { type: 'percentile', value: 50 },
												color: SCALE3[1] as string
											},
											hi as Stop
										]
									: [lo as Stop, hi as Stop]
							})
						}}
					/>
					{draft.stops.map((s, i) => (
						<div key={i} className="c-hbox g-1">
							<ColorInput
								size="sm"
								showHex={false}
								aria-label={t('Colour {{n}}', { n: i + 1 })}
								value={s.color}
								onChange={(color) =>
									upd({
										stops: draft.stops.map((x, j) =>
											j === i ? { ...x, color } : x
										)
									})
								}
							/>
							<ThresholdInput
								label={t('Threshold {{n}}', { n: i + 1 })}
								value={s.at}
								onChange={(at) =>
									upd({
										stops: draft.stops.map((x, j) =>
											j === i ? { ...x, at } : x
										)
									})
								}
							/>
						</div>
					))}
				</>
			)}
			{draft.kind === 'dataBar' && (
				<>
					<ColorInput
						size="sm"
						aria-label={t('Bar colour')}
						value={draft.barColor}
						onChange={(barColor) => upd({ barColor })}
					/>
					<ThresholdInput
						label={t('Shortest bar')}
						value={draft.barMin}
						onChange={(barMin) => upd({ barMin })}
					/>
					<ThresholdInput
						label={t('Longest bar')}
						value={draft.barMax}
						onChange={(barMax) => upd({ barMax })}
					/>
				</>
			)}
			{draft.kind === 'iconSet' && (
				<>
					<NativeSelect
						size="sm"
						aria-label={t('Icons')}
						value={draft.icons}
						onChange={(e) => upd({ icons: e.target.value as Draft['icons'] })}
					>
						<option value="3arrows">{t('3 arrows')}</option>
						<option value="3trafficLights">{t('3 traffic lights')}</option>
					</NativeSelect>
					{draft.thresholds.map((th, i) => (
						<ThresholdInput
							key={i}
							label={i === 0 ? t('Second icon from') : t('Third icon from')}
							value={th}
							onChange={(v) =>
								upd({
									thresholds: (i === 0
										? [v, draft.thresholds[1]]
										: [draft.thresholds[0], v]) as [CfThreshold, CfThreshold]
								})
							}
						/>
					))}
					<Checkbox
						label={t('Reverse icon order')}
						checked={draft.reverse}
						onChange={(e) => upd({ reverse: e.target.checked })}
					/>
				</>
			)}
			<Checkbox
				label={t('Stop if true')}
				checked={draft.stopIfTrue}
				onChange={(e) => upd({ stopIfTrue: e.target.checked })}
			/>
			<Preview d={draft} />
		</RuleForm>
	)

	return (
		<RulePanel
			panel={panel}
			title={t('Conditional formatting')}
			readOnly={readOnly}
			blankDraft={blankDraft}
			form={form}
			empty={shown.length === 0 ? t('No conditional formatting rules.') : undefined}
			onClose={onClose}
		>
			{readOnly ? (
				shown.map((item) => (
					<React.Fragment key={keyOf(item)}>{renderRule(item)}</React.Fragment>
				))
			) : (
				<SortableList
					items={shown}
					getKey={keyOf}
					getLabel={({ rule }) => summary(t, draftOf(rule, ctx, session.locale()))}
					className="g-2"
					// positions in `shown`, which may be filtered → priorities
					onReorder={(from, to) => {
						const a = shown[from]
						const b = shown[to]
						if (a && b && a !== b) move(a.rule.id, b.index)
					}}
					renderItem={renderRule}
				/>
			)}
		</RulePanel>
	)
}

// vim: ts=4
