// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import {
	Button,
	Field,
	IcAdd,
	IcDelete,
	Menu,
	MenuHeader,
	MenuItem,
	NativeSelect,
	NumberInput,
	PropertySection,
	Toggle
} from '@cloudillo/react'
import type { TFunction } from 'i18next'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useY } from 'react-yjs'

import { isDrawable, isTimed } from '../../animation/keyframes'
import type {
	ObjectId,
	PrezilloObject,
	StoredChange,
	StoredEffect,
	StoredTiming,
	ViewId,
	YPrezilloDocument
} from '../../crdt'
import {
	addEffect,
	applyChangeToSlide,
	changeKey,
	createStep,
	DEFAULT_DURATION,
	deleteEntry,
	getEntries,
	getSteps,
	getTemplateIdForPrototype,
	MAX_MS,
	resolveShapeStyle,
	updateEntry,
	updateObjectPageAssociation
} from '../../crdt'
import {
	commonValue,
	MIXED,
	parseNumber,
	type SelectionProps,
	unmixed,
	useSelectionEdit
} from './common-value'

/** What the section needs to know about the steps, passed down from `app.tsx` */
export interface StepProps {
	/** The real document, also while `doc` is that of a step */
	baseDoc: YPrezilloDocument
	activeViewId?: ViewId
	/** null = *Slide* */
	activeStepId: string | null
	onSelectStep: (id: string | null) => void
	/** Plays the step once on the canvas */
	onPlayStep: (id: string) => void
}

export interface AnimationSectionProps extends SelectionProps, StepProps {}

/** The entry of one of the selected objects */
interface Entry<T extends StoredTiming> {
	objectId: ObjectId
	key: string
	value: T
}

/** What the selected objects do at each step, and the options of it at the selected step */
export function AnimationSection({
	doc,
	yDoc,
	objects: selected,
	onNotice,
	baseDoc,
	activeViewId,
	activeStepId,
	onSelectStep,
	onPlayStep
}: AnimationSectionProps) {
	const { t } = useTranslation()
	useY(baseDoc.sp)
	useY(baseDoc.se)

	// Steps belong to the active slide. An object without a slide gets there with its first effect;
	// template objects have none either, but only their instances are animated.
	const objects = selected.filter(({ id }) => {
		const vi = baseDoc.o.get(id)?.vi
		return vi ? vi === activeViewId : !getTemplateIdForPrototype(baseDoc, id)
	})
	const { writeEach } = useSelectionEdit({ doc: baseDoc, yDoc, objects, onNotice })
	if (!activeViewId || objects.length === 0) return null
	const viewId = activeViewId

	/** Locked objects are skipped, like in every other section */
	function writeEntries(
		entries: Entry<StoredTiming>[],
		write: (entry: Entry<StoredTiming>) => void,
		mergeKey?: string
	) {
		writeEach(({ id }) => {
			for (const entry of entries) if (entry.objectId === id) write(entry)
		}, mergeKey)
	}

	function add(effect: StoredEffect) {
		let stepId = activeStepId
		writeEach(({ id }) => {
			if (!baseDoc.o.get(id)?.vi) updateObjectPageAssociation(yDoc, baseDoc, id, viewId)
			stepId ??= createStep(yDoc, baseDoc, viewId)
			addEffect(yDoc, baseDoc, stepId, id, effect)
		})
		// All objects were locked
		if (!stepId) return
		// First, as selecting a step ends a preview
		if (stepId !== activeStepId) onSelectStep(stepId)
		onPlayStep(stepId)
	}

	const steps = getSteps(baseDoc, viewId).flatMap(({ id }, index) => {
		const { changes, effects } = readEntries(baseDoc, id, objects)
		return changes.length || effects.length ? [{ id, n: index + 1, changes, effects }] : []
	})

	const drawable = objects.some(({ id, type }) => {
		const stored = doc.o.get(id)
		return stored && isDrawable(type, resolveShapeStyle(doc, stored))
	})
	// By paragraph works only for texts, and only a visible outline can be drawn
	const appearing = APPEARING.filter((e) => e !== 'draw' || drawable)
	const allText = objects.every(({ type }) => type === 'text')
	const addItem = (effect: StoredEffect) => (
		<MenuItem
			key={`${effect.e}:${effect.m}`}
			label={effectName(t, effect)}
			onClick={() => add(effect)}
		/>
	)

	return (
		<PropertySection title={t('Animation')} persistKey="animation">
			{steps.map(({ id: stepId, n, changes, effects }) => (
				<React.Fragment key={stepId}>
					<Button
						className="c-animation-step"
						variant="ghost"
						size="sm"
						pressed={stepId === activeStepId}
						immediate
						onClick={() => onSelectStep(stepId)}
					>
						<span className="c-animation-step__name">{t('Step {{n}}', { n })}</span>
						<span className="text-truncate">
							{[
								...(changes.length ? [t('Change')] : []),
								...effects.map(([{ value }]) => effectName(t, value))
							].join(', ')}
						</span>
					</Button>

					{stepId === activeStepId && changes.length > 0 && (
						<EntryGroup name={t('Change')}>
							<TimingFields
								timings={changes.map(({ value }) => value)}
								onChange={(patch, field) => {
									writeEntries(
										changes,
										({ key }) => updateEntry(yDoc, baseDoc, key, patch),
										`change:${stepId}:${field}`
									)
									onPlayStep(stepId)
								}}
							/>
							<div className="c-hbox flex-wrap g-1">
								<Button
									size="sm"
									onClick={() =>
										writeEntries(changes, ({ key }) =>
											deleteEntry(yDoc, baseDoc, key)
										)
									}
								>
									{t('Reset in this step')}
								</Button>
								<Button
									size="sm"
									onClick={() =>
										writeEntries(changes, ({ objectId }) =>
											applyChangeToSlide(yDoc, baseDoc, stepId, [objectId])
										)
									}
								>
									{t('Apply to whole slide')}
								</Button>
							</div>
						</EntryGroup>
					)}

					{stepId === activeStepId &&
						effects.map((group) => (
							<EntryGroup
								key={group[0].key}
								name={effectName(t, group[0].value)}
								onRemove={() =>
									writeEntries(group, ({ key }) =>
										deleteEntry(yDoc, baseDoc, key)
									)
								}
							>
								<EffectFields
									effects={group.map(({ value }) => value)}
									onChange={(patch, field) => {
										writeEntries(
											group,
											({ key }) => updateEntry(yDoc, baseDoc, key, patch),
											`effect:${group[0].key}:${field}`
										)
										onPlayStep(stepId)
									}}
								/>
							</EntryGroup>
						))}
				</React.Fragment>
			))}

			<Menu
				aria-label={t('Add effect')}
				trigger={
					<Button className="c-animation-add" size="sm" icon={<IcAdd />}>
						{activeStepId ? t('Add effect') : t('Add effect in a new step')}
					</Button>
				}
			>
				<MenuHeader>{t('Appearing')}</MenuHeader>
				{appearing.map((e) => addItem({ e, m: 'in' }))}
				{allText && addItem({ e: 'para', m: 'in' })}
				<MenuHeader>{t('Attention')}</MenuHeader>
				{ATTENTION.map((e) => addItem({ e }))}
				<MenuHeader>{t('Disappearing')}</MenuHeader>
				{appearing.map((e) => addItem({ e, m: 'out' }))}
			</Menu>
		</PropertySection>
	)
}

const APPEARING = ['fade', 'fly', 'grow', 'wipe', 'draw']
const ATTENTION = ['pulse', 'shake', 'spin', 'highlight']

/**
 * Entries of the objects at a step. An effect that several objects have is one group, so that its
 * options are edited together; the second one of the same kind is another group.
 */
function readEntries(doc: YPrezilloDocument, stepId: string, objects: readonly PrezilloObject[]) {
	const entries = getEntries(doc, stepId)
	const changes: Entry<StoredChange>[] = []
	const groups = new Map<string, Entry<StoredEffect>[]>()
	for (const { id } of objects) {
		const change = entries.changes.get(id)
		if (change) changes.push({ objectId: id, key: changeKey(stepId, id), value: change })
		const seen = new Map<string, number>()
		for (const { key, effect } of entries.effects.get(id) ?? []) {
			const kind = `${effect.e}:${effect.m}`
			const n = seen.get(kind) ?? 0
			seen.set(kind, n + 1)
			const groupId = `${kind}:${n}`
			const group = groups.get(groupId) ?? []
			group.push({ objectId: id, key, value: effect })
			groups.set(groupId, group)
		}
	}
	return { changes, effects: [...groups.values()] }
}

export function effectName(t: TFunction, { e, m }: StoredEffect): string {
	const out = m === 'out'
	switch (e) {
		case 'fade':
			return out ? t('Fade out') : t('Fade in')
		case 'fly':
			return out ? t('Fly out') : t('Fly in')
		case 'grow':
			return out ? t('Shrink') : t('Grow')
		case 'wipe':
			return out ? t('Wipe out') : t('Wipe in')
		case 'draw':
			return out ? t('Draw backwards') : t('Draw')
		case 'para':
			return t('Text by paragraph')
		case 'pulse':
			return t('Pulse')
		case 'shake':
			return t('Shake')
		case 'spin':
			return t('Spin')
		case 'highlight':
			return t('Highlight')
		default:
			return e
	}
}

interface EntryGroupProps {
	name: string
	/** Without the row of the name, when the title of the section says it already */
	hideName?: boolean
	onRemove?: () => void
	children?: React.ReactNode
}

export function EntryGroup({ name, hideName, onRemove, children }: EntryGroupProps) {
	const { t } = useTranslation()
	return (
		<fieldset className="c-animation-entry" aria-label={name}>
			{!hideName && (
				<div className="c-property-row">
					<span className="c-property-group-label flex-fill">{name}</span>
					{onRemove && (
						<Button
							variant="ghost"
							size="xs"
							icon={<IcDelete />}
							aria-label={t('Remove effect: {{name}}', { name })}
							onClick={onRemove}
						/>
					)}
				</div>
			)}
			{children}
		</fieldset>
	)
}

interface TimingFieldsProps {
	/** Of each object */
	timings: StoredTiming[]
	/** `field` names what changes, for the merge key */
	onChange: (patch: Partial<StoredTiming>, field: string) => void
}

/** Start and duration, shown in seconds, and the curve. Defaults are stored as an absent key. */
export function TimingFields({ timings, onChange }: TimingFieldsProps) {
	const { t } = useTranslation()
	const start = unmixed(commonValue(timings, ({ at = 0 }) => at))
	const duration = unmixed(commonValue(timings, ({ d = DEFAULT_DURATION }) => d))
	const toMs = (seconds: number, defaultMs: number) => {
		const ms = Math.round(seconds * 1000)
		return ms === defaultMs ? undefined : ms
	}
	const seconds = (ms: number | undefined) => ({
		suffix: t('s'),
		value: ms === undefined ? undefined : ms / 1000,
		placeholder: ms === undefined ? t('Mixed') : undefined,
		parse: parseNumber,
		min: 0,
		max: MAX_MS / 1000,
		step: 0.1
	})

	return (
		<>
			<Field label={t('Start')} orientation="horizontal" size="sm">
				<NumberInput
					{...seconds(start)}
					onChange={(value) => onChange({ at: toMs(value, 0) }, 'at')}
				/>
			</Field>
			<Field label={t('Duration')} orientation="horizontal" size="sm">
				<NumberInput
					{...seconds(duration)}
					onChange={(value) => onChange({ d: toMs(value, DEFAULT_DURATION) }, 'd')}
				/>
			</Field>
			<OptionField
				label={t('Curve')}
				// A curve this client does not know plays as smooth
				value={commonValue(timings, ({ cv }) => (cv === 'b' || cv === 'l' ? cv : ''))}
				options={[
					['', t('Smooth')],
					['b', t('Bouncy')],
					['l', t('Linear')]
				]}
				onChange={(cv) => onChange({ cv: (cv || undefined) as StoredTiming['cv'] }, 'cv')}
			/>
		</>
	)
}

interface EffectFieldsProps {
	/** The same effect of each object */
	effects: StoredEffect[]
	onChange: (patch: Partial<StoredEffect>, field: string) => void
}

function EffectFields({ effects, onChange }: EffectFieldsProps) {
	const { t } = useTranslation()
	const { e } = effects[0]
	// Not played over time: they hold for the step, or advance by click
	if (!isTimed(effects[0])) return null

	const directions = directionOptions(t, e)
	const repeat = unmixed(commonValue(effects, ({ n = 1 }) => n))
	return (
		<>
			{directions && (
				<OptionField
					label={t('Direction')}
					value={commonValue(effects, ({ dir }) => directions.read(dir))}
					options={directions.options}
					onChange={(dir) => onChange({ dir: dir as StoredEffect['dir'] }, 'dir')}
				/>
			)}
			<TimingFields timings={effects} onChange={onChange} />
			{repeat !== 0 && (
				<Field label={t('Repeat')} orientation="horizontal" size="sm">
					<NumberInput
						suffix="×"
						value={repeat}
						placeholder={repeat === undefined ? t('Mixed') : undefined}
						parse={parseNumber}
						onChange={(value) => {
							const n = Math.round(value)
							onChange({ n: n === 1 ? undefined : n }, 'n')
						}}
						min={1}
						max={100}
					/>
				</Field>
			)}
			<Toggle
				label={t('Repeat until the next step')}
				checked={repeat === 0}
				onChange={(evt) => onChange({ n: evt.target.checked ? 0 : undefined }, 'endless')}
			/>
		</>
	)
}

type Options = Array<[value: string, label: string]>

/** `read` gives the option that a stored direction, or a missing one, plays as */
function directionOptions(
	t: TFunction,
	e: string
): { options: Options; read: (dir: StoredEffect['dir']) => string } | undefined {
	switch (e) {
		// The side it comes from or leaves to
		case 'fly':
		case 'wipe':
			return {
				options: [
					['l', t('Left')],
					['r', t('Right')],
					['u', t('Top')],
					['d', t('Bottom')]
				],
				read: (dir) =>
					dir && ['l', 'r', 'u', 'd'].includes(dir) ? dir : e === 'fly' ? 'd' : 'l'
			}
		case 'shake':
			return {
				options: [
					['l', t('Horizontal')],
					['u', t('Vertical')]
				],
				read: (dir) => (dir === 'u' || dir === 'd' ? 'u' : 'l')
			}
		case 'spin':
			return {
				options: [
					['r', t('Clockwise')],
					['l', t('Anticlockwise')]
				],
				read: (dir) => (dir === 'l' ? 'l' : 'r')
			}
	}
}

interface OptionFieldProps {
	label: string
	value: string | typeof MIXED
	options: Options
	onChange: (value: string) => void
}

function OptionField({ label, value, options, onChange }: OptionFieldProps) {
	const { t } = useTranslation()
	return (
		<Field label={label} orientation="horizontal" size="sm">
			<NativeSelect
				value={value === MIXED ? 'mixed' : value}
				onChange={(evt) => onChange(evt.target.value)}
			>
				{value === MIXED && (
					<option value="mixed" disabled>
						{t('Mixed')}
					</option>
				)}
				{options.map(([option, optionLabel]) => (
					<option key={option} value={option}>
						{optionLabel}
					</option>
				))}
			</NativeSelect>
		</Field>
	)
}

// vim: ts=4
