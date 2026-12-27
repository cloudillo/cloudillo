// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { Button } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { type AlignEdge, alignObjects, distributeObjects } from '../../crdt'
import { type SelectionProps, useSelectionEdit } from './common-value'

/** Filled paths in a 20×20 box: a guide line and two objects, or an object between two lines */
const ICONS = {
	left: 'M2 2h1.5v16H2zM5 5h12v4H5zM5 11h7v4H5z',
	center: 'M9.25 2h1.5v16h-1.5zM4 5h12v4H4zM6.5 11h7v4h-7z',
	right: 'M16.5 2H18v16h-1.5zM3 5h12v4H3zM8 11h7v4H8z',
	top: 'M2 2h16v1.5H2zM5 5h4v12H5zM11 5h4v7h-4z',
	middle: 'M2 9.25h16v1.5H2zM5 4h4v12H5zM11 6.5h4v7h-4z',
	bottom: 'M2 16.5h16V18H2zM5 3h4v12H5zM11 8h4v7h-4z',
	h: 'M2 2h1.5v16H2zM16.5 2H18v16h-1.5zM7.5 5h5v10h-5z',
	v: 'M2 2h16v1.5H2zM2 16.5h16V18H2zM5 7.5h10v5H5z'
}

/** Aligns the objects to their common box, or makes the gaps between at least three equal */
export function AlignDistributeRow(props: SelectionProps) {
	const { doc, yDoc, objects } = props
	const { t } = useTranslation()
	const { arrange } = useSelectionEdit(props)
	const ids = objects.map(({ id }) => id)
	if (ids.length < 2) return null

	const alignLabels: Record<AlignEdge, string> = {
		left: t('Align left'),
		center: t('Align center'),
		right: t('Align right'),
		top: t('Align top'),
		middle: t('Align middle'),
		bottom: t('Align bottom')
	}
	const distributeLabels = {
		h: t('Distribute horizontally'),
		v: t('Distribute vertically')
	}

	function button(icon: keyof typeof ICONS, label: string, onClick: () => void) {
		return (
			<Button
				key={icon}
				variant="ghost"
				size="xs"
				icon={
					<svg viewBox="0 0 20 20" width="1em" height="1em" aria-hidden>
						<path d={ICONS[icon]} fill="currentColor" />
					</svg>
				}
				aria-label={label}
				title={label}
				onClick={onClick}
			/>
		)
	}

	return (
		<div className="c-align-row" role="group" aria-label={t('Align and distribute')}>
			{(Object.keys(alignLabels) as AlignEdge[]).map((edge) =>
				button(edge, alignLabels[edge], () =>
					arrange(() => alignObjects(yDoc, doc, ids, edge))
				)
			)}
			{ids.length > 2 &&
				(['h', 'v'] as const).map((axis) =>
					button(axis, distributeLabels[axis], () =>
						arrange(() => distributeObjects(yDoc, doc, ids, axis))
					)
				)}
		</div>
	)
}

// vim: ts=4
