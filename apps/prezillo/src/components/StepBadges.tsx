// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { rotatePoint, useSvgCanvas } from 'react-svg-canvas'

import type { getEntries, ObjectId, PrezilloObject, StoredChange } from '../crdt'
import type { TempObjectState } from '../hooks/useObjectDrag'
import { IcAnimated } from '../icons'
import { effectName } from './PropertiesPanel/AnimationSection'
import { STEP_COLOR } from './ViewFrame'

/** Screen px from the object's corner, clear of its resize handle */
const OFFSET = 14
const ICON_SIZE = 12

export interface StepBadgesProps {
	/** Objects the selected step changes, in canvas coordinates */
	objects: PrezilloObject[]
	/** What it does with them */
	changes: ReadonlyMap<string, StoredChange> | undefined
	effects: ReturnType<typeof getEntries>['effects'] | undefined
	/** They have no badge: their handles are there, and the panel shows the animation */
	selectedIds: ReadonlySet<ObjectId>
	/** The running drag, resize or rotation */
	temp: TempObjectState | null
	/** Whether the badges take the pointer */
	interactive: boolean
	coarsePointer: boolean
	onSelect: (e: React.MouseEvent, id: ObjectId) => void
}

/**
 * Stars on the objects a step changes; for the fixed layer of the canvas. A click selects the
 * object. Hidden from assistive technology: the canvas and the timeline select by keyboard.
 */
export function StepBadges({
	objects,
	changes,
	effects,
	selectedIds,
	temp,
	interactive,
	coarsePointer,
	onSelect
}: StepBadgesProps) {
	const { t } = useTranslation()
	const { translateFrom } = useSvgCanvas()
	return (
		<g pointerEvents={interactive ? undefined : 'none'} aria-hidden="true">
			{objects.map((object) => {
				if (selectedIds.has(object.id)) return null
				const own = temp?.objectId === object.id ? temp : undefined
				const { x, y, width, height } =
					own ?? temp?.stackedObjects?.find((s) => s.objectId === object.id) ?? object
				const corner = rotatePoint(
					{ x: x + width, y },
					{
						x: x + width * (own?.pivotX ?? object.pivotX ?? 0.5),
						y: y + height * (own?.pivotY ?? object.pivotY ?? 0.5)
					},
					own?.rotation ?? object.rotation ?? 0
				)
				const [cornerX, cornerY] = translateFrom(corner.x, corner.y)
				const cx = cornerX + OFFSET
				const cy = cornerY - OFFSET
				return (
					<g
						key={object.id}
						className="canvas-step-badge"
						onPointerDown={(e) => {
							// No marquee; the other buttons still pan and open the menu
							if (e.button === 0) e.stopPropagation()
						}}
						onClick={(e) => onSelect(e, object.id)}
					>
						<title>
							{[
								...(changes?.has(object.id) ? [t('Change')] : []),
								...(effects?.get(object.id) ?? []).map(({ effect }) =>
									effectName(t, effect)
								)
							].join(', ')}
						</title>
						<circle cx={cx} cy={cy} r={coarsePointer ? 22 : 12} fill="transparent" />
						<circle
							cx={cx}
							cy={cy}
							r={10}
							fill={STEP_COLOR}
							stroke="#ffffff"
							strokeWidth={1.5}
						/>
						<IcAnimated
							x={cx - ICON_SIZE / 2}
							y={cy - ICON_SIZE / 2}
							size={ICON_SIZE}
							color="#ffffff"
						/>
					</g>
				)
			})}
		</g>
	)
}

// vim: ts=4
