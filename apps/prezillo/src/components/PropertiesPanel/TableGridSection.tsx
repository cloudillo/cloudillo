// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * TableGridSection - Properties panel section for table grid configuration
 */

import { NumberInput, PropertyField, PropertySection } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import type * as Y from 'yjs'

import type { ObjectId, TableGridObject, YPrezilloDocument } from '../../crdt'
import { updateObject } from '../../crdt'
import { useEdit } from '../../hooks/useEdit'

export interface TableGridSectionProps {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	object: TableGridObject
}

export function TableGridSection({ doc, yDoc, object }: TableGridSectionProps) {
	const { t } = useTranslation()
	const edit = useEdit()
	const objectId = object.id as ObjectId

	const handleColsChange = React.useCallback(
		(cols: number) => {
			const newCols = Math.max(1, Math.min(20, Math.round(cols)))
			edit(() => updateObject(yDoc, doc, objectId, { cols: newCols }), `${objectId}:cols`)
		},
		[edit, yDoc, doc, objectId]
	)

	const handleRowsChange = React.useCallback(
		(rows: number) => {
			const newRows = Math.max(1, Math.min(20, Math.round(rows)))
			edit(() => updateObject(yDoc, doc, objectId, { rows: newRows }), `${objectId}:rows`)
		},
		[edit, yDoc, doc, objectId]
	)

	return (
		<PropertySection title={t('Grid')} defaultExpanded>
			<PropertyField label={t('Columns')} labelWidth={60}>
				<NumberInput
					value={object.cols}
					onChange={handleColsChange}
					min={1}
					max={20}
					step={1}
				/>
			</PropertyField>
			<PropertyField label={t('Rows')} labelWidth={60}>
				<NumberInput
					value={object.rows}
					onChange={handleRowsChange}
					min={1}
					max={20}
					step={1}
				/>
			</PropertyField>
		</PropertySection>
	)
}

// vim: ts=4
