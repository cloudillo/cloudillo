// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Hook for object drag interaction (pointer-based drag with snapping and page transfer)
 */

import * as React from 'react'
import { computeGrabPoint, type SvgCanvasContext, type UseSnappingReturn } from 'react-svg-canvas'

import { clearEditingState, setEditingState } from '../awareness'
import type { ObjectId, PrezilloObject, TemplateId, ViewId } from '../crdt'
import {
	addObjectToTemplate,
	detachInstance,
	findViewAtPoint,
	getAbsoluteBounds,
	getStackedObjects,
	getViewOrigin,
	isInstance,
	isLocked,
	isPropertyGroupLocked,
	removeObjectFromTemplate,
	updateObjectPageAssociation,
	updateObjectPosition
} from '../crdt'
import { toStoredPosition } from '../utils/stored-position'
import type { UsePrezilloDocumentResult } from './usePrezilloDocument'
import type { TemplateLayout } from './useTemplateLayout'

type CanvasObject = PrezilloObject & {
	_templateId?: TemplateId
	_isPrototype?: boolean
}

export interface StackedObjectInfo {
	id: ObjectId
	startX: number
	startY: number
	width: number
	height: number
	pageOffset?: { x: number; y: number }
}

export interface DragState {
	objectId: ObjectId
	startX: number
	startY: number
	objectStartX: number
	objectStartY: number
	// Stacked objects that should move together with the primary object
	stackedObjects?: StackedObjectInfo[]
}

export interface TempObjectState {
	objectId: ObjectId
	x: number
	y: number
	width: number
	height: number
	rotation?: number
	pivotX?: number
	pivotY?: number
	// Additional objects being dragged together (stacked objects)
	stackedObjects?: Array<{
		objectId: ObjectId
		x: number
		y: number
		width: number
		height: number
	}>
}

/** Screen px a press must travel before it is a drag rather than a click */
export const DRAG_SLOP_PX = 3

/** Calls `onDrag` once, when the pointer pressed by `start` has moved past DRAG_SLOP_PX */
export function onceDragged(
	start: Pick<PointerEvent, 'clientX' | 'clientY' | 'pointerId'>,
	onDrag: () => void
) {
	const { clientX, clientY, pointerId } = start
	const handleMove = (e: PointerEvent) => {
		if (e.pointerId !== pointerId) return
		if (Math.hypot(e.clientX - clientX, e.clientY - clientY) <= DRAG_SLOP_PX) return
		stop()
		onDrag()
	}
	const handleEnd = (e: PointerEvent) => {
		if (e.pointerId === pointerId) stop()
	}
	function stop() {
		window.removeEventListener('pointermove', handleMove)
		window.removeEventListener('pointerup', handleEnd)
		window.removeEventListener('pointercancel', handleEnd)
	}
	window.addEventListener('pointermove', handleMove)
	window.addEventListener('pointerup', handleEnd)
	window.addEventListener('pointercancel', handleEnd)
}

/** Called once per gesture that a template lock blocks, not for a click */
export type TemplateLockBlockedFn = (id: ObjectId, group: 'position' | 'size' | 'rotation') => void

export interface UseObjectDragOptions {
	prezillo: UsePrezilloDocumentResult
	isReadOnly: boolean
	/** A canvas mode is active: the selected object stays put */
	modeActive?: boolean
	onTemplateLockBlocked?: TemplateLockBlockedFn
	canvasObjects: CanvasObject[]
	canvasContextRef: React.RefObject<SvgCanvasContext | null>
	templateLayouts: Map<TemplateId, TemplateLayout>
	// Snapping
	snapDragRef: React.RefObject<UseSnappingReturn['snapDrag'] | null>
	clearSnaps: () => void
	grabPointRef: React.MutableRefObject<{ x: number; y: number }>
	// Interaction tracking
	justFinishedInteractionRef: React.MutableRefObject<boolean>
	// Shared temp state (for visual feedback during interactions)
	setTempObjectState: React.Dispatch<React.SetStateAction<TempObjectState | null>>
}

export interface UseObjectDragResult {
	dragState: DragState | null
	setDragState: React.Dispatch<React.SetStateAction<DragState | null>>
	handleObjectPointerDown: (
		e: React.PointerEvent,
		objectId: ObjectId,
		options?: {
			grabPointOverride?: { x: number; y: number }
			/** Skip the "select first" check and force start dragging immediately */
			forceStartDrag?: boolean
		}
	) => void
}

export function useObjectDrag({
	prezillo,
	isReadOnly,
	modeActive,
	onTemplateLockBlocked,
	canvasObjects,
	canvasContextRef,
	templateLayouts,
	snapDragRef,
	clearSnaps,
	grabPointRef,
	justFinishedInteractionRef,
	setTempObjectState
}: UseObjectDragOptions): UseObjectDragResult {
	// Find template at canvas point (for direct template editing)
	const findTemplateAtPoint = React.useCallback(
		(canvasX: number, canvasY: number): TemplateId | null => {
			for (const [templateId, layout] of templateLayouts) {
				if (
					canvasX >= layout.x &&
					canvasX <= layout.x + layout.width &&
					canvasY >= layout.y &&
					canvasY <= layout.y + layout.height
				) {
					return templateId
				}
			}
			return null
		},
		[templateLayouts]
	)
	const [dragState, setDragState] = React.useState<DragState | null>(null)

	const handleObjectPointerDown = React.useCallback(
		(
			e: React.PointerEvent,
			objectId: ObjectId,
			options?: {
				grabPointOverride?: { x: number; y: number }
				forceStartDrag?: boolean
			}
		) => {
			const { grabPointOverride, forceStartDrag } = options ?? {}
			// Don't allow drag in read-only mode
			if (isReadOnly) return

			// Only handle primary button (left mouse or touch)
			if (e.button !== 0) return

			// Don't start drag if using a tool
			if (prezillo.activeTool) return

			e.stopPropagation()
			e.preventDefault()

			// Auto-switch to object's page if clicking on an object from a different page
			prezillo.autoSwitchToObjectPage(objectId)

			const obj = prezillo.doc.o.get(objectId)
			if (!obj) return

			// Block drag for locked template instance position
			if (
				isInstance(prezillo.doc, objectId) &&
				isPropertyGroupLocked(prezillo.doc, objectId, 'position')
			) {
				// Explain it, but only where a drag would have started otherwise
				if (
					(forceStartDrag || prezillo.selectedIds.has(objectId)) &&
					!isLocked(prezillo.doc, objectId) &&
					!modeActive
				) {
					onceDragged(e, () => {
						// The click that ends the gesture must not clear the selection
						justFinishedInteractionRef.current = true
						onTemplateLockBlocked?.(objectId, 'position')
					})
				}
				return
			}

			// Get object from canvasObjects which has global canvas coordinates
			const canvasObj = canvasObjects.find((o) => o.id === objectId)
			if (!canvasObj) return

			// Use global canvas coordinates from canvasObjects
			const xy: [number, number] = [canvasObj.x, canvasObj.y]
			const wh: [number, number] = [canvasObj.width, canvasObj.height]

			// Track offsets for converting back to stored coords when saving
			let prototypeTemplateOffset: { x: number; y: number } | undefined
			let pageOffset: { x: number; y: number } | undefined
			let originalTemplateId: TemplateId | undefined

			// Check if this is a prototype object on a template frame
			if (canvasObj._isPrototype && canvasObj._templateId) {
				originalTemplateId = canvasObj._templateId
				const layout = templateLayouts.get(canvasObj._templateId)
				if (layout) {
					prototypeTemplateOffset = { x: layout.x, y: layout.y }
				}
			}

			// Check if this is a page-relative object (needs offset conversion when saving)
			if (obj.vi) {
				pageOffset = getViewOrigin(prezillo.doc, obj.vi)
			}

			// Get SVG element and canvas context for zoom-aware coordinate transformation
			const svgElement = (e.target as SVGElement).ownerSVGElement
			if (!svgElement) return

			const canvasCtx = canvasContextRef.current
			if (!canvasCtx?.translateTo) return

			// Get SVG-relative client coordinates, then transform through canvas zoom
			const rect = svgElement.getBoundingClientRect()
			const [svgX, svgY] = canvasCtx.translateTo(e.clientX - rect.left, e.clientY - rect.top)
			const svgPoint = { x: svgX, y: svgY }

			// Check if object was already selected BEFORE any selection changes
			const wasAlreadySelected = prezillo.selectedIds.has(objectId)

			// Select the object if not already selected
			// selectObject automatically handles template/page selection
			// Skip this check if forceStartDrag is true (e.g., dragging from edit mode)
			if (!wasAlreadySelected && !forceStartDrag) {
				const addToSelection = e.shiftKey || e.ctrlKey || e.metaKey
				prezillo.selectObject(objectId, addToSelection)
				// Set flag to prevent canvas click from immediately clearing selection
				justFinishedInteractionRef.current = true
				// Don't start drag - just selected the object
				return
			}

			// A locked object can be selected (to unlock it), but not dragged
			if (isLocked(prezillo.doc, objectId)) return

			// After the selection above: pressing another object ends the mode
			if (modeActive) return

			// Calculate stacked objects (unless Alt key is held to bypass)
			const stackedObjects: StackedObjectInfo[] = []
			if (!e.altKey) {
				const stackedIds = getStackedObjects(prezillo.doc, objectId)
				for (const id of stackedIds) {
					const bounds = getAbsoluteBounds(prezillo.doc, id)
					if (!bounds) continue
					const stackedObj = prezillo.doc.o.get(id)
					// Calculate page offset for stacked object if it's page-relative
					let stackedPageOffset: { x: number; y: number } | undefined
					if (stackedObj?.vi) {
						stackedPageOffset = getViewOrigin(prezillo.doc, stackedObj.vi)
					}
					stackedObjects.push({
						id,
						startX: bounds.x,
						startY: bounds.y,
						width: bounds.width,
						height: bounds.height,
						pageOffset: stackedPageOffset
					})
				}
			}

			const initialDragState = {
				objectId,
				startX: svgPoint.x,
				startY: svgPoint.y,
				objectStartX: xy[0],
				objectStartY: xy[1],
				objectWidth: wh[0],
				objectHeight: wh[1],
				prototypeTemplateOffset,
				originalTemplateId,
				pageOffset,
				stackedObjects
			}

			// Calculate grab point for snap weighting (normalized 0-1)
			// Use override if provided, otherwise compute from click position
			if (grabPointOverride) {
				grabPointRef.current = grabPointOverride
			} else {
				grabPointRef.current = computeGrabPoint(
					{ x: svgPoint.x, y: svgPoint.y },
					{
						x: xy[0],
						y: xy[1],
						width: wh[0],
						height: wh[1],
						rotation: obj.r || 0
					}
				)
			}

			// Track current position for final commit (mutable to avoid stale closure)
			let currentX = xy[0]
			let currentY = xy[1]

			setDragState(initialDragState)

			// Initialize temp state (including stacked objects)
			setTempObjectState({
				objectId,
				x: xy[0],
				y: xy[1],
				width: wh[0],
				height: wh[1],
				stackedObjects: stackedObjects.map((so) => ({
					objectId: so.id,
					x: so.startX,
					y: so.startY,
					width: so.width,
					height: so.height
				}))
			})

			// Handle drag with window events for smooth dragging
			const handlePointerMove = (moveEvent: PointerEvent) => {
				const ctx = canvasContextRef.current
				if (!ctx?.translateTo) return

				// Transform screen coords to canvas coords (zoom-aware)
				const rect = svgElement.getBoundingClientRect()
				const [moveX, moveY] = ctx.translateTo(
					moveEvent.clientX - rect.left,
					moveEvent.clientY - rect.top
				)

				const dx = moveX - initialDragState.startX
				const dy = moveY - initialDragState.startY

				// Calculate proposed position before snapping
				const proposedX = initialDragState.objectStartX + dx
				const proposedY = initialDragState.objectStartY + dy

				// Apply snapping (use ref to get latest config)
				const snapResult = snapDragRef.current?.({
					bounds: {
						x: proposedX,
						y: proposedY,
						width: initialDragState.objectWidth,
						height: initialDragState.objectHeight,
						rotation: obj.r || 0,
						pivotX: obj.pv?.[0] ?? 0.5,
						pivotY: obj.pv?.[1] ?? 0.5
					},
					objectId: initialDragState.objectId,
					delta: { x: dx, y: dy },
					grabPoint: grabPointRef.current,
					excludeIds: new Set([initialDragState.objectId])
				})

				currentX = snapResult?.position.x ?? proposedX
				currentY = snapResult?.position.y ?? proposedY

				// Calculate delta from start position
				const deltaX = currentX - initialDragState.objectStartX
				const deltaY = currentY - initialDragState.objectStartY

				const stackedTargets = initialDragState.stackedObjects.map((so) => ({
					id: so.id,
					x: so.startX + deltaX,
					y: so.startY + deltaY,
					width: so.width,
					height: so.height
				}))

				// Update local temp state (visual only) - including stacked objects
				setTempObjectState({
					objectId: initialDragState.objectId,
					x: currentX,
					y: currentY,
					width: initialDragState.objectWidth,
					height: initialDragState.objectHeight,
					stackedObjects: stackedTargets.map(({ id, ...bounds }) => ({
						objectId: id,
						...bounds
					}))
				})

				// Broadcast to other clients via awareness
				if (prezillo.live) {
					setEditingState(
						prezillo.live,
						initialDragState.objectId,
						'drag',
						currentX,
						currentY,
						initialDragState.objectWidth,
						initialDragState.objectHeight,
						undefined,
						stackedTargets
					)
				}
			}

			const handlePointerUp = () => {
				// Only commit to CRDT if position actually changed
				if (
					currentX !== initialDragState.objectStartX ||
					currentY !== initialDragState.objectStartY
				) {
					// Calculate delta for stacked objects
					const deltaX = currentX - initialDragState.objectStartX
					const deltaY = currentY - initialDragState.objectStartY

					const saved = toStoredPosition({ x: currentX, y: currentY }, initialDragState)

					// One edit, so one undo step: the positions, then any template or page change
					prezillo.edit(() => {
						// Update primary object
						updateObjectPosition(
							prezillo.yDoc,
							prezillo.doc,
							initialDragState.objectId,
							saved.x,
							saved.y
						)

						// Update all stacked objects
						if (initialDragState.stackedObjects) {
							for (const stackedObj of initialDragState.stackedObjects) {
								const stackedSaved = toStoredPosition(
									{
										x: stackedObj.startX + deltaX,
										y: stackedObj.startY + deltaY
									},
									stackedObj
								)
								updateObjectPosition(
									prezillo.yDoc,
									prezillo.doc,
									stackedObj.id,
									stackedSaved.x,
									stackedSaved.y
								)
							}
						}

						// Check if object should transfer to a template or different page
						const obj = prezillo.doc.o.get(initialDragState.objectId)
						if (obj) {
							const currentPageId = obj.vi as ViewId | undefined
							// The box as shown, for its center
							const objBounds = getAbsoluteBounds(
								prezillo.doc,
								initialDragState.objectId
							)
							if (objBounds) {
								const { width: objWidth, height: objHeight } = objBounds

								const centerX = currentX + objWidth / 2
								const centerY = currentY + objHeight / 2

								// Check if dropped on a template frame (convert to prototype)
								const templateAtDrop = findTemplateAtPoint(centerX, centerY)
								if (templateAtDrop) {
									// Templates have no steps: back to *Slide*
									prezillo.setActiveStepId(null)
									// Check if this is the same template we started from
									if (initialDragState.originalTemplateId === templateAtDrop) {
										// Same template - position already updated, nothing more to do
									} else {
										// Moving to a different template (or from non-template to template)

										// If object was a prototype on another template, remove it first
										if (initialDragState.originalTemplateId) {
											removeObjectFromTemplate(
												prezillo.yDoc,
												prezillo.baseDoc,
												initialDragState.originalTemplateId,
												initialDragState.objectId,
												{ deleteObject: false, deleteInstances: true }
											)
										}

										// If object is an instance, detach it first
										if (obj.proto) {
											detachInstance(
												prezillo.yDoc,
												prezillo.baseDoc,
												initialDragState.objectId
											)
										}

										// Convert to template-relative coordinates
										const layout = templateLayouts.get(templateAtDrop)!
										const relX = currentX - layout.x
										const relY = currentY - layout.y

										// Update position to template-relative
										updateObjectPosition(
											prezillo.yDoc,
											prezillo.baseDoc,
											initialDragState.objectId,
											relX,
											relY
										)

										// Add to new template (converts to prototype)
										addObjectToTemplate(
											prezillo.yDoc,
											prezillo.baseDoc,
											templateAtDrop,
											initialDragState.objectId
										)
									}
								} else {
									// Dropped outside any template frame
									// If this was a prototype, remove it from its template
									if (initialDragState.originalTemplateId) {
										// Delete all instances and remove prototype from template
										removeObjectFromTemplate(
											prezillo.yDoc,
											prezillo.doc,
											initialDragState.originalTemplateId,
											initialDragState.objectId,
											{ deleteObject: false, deleteInstances: true }
										)

										// 2. Then update prototype position to global coords
										updateObjectPosition(
											prezillo.yDoc,
											prezillo.doc,
											initialDragState.objectId,
											currentX,
											currentY
										)
									}

									// At a step a drag is a movement, also off the slide. Read now: a
									// peer may have deleted the step during the drag
									const step = prezillo.activeStepId
										? prezillo.baseDoc.sp.get(prezillo.activeStepId)
										: undefined
									const isStepMove =
										step !== undefined && step.v === currentPageId

									// Find which page the center is now in
									const newPageId = isStepMove
										? currentPageId
										: findViewAtPoint(prezillo.doc, centerX, centerY)

									// If page changed, update association
									if (newPageId !== currentPageId) {
										updateObjectPageAssociation(
											prezillo.yDoc,
											prezillo.doc,
											initialDragState.objectId,
											newPageId,
											{
												preserveGlobalPosition: true
											}
										)
									}
								}
							}
						}
					})
				}

				// Commit first, clear second, so peers see no jump back
				if (prezillo.live) {
					clearEditingState(prezillo.live)
				}

				// Clear snapping state
				clearSnaps()

				// Clear local state
				setDragState(null)
				setTempObjectState(null)
				window.removeEventListener('pointermove', handlePointerMove)
				window.removeEventListener('pointerup', handlePointerUp)

				// Re-enable text selection after drag
				document.body.style.userSelect = ''

				// Prevent canvas click from clearing selection immediately after drag
				justFinishedInteractionRef.current = true
			}

			// Prevent text selection during drag
			document.body.style.userSelect = 'none'

			window.addEventListener('pointermove', handlePointerMove)
			window.addEventListener('pointerup', handlePointerUp)
		},
		[
			isReadOnly,
			modeActive,
			onTemplateLockBlocked,
			prezillo.activeTool,
			prezillo.autoSwitchToObjectPage,
			prezillo.doc,
			prezillo.baseDoc,
			prezillo.activeStepId,
			prezillo.setActiveStepId,
			canvasObjects,
			canvasContextRef,
			templateLayouts,
			prezillo.selectedIds,
			prezillo.selectObject,
			grabPointRef,
			snapDragRef,
			prezillo.live,
			prezillo.yDoc,
			prezillo.edit,
			findTemplateAtPoint,
			clearSnaps,
			justFinishedInteractionRef,
			setTempObjectState
		]
	)

	return {
		dragState,
		setDragState,
		handleObjectPointerDown
	}
}

// vim: ts=4
