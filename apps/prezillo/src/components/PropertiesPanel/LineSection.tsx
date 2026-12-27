// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { Button, PropertySection, Segmented, SegmentedItem } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type { ArrowStyle, ArrowType, PrezilloObject, ShapeStyle } from '../../crdt'
import { resolveShapeStyle, updateObject, updateObjectShapeStyle } from '../../crdt'
import { IcHorizontalGuide } from '../../icons.js'
import { commonValue, type SelectionProps, unmixed, useSelectionEdit } from './common-value'
import { InheritMarker } from './InheritMarker'

type ArrowSide = 'start' | 'end'
type LineCap = NonNullable<ShapeStyle['sc']>

type LineObject = Extract<PrezilloObject, { type: 'line' | 'connector' }>

export type LineSectionProps = SelectionProps

const isLine = (object: PrezilloObject): object is LineObject =>
	object.type === 'line' || object.type === 'connector'

/** Arrows and line cap; renders only if every object is a line or a connector */
export function LineSection(props: LineSectionProps) {
	const { t } = useTranslation()
	if (!props.objects.every(isLine)) return null

	return (
		<PropertySection title={t('Line')} persistKey="line">
			<LineFields {...props} />
		</PropertySection>
	)
}

/** The section's content; objects other than lines and connectors are ignored */
export function LineFields({ doc, yDoc, objects, onNotice }: LineSectionProps) {
	const { t } = useTranslation()
	const lines = objects.filter(isLine)
	const { overrideEach, groupMarker } = useSelectionEdit({ doc, yDoc, objects: lines, onNotice })

	const cap = commonValue(lines, ({ id }) => {
		const stored = doc.o.get(id)
		return stored && resolveShapeStyle(doc, stored).strokeLinecap
	})

	function setArrows(
		updates: (line: LineObject) => { startArrow?: ArrowStyle; endArrow?: ArrowStyle }
	) {
		overrideEach('arrows', (line) => updateObject(yDoc, doc, line.id, updates(line)))
	}

	return (
		<>
			<div className="c-property-row">
				<span className="c-property-group-label flex-fill">{t('Arrows')}</span>
				<Button
					variant="ghost"
					size="xs"
					icon={<IcHorizontalGuide />}
					aria-label={t('Swap arrows')}
					// An absent arrow is passed as `undefined`, which removes the other one
					onClick={() =>
						setArrows(({ startArrow, endArrow }) => ({
							startArrow: endArrow,
							endArrow: startArrow
						}))
					}
				/>
				<InheritMarker kind="appearance" {...groupMarker('arrows')} />
			</div>
			{/* Size and fill are kept when the type changes */}
			<ArrowPicker
				side="start"
				value={unmixed(commonValue(lines, (line) => line.startArrow?.type ?? 'none'))}
				onChange={(type) =>
					setArrows(({ startArrow }) => ({ startArrow: { ...startArrow, type } }))
				}
			/>
			<ArrowPicker
				side="end"
				value={unmixed(commonValue(lines, (line) => line.endArrow?.type ?? 'none'))}
				onChange={(type) =>
					setArrows(({ endArrow }) => ({ endArrow: { ...endArrow, type } }))
				}
			/>

			<div className="c-property-row mt-1">
				<span className="c-property-group-label flex-fill">{t('Line cap')}</span>
				<Segmented
					size="sm"
					aria-label={t('Line cap')}
					value={unmixed(cap)}
					onChange={(sc) =>
						overrideEach('shapeStyle', ({ id }) =>
							updateObjectShapeStyle(yDoc, doc, id, { sc: sc as LineCap })
						)
					}
				>
					<SegmentedItem value="butt" icon={CAP_ICONS.butt} label={t('Flat cap')} />
					<SegmentedItem value="round" icon={CAP_ICONS.round} label={t('Round cap')} />
					<SegmentedItem value="square" icon={CAP_ICONS.square} label={t('Square cap')} />
				</Segmented>
				<InheritMarker kind="appearance" {...groupMarker('shapeStyle')} />
			</div>
		</>
	)
}

export interface ArrowPickerProps {
	/** Which end of the line; the previews point that way */
	side: ArrowSide
	/** `undefined` = the lines have different arrows */
	value?: ArrowType
	onChange: (value: ArrowType) => void
}

export function ArrowPicker({ side, value, onChange }: ArrowPickerProps) {
	const { t } = useTranslation()
	const labels: Record<ArrowType, string> = {
		none: t('None'),
		arrow: t('Arrow'),
		triangle: t('Triangle'),
		circle: t('Circle'),
		diamond: t('Diamond'),
		bar: t('Bar')
	}

	return (
		<Segmented
			size="sm"
			aria-label={side === 'start' ? t('Start arrow') : t('End arrow')}
			value={value}
			onChange={(type) => onChange(type as ArrowType)}
		>
			{(Object.keys(labels) as ArrowType[]).map((type) => (
				<SegmentedItem
					key={type}
					value={type}
					icon={ARROW_ICONS[side][type]}
					label={labels[type]}
				/>
			))}
		</Segmented>
	)
}

/** An arrow at the right end of a 20×20 box: a stroked path and a filled one */
const ARROW_PATHS: Record<ArrowType, { stroke: string; fill?: string }> = {
	none: { stroke: 'M2 10H18' },
	arrow: { stroke: 'M2 10H18M12 5L18 10L12 15' },
	triangle: { stroke: 'M2 10H11', fill: 'M10 4L18 10L10 16Z' },
	circle: { stroke: 'M2 10H10', fill: 'M10 10a4 4 0 1 0 8 0a4 4 0 1 0 -8 0Z' },
	diamond: { stroke: 'M2 10H9', fill: 'M8 10L13 5L18 10L13 15Z' },
	bar: { stroke: 'M2 10H17M17 4V16' }
}

function arrowIcon(side: ArrowSide, type: ArrowType) {
	const { stroke, fill } = ARROW_PATHS[type]
	// biome-ignore lint/correctness/noComponentHookFactories: called only at module level, below
	return function ArrowIcon(props: React.SVGAttributes<SVGElement>) {
		return (
			<svg viewBox="0 0 20 20" width="1em" height="1em" aria-hidden {...props}>
				<g transform={side === 'start' ? 'matrix(-1 0 0 1 20 0)' : undefined}>
					<path d={stroke} fill="none" stroke="currentColor" strokeWidth={2} />
					{fill && <path d={fill} fill="currentColor" />}
				</g>
			</svg>
		)
	}
}

// Built once: a new component type per render would remount the icons
const arrowIcons = (side: ArrowSide) => ({
	none: arrowIcon(side, 'none'),
	arrow: arrowIcon(side, 'arrow'),
	triangle: arrowIcon(side, 'triangle'),
	circle: arrowIcon(side, 'circle'),
	diamond: arrowIcon(side, 'diamond'),
	bar: arrowIcon(side, 'bar')
})
export const ARROW_ICONS = { start: arrowIcons('start'), end: arrowIcons('end') }

/** A thick stroke between the same two points, so that only the cap differs */
function capIcon(cap: LineCap) {
	// biome-ignore lint/correctness/noComponentHookFactories: called only at module level, below
	return function CapIcon(props: React.SVGAttributes<SVGElement>) {
		return (
			<svg viewBox="0 0 20 20" width="1em" height="1em" aria-hidden {...props}>
				<path d="M6 10H14" stroke="currentColor" strokeWidth={8} strokeLinecap={cap} />
			</svg>
		)
	}
}

const CAP_ICONS = { butt: capIcon('butt'), round: capIcon('round'), square: capIcon('square') }

// vim: ts=4
