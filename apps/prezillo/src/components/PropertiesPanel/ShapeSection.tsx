// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { NumberInput, PropertySection } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type { PrezilloObject } from '../../crdt'
import { updateObject } from '../../crdt'
import { commonValue, MIXED, type SelectionProps, useSelectionEdit } from './common-value'
import { InheritMarker } from './InheritMarker'

type RectObject = Extract<PrezilloObject, { type: 'rect' }>

export type ShapeSectionProps = SelectionProps

/** Corner radius; renders only if every object is a rectangle */
export function ShapeSection({ doc, yDoc, objects, onNotice }: ShapeSectionProps) {
	const { t } = useTranslation()
	const rects = objects.filter((object): object is RectObject => object.type === 'rect')
	const { overrideEach, groupMarker } = useSelectionEdit({ doc, yDoc, objects: rects, onNotice })

	if (rects.length === 0 || rects.length < objects.length) return null

	const radius = commonValue(rects, ({ cornerRadius }) => cornerRadius ?? 0)

	return (
		<PropertySection title={t('Shape')} persistKey="shape">
			<div className="c-property-row">
				<NumberInput
					prefix={t('Radius')}
					aria-label={t('Radius')}
					value={
						radius === MIXED ? undefined : Array.isArray(radius) ? radius[0] : radius
					}
					placeholder={radius === MIXED ? t('Mixed') : undefined}
					onChange={(value) =>
						overrideEach(
							'cornerRadius',
							({ id }) =>
								updateObject(yDoc, doc, id, { cornerRadius: Math.max(0, value) }),
							'cornerRadius'
						)
					}
					min={0}
					step={1}
				/>
				<InheritMarker kind="appearance" {...groupMarker('cornerRadius')} />
			</div>
		</PropertySection>
	)
}

// vim: ts=4
