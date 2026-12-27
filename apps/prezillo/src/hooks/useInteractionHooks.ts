// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Hook for resize/rotate/pivot interaction configuration
 *
 * Wraps react-svg-canvas's useResizable, useRotatable, and usePivotDrag
 * with prezillo-specific CRDT commit logic, awareness broadcasting,
 * and canvas coordinate transforms.
 */

import { type Bounds, calculateArcRadius, refitHeight } from '@cloudillo/canvas-tools'
import * as React from 'react'
import {
	DEFAULT_PIVOT_SNAP_POINTS,
	DEFAULT_PIVOT_SNAP_THRESHOLD,
	type Point,
	type ResizeHandle,
	type SvgCanvasContext,
	type UseSnappingReturn,
	usePivotDrag,
	useResizable,
	useRotatable
} from 'react-svg-canvas'

import { clearEditingState, setEditingState } from '../awareness'
import type { ObjectId, PrezilloObject, TemplateId } from '../crdt'
import {
	effectiveHeight,
	getResolvedWh,
	getViewOrigin,
	isInstance,
	isLocked,
	isPropertyGroupLocked,
	resizeObject,
	updateObjectPivot,
	updateObjectRotation
} from '../crdt'
import { toStoredPosition } from '../utils/stored-position'
import { onceDragged, type TemplateLockBlockedFn, type TempObjectState } from './useObjectDrag'
import type { UsePrezilloDocumentResult } from './usePrezilloDocument'
import type { UseSnapSettingsResult } from './useSnappingConfig'
import type { TemplateLayout } from './useTemplateLayout'

/**
 * Extended canvas object type (with template metadata)
 */
type CanvasObject = PrezilloObject & {
	_templateId?: TemplateId
	_isPrototype?: boolean
}

/**
 * Stored selection with offset info for coordinate conversion
 */
export interface StoredSelection {
	id: ObjectId
	bounds: { x: number; y: number; width: number; height: number }
	rotation: number
	pivotX: number
	pivotY: number
	pageOffset?: { x: number; y: number }
	prototypeTemplateOffset?: { x: number; y: number }
}

/**
 * Ref type for capturing interaction start state
 */
export type InteractionStartRef = React.MutableRefObject<StoredSelection | null>

export interface UseInteractionHooksOptions {
	prezillo: UsePrezilloDocumentResult
	canvasObjects: CanvasObject[]
	canvasContextRef: React.MutableRefObject<SvgCanvasContext | null>
	canvasScale: number
	templateLayouts: Map<TemplateId, TemplateLayout>
	snapSettings: UseSnapSettingsResult
	snapResizeRef: React.MutableRefObject<UseSnappingReturn['snapResize'] | null>
	clearSnaps: () => void
	isReadOnly: boolean
	/** A canvas mode is active: no resize or rotation */
	modeActive?: boolean
	/** Makes the writes of the active mode one undo step; the pivot is only written with it */
	modeMergeKey?: symbol
	onTemplateLockBlocked?: TemplateLockBlockedFn
	setTempObjectState: React.Dispatch<React.SetStateAction<TempObjectState | null>>
	justFinishedInteractionRef: React.MutableRefObject<boolean>
}

export interface UseInteractionHooksResult {
	// Shared state
	storedSelection: StoredSelection | null
	interactionStartRef: InteractionStartRef

	// Resize
	isResizing: boolean
	activeHandle: ResizeHandle | null
	handleResizeStart: (handle: ResizeHandle, e: React.PointerEvent) => void

	// Rotation
	rotationState: { isRotating: boolean; isInSnapZone: boolean }
	hookRotateStart: (e: React.PointerEvent) => void

	// Pivot
	pivotState: { isDragging: boolean; snappedPoint: Point | null }
	hookPivotDragStart: (e: React.PointerEvent) => void
}

export function useInteractionHooks({
	prezillo,
	canvasObjects,
	canvasContextRef,
	canvasScale,
	templateLayouts,
	snapSettings,
	snapResizeRef,
	clearSnaps,
	isReadOnly,
	modeActive = false,
	modeMergeKey,
	onTemplateLockBlocked,
	setTempObjectState,
	justFinishedInteractionRef
}: UseInteractionHooksOptions): UseInteractionHooksResult {
	// Ref to capture initial selection state at interaction start (prevents stale closure issues)
	const interactionStartRef = React.useRef<StoredSelection | null>(null)
	// Whether the pointer was dragged since the rotation started, not just clicked
	const hasRotatedRef = React.useRef(false)

	// Get canvas bounds for the single selected object (used by resize/rotate/pivot hooks)
	// Uses canvasObjects which has global canvas coordinates matching the rendering
	// Also includes offset info for converting back to stored coords when saving
	const storedSelection = React.useMemo(() => {
		if (prezillo.selectedIds.size !== 1) return null
		const id = Array.from(prezillo.selectedIds)[0]

		// Look up from canvasObjects to get global canvas coordinates
		const canvasObj = canvasObjects.find((o) => o.id === id)
		if (!canvasObj) return null

		// Calculate offsets for converting canvas coords back to stored coords
		let pageOffset: { x: number; y: number } | undefined
		let prototypeTemplateOffset: { x: number; y: number } | undefined

		// Check for prototype on template frame
		if (canvasObj._isPrototype && canvasObj._templateId) {
			const layout = templateLayouts.get(canvasObj._templateId)
			if (layout) {
				prototypeTemplateOffset = { x: layout.x, y: layout.y }
			}
		}

		// Check for page-relative object
		const stored = prezillo.doc.o.get(id)
		if (stored?.vi) {
			pageOffset = getViewOrigin(prezillo.doc, stored.vi)
		}

		return {
			id: id as ObjectId,
			bounds: {
				x: canvasObj.x,
				y: canvasObj.y,
				width: canvasObj.width,
				height: canvasObj.height
			},
			rotation: canvasObj.rotation ?? 0,
			pivotX: canvasObj.pivotX ?? 0.5,
			pivotY: canvasObj.pivotY ?? 0.5,
			// Offsets for converting back to stored coords when saving
			pageOffset,
			prototypeTemplateOffset
		}
	}, [prezillo.selectedIds, canvasObjects, templateLayouts, prezillo.doc.o, prezillo.doc.v])

	// Ref to access latest storedSelection from callbacks (avoids stale closure)
	const storedSelectionRef = React.useRef(storedSelection)
	storedSelectionRef.current = storedSelection

	// Compute aspect ratio for single image/qrcode/symbol/fixed-aspect document selection
	// This is used by useResizable for aspect-locked resize
	const selectionAspectRatio = React.useMemo(() => {
		if (prezillo.selectedIds.size !== 1) return undefined
		const id = Array.from(prezillo.selectedIds)[0]
		const stored = prezillo.doc.o.get(id)
		if (!stored) return undefined
		// Get dimensions using centralized prototype resolution
		const wh = getResolvedWh(prezillo.doc, stored)
		if (!wh) return undefined
		// 'I' = image type - preserve original aspect ratio
		if (stored.t === 'I') return wh[0] / wh[1]
		// 'Q' = qrcode type - always square (1:1)
		if (stored.t === 'Q') return 1
		// 'S' = symbol type - always square (1:1)
		if (stored.t === 'S') return 1
		// 'D' = document embed - a fixed-aspect source stored its natural size in `ar`
		if (stored.t === 'D' && stored.ar) return stored.ar[0] / stored.ar[1]
		return undefined
	}, [prezillo.selectedIds, prezillo.objects])

	// Compute corner aspect lock for drawn shapes (not images/qr/symbols which have explicit ratio)
	const cornerAspectLock = React.useMemo(() => {
		if (prezillo.selectedIds.size !== 1) return false
		const id = Array.from(prezillo.selectedIds)[0]
		const stored = prezillo.doc.o.get(id)
		if (!stored) return false
		const drawnTypes = new Set(['R', 'E', 'G', 'P', 'D'])
		return drawnTypes.has(stored.t)
	}, [prezillo.selectedIds, prezillo.objects])

	// Transform functions that use canvasContextRef (since hooks are outside SvgCanvas context)
	const translateToRef = React.useCallback(
		(x: number, y: number): [number, number] => {
			const ctx = canvasContextRef.current
			if (!ctx?.translateTo) return [x, y]
			return ctx.translateTo(x, y)
		},
		[canvasContextRef]
	)

	const translateFromRef = React.useCallback(
		(x: number, y: number): [number, number] => {
			const ctx = canvasContextRef.current
			if (!ctx?.translateFrom) return [x, y]
			return ctx.translateFrom(x, y)
		},
		[canvasContextRef]
	)

	// Custom transform for useResizable (takes clientX, clientY, element)
	const resizeTransformCoordinates = React.useCallback(
		(clientX: number, clientY: number, element: Element): { x: number; y: number } => {
			const ctx = canvasContextRef.current
			if (!ctx?.translateTo) {
				// Fallback to basic rect-based transform
				const rect = element.getBoundingClientRect()
				return { x: clientX - rect.left, y: clientY - rect.top }
			}
			const rect = element.getBoundingClientRect()
			const [x, y] = ctx.translateTo(clientX - rect.left, clientY - rect.top)
			return { x, y }
		},
		[canvasContextRef]
	)

	// The three hooks below ignore a gesture start when disabled
	const gesturesDisabled =
		isReadOnly || !storedSelection || isLocked(prezillo.doc, storedSelection.id)

	/**
	 * Whether the template locks what a gesture on a handle would change. If so, the press is used
	 * up here, and the callback runs once it turns into a drag.
	 */
	const blockedByTemplate = (
		e: React.PointerEvent,
		group: Parameters<TemplateLockBlockedFn>[1]
	): boolean => {
		const id = storedSelectionRef.current?.id
		if (!id || !isInstance(prezillo.doc, id)) return false
		if (!isPropertyGroupLocked(prezillo.doc, id, group)) return false
		e.preventDefault()
		e.stopPropagation()
		onceDragged(e, () => {
			// The click that ends the gesture must not clear the selection
			justFinishedInteractionRef.current = true
			onTemplateLockBlocked?.(id, group)
		})
		return true
	}

	/** Whether a resize changed the height, beyond the rounding of a rotated one */
	const heightChanged = (initial: StoredSelection, height: number) =>
		Math.abs(height - initial.bounds.height) > 0.01

	/**
	 * The dragged box as it shows: a new width alone rewraps the text, and a growing box follows it
	 * with the edge opposite the handle in place
	 */
	const fitResize = (initial: StoredSelection, handle: ResizeHandle, dragged: Bounds): Bounds => {
		const stored = prezillo.doc.o.get(initial.id)
		const height =
			stored && !heightChanged(initial, dragged.height)
				? effectiveHeight(prezillo.doc, initial.id, stored, dragged.width)
				: undefined
		if (height === undefined) return dragged
		const pivot = { x: initial.pivotX, y: initial.pivotY }
		const { x, y } = refitHeight(dragged, height, handle, pivot, initial.rotation)
		return { x, y, width: dragged.width, height }
	}

	// Resize hook - provides rotation-aware resize with snapping
	const {
		isResizing,
		activeHandle,
		handleResizeStart: startResize
	} = useResizable({
		bounds: storedSelection?.bounds ?? { x: 0, y: 0, width: 0, height: 0 },
		rotation: storedSelection?.rotation ?? 0,
		pivotX: storedSelection?.pivotX ?? 0.5,
		pivotY: storedSelection?.pivotY ?? 0.5,
		objectId: storedSelection?.id,
		snapResize: snapResizeRef.current ?? undefined,
		transformCoordinates: resizeTransformCoordinates,
		disabled: gesturesDisabled || modeActive,
		aspectRatio: selectionAspectRatio,
		cornerAspectLock,
		onResizeStart: ({ bounds }) => {
			// Use ref to get latest storedSelection (react-yjs keeps it updated)
			const current = storedSelectionRef.current
			if (!current) return
			interactionStartRef.current = current
			setTempObjectState({
				objectId: current.id,
				x: bounds.x,
				y: bounds.y,
				width: bounds.width,
				height: bounds.height
			})
		},
		onResize: ({ handle, bounds: dragged }) => {
			// Use captured initial state to prevent stale closure issues
			const initial = interactionStartRef.current
			if (!initial) return
			const bounds = fitResize(initial, handle, dragged)
			setTempObjectState({
				objectId: initial.id,
				x: bounds.x,
				y: bounds.y,
				width: bounds.width,
				height: bounds.height
			})
			// Broadcast to other clients
			if (prezillo.live) {
				setEditingState(
					prezillo.live,
					initial.id,
					'resize',
					bounds.x,
					bounds.y,
					bounds.width,
					bounds.height
				)
			}
		},
		onResizeEnd: ({ handle, bounds: dragged }) => {
			// Use captured initial state to prevent stale closure issues
			const initial = interactionStartRef.current
			if (!initial) return

			const bounds = fitResize(initial, handle, dragged)
			// Commit to CRDT with stored coords
			prezillo.edit(() =>
				resizeObject(prezillo.yDoc, prezillo.doc, initial.id, {
					...toStoredPosition(bounds, initial),
					width: bounds.width,
					...(heightChanged(initial, dragged.height) && { height: dragged.height })
				})
			)
			// Clear awareness and temp state
			if (prezillo.live) {
				clearEditingState(prezillo.live)
			}
			clearSnaps()
			setTempObjectState(null)
			interactionStartRef.current = null
			justFinishedInteractionRef.current = true
		}
	})

	// Rotation hook - provides rotation with snap zone
	const { rotationState, handleRotateStart: startRotate } = useRotatable({
		bounds: storedSelection?.bounds ?? { x: 0, y: 0, width: 0, height: 0 },
		rotation: storedSelection?.rotation ?? 0,
		// Calculate screen-space arc radius to match the visual RotationHandle exactly
		screenArcRadius: calculateArcRadius({
			bounds: {
				x: 0,
				y: 0, // Position doesn't matter for arc radius calculation
				width: (storedSelection?.bounds.width ?? 0) * canvasScale,
				height: (storedSelection?.bounds.height ?? 0) * canvasScale
			},
			scale: 1 // Screen space, no additional scaling
		}),
		pivotX: storedSelection?.pivotX ?? 0.5,
		pivotY: storedSelection?.pivotY ?? 0.5,
		translateTo: translateToRef,
		translateFrom: translateFromRef,
		screenSpaceSnapZone: true,
		disabled: gesturesDisabled || modeActive,
		onRotateStart: (_angle) => {
			// Use ref to get latest storedSelection (react-yjs keeps it updated)
			const current = storedSelectionRef.current
			if (!current) return
			interactionStartRef.current = current
			setTempObjectState({
				objectId: current.id,
				x: current.bounds.x,
				y: current.bounds.y,
				width: current.bounds.width,
				height: current.bounds.height,
				rotation: current.rotation
			})
		},
		onRotate: (newRotation, _isSnapped) => {
			// Use captured initial state to prevent stale closure issues
			const initial = interactionStartRef.current
			if (!initial) return
			setTempObjectState({
				objectId: initial.id,
				x: initial.bounds.x,
				y: initial.bounds.y,
				width: initial.bounds.width,
				height: initial.bounds.height,
				rotation: newRotation
			})
			// Broadcast to other clients
			if (prezillo.live) {
				setEditingState(
					prezillo.live,
					initial.id,
					'rotate',
					initial.bounds.x,
					initial.bounds.y,
					initial.bounds.width,
					initial.bounds.height,
					newRotation
				)
			}
		},
		onRotateEnd: (finalRotation) => {
			// Use captured initial state to prevent stale closure issues
			const initial = interactionStartRef.current
			if (!initial) return
			// Commit to CRDT. Not for a click: a double-click enters pivot mode.
			if (hasRotatedRef.current) {
				prezillo.edit(() =>
					updateObjectRotation(prezillo.yDoc, prezillo.doc, initial.id, finalRotation)
				)
			}
			// Clear awareness and temp state
			if (prezillo.live) {
				clearEditingState(prezillo.live)
			}
			setTempObjectState(null)
			interactionStartRef.current = null
			justFinishedInteractionRef.current = true
		}
	})

	// Pivot drag hook - provides pivot positioning with snap to 9 points
	const { pivotState, handlePivotDragStart: startPivotDrag } = usePivotDrag({
		bounds: storedSelection?.bounds ?? { x: 0, y: 0, width: 0, height: 0 },
		rotation: storedSelection?.rotation ?? 0,
		pivotX: storedSelection?.pivotX ?? 0.5,
		pivotY: storedSelection?.pivotY ?? 0.5,
		translateTo: translateToRef,
		snapPoints: snapSettings.settings.snapToObjects ? DEFAULT_PIVOT_SNAP_POINTS : [],
		snapThreshold: DEFAULT_PIVOT_SNAP_THRESHOLD,
		disabled: gesturesDisabled,
		onPointerDown: () => {
			// Set flag immediately on pointer down to prevent canvas click from clearing selection
			// This is needed even if the user doesn't actually drag (just clicks)
			justFinishedInteractionRef.current = true
		},
		onDragStart: (pivot) => {
			// Use ref to get latest storedSelection (react-yjs keeps it updated)
			const current = storedSelectionRef.current
			if (!current) return
			interactionStartRef.current = current
			setTempObjectState({
				objectId: current.id,
				x: current.bounds.x,
				y: current.bounds.y,
				width: current.bounds.width,
				height: current.bounds.height,
				pivotX: pivot.x,
				pivotY: pivot.y
			})
		},
		onDrag: (pivot, _snappedPoint, compensation) => {
			// Use captured initial state to prevent stale closure issues
			const initial = interactionStartRef.current
			if (!initial) return
			// The hook already calculates compensation for position relative to initial state
			const compensatedX = initial.bounds.x + compensation.x
			const compensatedY = initial.bounds.y + compensation.y
			setTempObjectState({
				objectId: initial.id,
				x: compensatedX,
				y: compensatedY,
				width: initial.bounds.width,
				height: initial.bounds.height,
				pivotX: pivot.x,
				pivotY: pivot.y
			})
		},
		onDragEnd: (pivot, _compensation) => {
			// Use captured initial state to prevent stale closure issues
			const initial = interactionStartRef.current
			if (!initial) return
			// Commit to CRDT - updateObjectPivot handles position compensation internally.
			// No key: the mode ended during the drag, e.g. with Esc.
			if (modeMergeKey) {
				prezillo.edit(
					() =>
						updateObjectPivot(
							prezillo.yDoc,
							prezillo.doc,
							initial.id,
							pivot.x,
							pivot.y
						),
					modeMergeKey
				)
			}
			setTempObjectState(null)
			interactionStartRef.current = null
			justFinishedInteractionRef.current = true
		}
	})

	const handleResizeStart = (handle: ResizeHandle, e: React.PointerEvent) => {
		if (gesturesDisabled || modeActive || blockedByTemplate(e, 'size')) return
		startResize(handle, e)
	}

	const hookRotateStart = (e: React.PointerEvent) => {
		if (gesturesDisabled || modeActive || blockedByTemplate(e, 'rotation')) return
		hasRotatedRef.current = false
		onceDragged(e, () => {
			hasRotatedRef.current = true
		})
		startRotate(e)
	}

	const hookPivotDragStart = (e: React.PointerEvent) => {
		if (gesturesDisabled) return
		// The pivot of a rotated object also moves it, so a locked template position blocks it
		if (storedSelection.rotation !== 0 && blockedByTemplate(e, 'position')) return
		startPivotDrag(e)
	}

	return {
		storedSelection,
		interactionStartRef,
		isResizing,
		activeHandle,
		handleResizeStart,
		rotationState,
		hookRotateStart,
		pivotState,
		hookPivotDragStart
	}
}

// vim: ts=4
