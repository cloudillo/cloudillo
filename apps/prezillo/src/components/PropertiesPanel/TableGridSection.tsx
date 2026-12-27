// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * TableGridSection - Properties panel section for table grid configuration
 */

import { NumberInput, PropertySection } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type * as Y from 'yjs'

import type { ObjectId, TableGridObject, YPrezilloDocument } from '../../crdt'
import { updateObject } from '../../crdt'
import { useLockableProperty } from '../../hooks'
import { InheritMarker } from './InheritMarker'

export interface TableGridSectionProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	object: TableGridObject
}

export function TableGridSection({ doc, yDoc, object }: TableGridSectionProps) {
	const { t } = useTranslation()
	const objectId = object.id as ObjectId
	const grid = useLockableProperty(yDoc, doc, objectId, 'tableGrid')

	function setCount(key: 'cols' | 'rows', value: number) {
		const count = Math.max(1, Math.min(20, Math.round(value)))
		grid.editUnlocking(
			() => updateObject(yDoc, doc, objectId, { [key]: count }),
			`${objectId}:${key}`
		)
	}

	return (
		<PropertySection title={t('Grid')} persistKey="grid">
			<div className="c-property-row">
				<NumberInput
					prefix={t('Columns')}
					aria-label={t('Columns')}
					value={object.cols}
					onChange={(value) => setCount('cols', value)}
					min={1}
					max={20}
					step={1}
				/>
				<NumberInput
					prefix={t('Rows')}
					aria-label={t('Rows')}
					value={object.rows}
					onChange={(value) => setCount('rows', value)}
					min={1}
					max={20}
					step={1}
				/>
				<InheritMarker
					kind="appearance"
					isInstance={grid.isInstance}
					isLocked={grid.isLocked}
					onReset={grid.handleReset}
				/>
			</div>
		</PropertySection>
	)
}

// vim: ts=4
