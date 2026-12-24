// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// *Sort range…*: optional header row and 1–3 keys (column + direction) inside the range.
// Pure UI: the owner runs `sortRows` with the result.

import { ActionBar, Button, Checkbox, Dialog, NativeSelect } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { colToLetters } from '../model/a1'
import { normalizeRange, type RankRange } from '../model/range'
import type { SortKey } from './sort'

export interface SortDialogProps {
	range: RankRange
	onSort(keys: SortKey[], header: boolean): void
	onClose(): void
}

const MAX_KEYS = 3

export function SortDialog({ range, onSort, onClose }: SortDialogProps) {
	const { t } = useTranslation()
	const g = normalizeRange(range)
	const [header, setHeader] = React.useState(false)
	const [keys, setKeys] = React.useState<SortKey[]>([{ col: g.c0 }])
	const cols: number[] = []
	for (let c = g.c0; c <= g.c1; c++) cols.push(c)
	const setKey = (i: number, k: SortKey) => setKeys(keys.map((old, j) => (j === i ? k : old)))

	return (
		<Dialog
			open
			title={t('Sort range')}
			size="sm"
			onClose={onClose}
			onSubmit={() => onSort(keys, header)}
			footer={
				<ActionBar>
					<Button onClick={onClose}>{t('Cancel')}</Button>
					<Button type="submit" color="primary">
						{t('Sort')}
					</Button>
				</ActionBar>
			}
		>
			<div className="c-vbox g-2">
				<Checkbox
					label={t('Range has a header row')}
					checked={header}
					onChange={(e) => setHeader(e.target.checked)}
				/>
				{keys.map((k, i) => {
					const key = t('Sort key {{n}}', { n: i + 1 })
					return (
						<div key={i} className="c-hbox g-1">
							<NativeSelect
								size="sm"
								aria-label={`${key}: ${t('Sort by')}`}
								value={String(k.col)}
								onChange={(e) => setKey(i, { ...k, col: Number(e.target.value) })}
							>
								{cols.map((c) => (
									<option key={c} value={c}>
										{t('Column {{col}}', { col: colToLetters(c) })}
									</option>
								))}
							</NativeSelect>
							<NativeSelect
								size="sm"
								aria-label={`${key}: ${t('Order')}`}
								value={k.desc ? 'desc' : 'asc'}
								onChange={(e) =>
									setKey(i, { ...k, desc: e.target.value === 'desc' })
								}
							>
								<option value="asc">{t('A→Z')}</option>
								<option value="desc">{t('Z→A')}</option>
							</NativeSelect>
							{i > 0 && (
								<Button
									size="sm"
									aria-label={`${key}: ${t('Remove')}`}
									onClick={() => setKeys(keys.filter((_, j) => j !== i))}
								>
									{t('Remove')}
								</Button>
							)}
						</div>
					)
				})}
				{keys.length < MAX_KEYS && (
					<Button size="sm" onClick={() => setKeys([...keys, { col: g.c0 }])}>
						{t('Add sort key')}
					</Button>
				)}
			</div>
		</Dialog>
	)
}

// vim: ts=4
