// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { HBox, Menu, MenuItem, Tag, Text, VBox } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

/** True while `ref`'s element is narrower than `px` (content width, not the viewport) */
export function useNarrow(ref: React.RefObject<HTMLElement | null>, px: number): boolean {
	const [narrow, setNarrow] = React.useState(false)
	React.useLayoutEffect(() => {
		const el = ref.current
		if (!el || typeof ResizeObserver === 'undefined') return
		const check = () => setNarrow(el.clientWidth < px)
		check()
		const ro = new ResizeObserver(check)
		ro.observe(el)
		return () => ro.disconnect()
	}, [ref, px])
	return narrow
}

/** A labelled group of option chips inside the Filters sheet */
export function SheetGroup({ label, children }: { label: string; children: React.ReactNode }) {
	return (
		<VBox gap={1}>
			<Text size="sm" emphasis="muted">
				{label}
			</Text>
			<HBox gap={1} wrap role="group" aria-label={label}>
				{children}
			</HBox>
		</VBox>
	)
}

export interface FilterChoiceProps<V extends string> {
	label: string
	/** The "no filter" choice */
	allLabel: string
	options: readonly { value: V; label: string }[]
	value: V | undefined
	onChange: (v: V | undefined) => void
}

/** A single-choice filter as a menu chip (the expanded bar) */
export function FilterMenu<V extends string>({
	label,
	allLabel,
	options,
	value,
	onChange
}: FilterChoiceProps<V>) {
	return (
		<Menu
			trigger={
				<Tag caret color={value ? 'primary' : undefined}>
					{options.find((o) => o.value === value)?.label ?? label}
				</Tag>
			}
		>
			<MenuItem label={allLabel} selected={!value} onClick={() => onChange(undefined)} />
			{options.map((o) => (
				<MenuItem
					key={o.value}
					label={o.label}
					selected={value === o.value}
					onClick={() => onChange(o.value)}
				/>
			))}
		</Menu>
	)
}

/** A single-choice filter as a chip group in the Filters sheet */
export function FilterSheetGroup<V extends string>({
	label,
	allLabel,
	options,
	value,
	onChange
}: FilterChoiceProps<V>) {
	return (
		<SheetGroup label={label}>
			<Tag pressed={!value} onClick={() => onChange(undefined)}>
				{allLabel}
			</Tag>
			{options.map((o) => (
				<Tag key={o.value} pressed={value === o.value} onClick={() => onChange(o.value)}>
					{o.label}
				</Tag>
			))}
		</SheetGroup>
	)
}

/** An active filter as a chip with a remove button (the collapsed bar's active row) */
export function RemovableChip({ label, onRemove }: { label: string; onRemove: () => void }) {
	const { t } = useTranslation()
	return (
		<Tag
			color="primary"
			onRemove={onRemove}
			removeLabel={t('Remove {{filter}} filter', { filter: label })}
		>
			{label}
		</Tag>
	)
}
