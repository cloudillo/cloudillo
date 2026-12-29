// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * What the canvas shows of the selected step, in the fixed layer: its camera, the badges of the
 * objects it changes, and the path of the selected one
 */

import * as React from 'react'

import type { CameraPlace } from '../animation/camera'
import type { Bounds, ObjectId, StoredChange, ViewNode } from '../crdt'
import {
	cameraKey,
	changeKey,
	createPositionDoc,
	getAbsoluteBounds,
	getCameraAt,
	getObject,
	updateEntry
} from '../crdt'
import type { TempObjectState } from '../hooks/useObjectDrag'
import type { UsePrezilloDocumentResult } from '../hooks/usePrezilloDocument'
import type { useStepEditing } from '../hooks/useStepEditing'
import { CameraFrame } from './handles/CameraFrame'
import { MotionPathHandle } from './handles/MotionPathHandle'
import { StepBadges } from './StepBadges'

export interface StepCanvasLayerProps {
	prezillo: Pick<
		UsePrezilloDocumentResult,
		'yDoc' | 'baseDoc' | 'edit' | 'nudgeKey' | 'activeStepId'
	>
	view: ViewNode | null | undefined
	stepEditing: Pick<
		ReturnType<typeof useStepEditing>,
		'activeStepNumber' | 'stepObjects' | 'stepCamera' | 'stepChanges' | 'stepEffects'
	>
	/** The running drag, resize or rotation */
	temp: TempObjectState | null
	/** The only selected object, and where the selection is, in canvas coordinates */
	selected: { id: ObjectId; pivotX: number; pivotY: number } | null
	selectionBounds: Bounds | null
	selectedIds: ReadonlySet<ObjectId>
	/** No tool or mode of the canvas is active */
	badgesInteractive: boolean
	cameraEditable: boolean
	motionEnabled: boolean
	coarsePointer: boolean
	/** A drag of a handle ended: its click must not clear the selection */
	onHandleDragEnd: () => void
	onHandleClick: (e: React.MouseEvent) => void
	/** A click on the badge of an object */
	onSelectObject: (e: React.MouseEvent, id: ObjectId) => void
}

export function StepCanvasLayer({
	prezillo,
	view,
	stepEditing: { activeStepNumber, stepObjects, stepCamera, stepChanges, stepEffects },
	temp,
	selected,
	selectionBounds,
	selectedIds,
	badgesInteractive,
	cameraEditable,
	motionEnabled,
	coarsePointer,
	onHandleDragEnd,
	onHandleClick,
	onSelectObject
}: StepCanvasLayerProps) {
	const { yDoc, baseDoc, activeStepId } = prezillo

	function writeCamera(stepId: string, place: CameraPlace, mergeKey?: symbol) {
		prezillo.edit(() => updateEntry(yDoc, baseDoc, cameraKey(stepId), place), mergeKey)
	}

	const selectedChange = selected ? stepChanges?.get(selected.id) : undefined

	/** How the selected object moves at the step: its pivot before and after */
	function getMotion() {
		if (
			!motionEnabled ||
			!selected ||
			!selectionBounds ||
			!selectedChange ||
			!view ||
			!activeStepId
		)
			return
		const { id, pivotX, pivotY } = selected
		const before = createPositionDoc(baseDoc, view.id, activeStepNumber - 1)
		const bounds = getAbsoluteBounds(before, id)
		const object = getObject(before, id)
		if (!bounds || !object) return
		const from: [number, number] = [
			bounds.x + bounds.width * object.pivotX,
			bounds.y + bounds.height * object.pivotY
		]
		const to: [number, number] = [
			selectionBounds.x + selectionBounds.width * pivotX,
			selectionBounds.y + selectionBounds.height * pivotY
		]
		// A change of size alone can move it by a rounding error
		if (Math.hypot(to[0] - from[0], to[1] - from[1]) < 0.5) return
		return { key: changeKey(activeStepId, id), from, to }
	}
	const motion = getMotion()

	function writeBend(key: string, p: StoredChange['p'], mergeKey?: symbol) {
		prezillo.edit(() => updateEntry(yDoc, baseDoc, key, { p }), mergeKey)
	}

	return (
		<>
			{/* Below the camera, whose corner handles win where they overlap */}
			{stepObjects.length > 0 && (
				<StepBadges
					objects={stepObjects}
					changes={stepChanges}
					effects={stepEffects}
					selectedIds={selectedIds}
					temp={temp}
					interactive={badgesInteractive}
					coarsePointer={coarsePointer}
					onSelect={onSelectObject}
				/>
			)}
			{view && activeStepId && stepCamera && (
				<g onClick={onHandleClick}>
					<CameraFrame
						key={activeStepId}
						view={view}
						camera={stepCamera}
						previous={getCameraAt(baseDoc, view.id, activeStepNumber - 1)}
						editable={cameraEditable}
						coarsePointer={coarsePointer}
						onDragEnd={(place) => {
							onHandleDragEnd()
							if (place) writeCamera(activeStepId, place)
						}}
						onKeyChange={(place, repeat) =>
							writeCamera(activeStepId, place, prezillo.nudgeKey(repeat))
						}
					/>
				</g>
			)}
			{motion && (
				<g onClick={onHandleClick}>
					<MotionPathHandle
						key={motion.key}
						from={motion.from}
						to={motion.to}
						bend={selectedChange?.p}
						coarsePointer={coarsePointer}
						onDragEnd={(bend) => {
							onHandleDragEnd()
							if (bend) writeBend(motion.key, bend.p)
						}}
						onChange={(p, repeat) =>
							writeBend(motion.key, p, prezillo.nudgeKey(repeat))
						}
					/>
				</g>
			)}
		</>
	)
}

// vim: ts=4
