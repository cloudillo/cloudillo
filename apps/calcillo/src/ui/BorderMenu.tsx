// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Borders menu: which edges (all/outer/inner/one side/none), line style and colour.

import {
	Button,
	ColorInput,
	IcGridView,
	Menu,
	MenuDivider,
	MenuHeader,
	MenuItem,
	N_
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { normalizeRange, type RankRange } from '../model/range'
import type { Border, BorderStyle, StylePatch } from '../model/style'

export type BorderMode = 'all' | 'outer' | 'inner' | 't' | 'r' | 'b' | 'l' | 'none'

const MODES: [BorderMode, string][] = [
	['all', N_('All borders')],
	['outer', N_('Outer borders')],
	['inner', N_('Inner borders')],
	['t', N_('Top border')],
	['r', N_('Right border')],
	['b', N_('Bottom border')],
	['l', N_('Left border')],
	['none', N_('No borders')]
]

const STYLES: [BorderStyle, string][] = [
	['thin', N_('Thin')],
	['medium', N_('Medium')],
	['thick', N_('Thick')],
	['dashed', N_('Dashed')],
	['dotted', N_('Dotted')],
	['double', N_('Double')]
]

/**
 * The `applyStyle` calls for one range. Inner edges go on the bottom/right side of the upper/left
 * cell only. An outer edge at an infinite end (whole row/column) is skipped.
 */
export function borderPatches(
	range: RankRange,
	mode: BorderMode,
	border: Border
): [RankRange, StylePatch][] {
	const g = normalizeRange(range)
	const top = { ...g, r1: g.r0 }
	const bottom = { ...g, r0: g.r1 }
	const left = { ...g, c1: g.c0 }
	const right = { ...g, c0: g.c1 }
	const finiteR = Number.isFinite(g.r1)
	const finiteC = Number.isFinite(g.c1)
	const out: [RankRange, StylePatch][] = []
	switch (mode) {
		case 'none':
			return [[g, { borders: null }]]
		case 'all':
			return [[g, { borders: { t: border, r: border, b: border, l: border } }]]
		case 't':
			return [[top, { borders: { t: border } }]]
		case 'l':
			return [[left, { borders: { l: border } }]]
		case 'b':
			return finiteR ? [[bottom, { borders: { b: border } }]] : []
		case 'r':
			return finiteC ? [[right, { borders: { r: border } }]] : []
		case 'outer':
			out.push([top, { borders: { t: border } }], [left, { borders: { l: border } }])
			if (finiteR) out.push([bottom, { borders: { b: border } }])
			if (finiteC) out.push([right, { borders: { r: border } }])
			return out
		case 'inner':
			if (g.r1 > g.r0) out.push([{ ...g, r1: g.r1 - 1 }, { borders: { b: border } }])
			if (g.c1 > g.c0) out.push([{ ...g, c1: g.c1 - 1 }, { borders: { r: border } }])
			return out
	}
}

export interface BorderMenuProps {
	disabled?: boolean
	onApply(mode: BorderMode, border: Border): void
}

export function BorderMenu({ disabled, onApply }: BorderMenuProps) {
	const { t } = useTranslation()
	const [style, setStyle] = React.useState<BorderStyle>('thin')
	const [color, setColor] = React.useState('#000000')
	return (
		<>
			<Menu
				trigger={
					<Button
						variant="ghost"
						size="sm"
						icon={<IcGridView />}
						aria-label={t('Borders')}
						disabled={disabled}
					/>
				}
			>
				{MODES.map(([mode, label]) => (
					<MenuItem
						key={mode}
						label={t(label)}
						onClick={() => onApply(mode, { style, color })}
					/>
				))}
				<MenuDivider />
				<MenuHeader>{t('Line style')}</MenuHeader>
				{STYLES.map(([s, label]) => (
					<MenuItem
						key={s}
						label={t(label)}
						selected={s === style}
						onClick={() => setStyle(s)}
					/>
				))}
			</Menu>
			<ColorInput
				size="sm"
				showHex={false}
				aria-label={t('Border colour')}
				value={color}
				onChange={setColor}
				disabled={disabled}
			/>
		</>
	)
}

// vim: ts=4
