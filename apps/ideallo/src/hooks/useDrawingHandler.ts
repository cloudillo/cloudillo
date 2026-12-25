// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Hook for handling pointer events during freehand drawing
 * Manages broadcast via awareness and commits to CRDT
 */

import type { EditFn, LivePresence } from '@cloudillo/crdt'
import * as React from 'react'
import type * as Y from 'yjs'

import type {
	ConnectorObject,
	EllipseObject,
	NewFreehandInput,
	NewObjectInput,
	NewPolygonInput,
	ObjectId,
	RectObject,
	YIdealloDocument
} from '../crdt/index.js'
import {
	addObject,
	arrowheadsFromPosition,
	DEFAULT_END_ARROW,
	DEFAULT_ROUTING,
	DEFAULT_START_ARROW,
	DEFAULT_STYLE,
	deleteObjectsWithBindingCleanup
} from '../crdt/index.js'
import {
	createArrowMorphAnimation,
	createEllipseMorphAnimation,
	createLineMorphAnimation,
	createPolygonMorphAnimation,
	createRectangleMorphAnimation,
	MorphAnimationManager,
	type MorphAnimationState,
	processSmartInk,
	type SmartInkResult
} from '../smart-ink/index.js'
import { getBoundsFromPoints } from '../utils/geometry.js'
import { streamSimplify } from '../utils/index.js'
import { type ActiveStroke, useDrawingState } from './useDrawingState.js'

// Constants
const BROADCAST_MIN_DISTANCE = 8
const BROADCAST_MAX_POINTS = 100

export interface UseDrawingHandlerOptions {
	yDoc: Y.Doc
	doc: YIdealloDocument
	edit: EditFn
	live: LivePresence | null
	currentStyle: {
		strokeColor: string
		fillColor: string
		strokeWidth: number
	}
	enabled?: boolean
	/** Smart Ink shape detection ("Smart shapes" toggle); false keeps strokes freehand */
	smartInk?: boolean
	onObjectCreated?: (id: ObjectId, snapped: boolean) => void
	onMorphAnimationUpdate?: (states: Map<string, MorphAnimationState>) => void
}

/** The object a recognised stroke becomes */
function strokeObject(result: SmartInkResult, stroke: ActiveStroke['style']): NewObjectInput {
	const common = {
		rotation: 0,
		pivotX: 0.5,
		pivotY: 0.5,
		locked: false,
		style: {
			strokeColor: stroke.color,
			fillColor: DEFAULT_STYLE.fillColor,
			strokeWidth: stroke.width,
			strokeStyle: DEFAULT_STYLE.strokeStyle,
			opacity: DEFAULT_STYLE.opacity
		}
	}

	switch (result.type) {
		// A recognised straight stroke commits as a headless connector - same geometry the
		// line tool used to make, but bindable and routable
		case 'line':
		case 'arrow': {
			const line = result.type === 'line' ? result.lineCandidate! : result.arrowCandidate!
			const [startArrow, endArrow] =
				result.type === 'line'
					? [{ ...DEFAULT_START_ARROW }, { ...DEFAULT_END_ARROW }]
					: arrowheadsFromPosition(result.arrowCandidate!.arrowheadPosition)
			const connector: Omit<ConnectorObject, 'id'> = {
				...common,
				type: 'connector',
				x: Math.min(line.start[0], line.end[0]),
				y: Math.min(line.start[1], line.end[1]),
				startX: line.start[0],
				startY: line.start[1],
				endX: line.end[0],
				endY: line.end[1],
				routing: DEFAULT_ROUTING,
				startArrow,
				endArrow,
				snapped: true
			}
			return connector
		}

		case 'ellipse': {
			const { center, radiusX, radiusY, rotation } = result.ellipseCandidate!
			const ellipse: Omit<EllipseObject, 'id'> = {
				...common,
				type: 'ellipse',
				x: center[0] - radiusX,
				y: center[1] - radiusY,
				width: radiusX * 2,
				height: radiusY * 2,
				rotation,
				snapped: true
			}
			return ellipse
		}

		case 'rect': {
			const { bounds, rotation } = result.rectangleCandidate!
			const rect: Omit<RectObject, 'id'> = {
				...common,
				type: 'rect',
				x: bounds.x,
				y: bounds.y,
				width: bounds.width,
				height: bounds.height,
				rotation,
				snapped: true
			}
			return rect
		}

		case 'polygon': {
			const { vertices } = result.polygonCandidate!
			const bounds = getBoundsFromPoints(vertices)
			const polygon: NewPolygonInput = {
				...common,
				type: 'polygon',
				x: bounds.x,
				y: bounds.y,
				vertices: vertices as [number, number][],
				snapped: true
			}
			return polygon
		}

		default: {
			// Freehand (bezier fitted)
			const { bounds, pathData, closed } = result.bezierResult!
			const freehand: NewFreehandInput = {
				...common,
				type: 'freehand',
				x: bounds.x,
				y: bounds.y,
				width: bounds.width,
				height: bounds.height,
				pathData,
				closed
			}
			return freehand
		}
	}
}

export function useDrawingHandler(options: UseDrawingHandlerOptions) {
	const {
		yDoc,
		doc,
		edit,
		live,
		currentStyle,
		enabled = true,
		smartInk = true,
		onObjectCreated,
		onMorphAnimationUpdate
	} = options
	const drawingState = useDrawingState()
	/** undefined when the board can no longer be written; then nothing was created */
	const add = React.useCallback(
		(obj: NewObjectInput) => edit(() => addObject(yDoc, doc, obj)),
		[edit, yDoc, doc]
	)
	const activeStrokeRef = React.useRef<ActiveStroke | null>(null)

	// Morph animation manager for Smart Ink shape transitions
	const morphManagerRef = React.useRef<MorphAnimationManager | null>(null)
	if (!morphManagerRef.current && onMorphAnimationUpdate) {
		morphManagerRef.current = new MorphAnimationManager(onMorphAnimationUpdate)
	}

	// Keep ref in sync with state for use in callbacks
	React.useEffect(() => {
		activeStrokeRef.current = drawingState.activeStroke
	}, [drawingState.activeStroke])

	// A stroke must not survive a tool switch: pointer-up bails on !enabled before ending it
	React.useEffect(() => {
		if (!enabled && drawingState.endStroke()) live?.clear('drawing')
	}, [enabled])

	const handlePointerDown = React.useCallback(
		(x: number, y: number) => {
			if (!enabled) return

			drawingState.startStroke(x, y, {
				color: currentStyle.strokeColor,
				width: currentStyle.strokeWidth
			})
		},
		[enabled, drawingState, currentStyle]
	)

	const handlePointerMove = React.useCallback(
		(x: number, y: number) => {
			const stroke = activeStrokeRef.current
			if (!enabled || !stroke) return

			drawingState.addPoint(x, y)

			if (live) {
				// The ref only catches up on the next render, so the new point is added here
				const points = streamSimplify(
					[...stroke.points, [x, y]],
					BROADCAST_MIN_DISTANCE,
					BROADCAST_MAX_POINTS
				)
				live.publish({ drawing: { strokeId: stroke.id, points, style: stroke.style } })
			}
		},
		[enabled, drawingState, live]
	)

	const handlePointerUp = React.useCallback(() => {
		if (!enabled) return

		const stroke = drawingState.endStroke()
		if (!stroke || stroke.timedPoints.length < 2) {
			live?.clear('drawing')
			return
		}

		// Process with Smart Ink
		const result = processSmartInk(stroke.timedPoints, { detectShapes: smartInk })

		// Helper function to commit the result to CRDT
		const commitResult = (smartInkResult: SmartInkResult) => {
			const objectId = add(strokeObject(smartInkResult, stroke.style))

			// After the commit, so peers never see the stroke blink out. A morph commits late: by
			// then the field may belong to the next stroke.
			const active = activeStrokeRef.current
			if (!active || active.id === stroke.id) live?.clear('drawing')

			// Refused: the morph animation may finish after write access was lost
			if (!objectId) return

			// Push to client-side undo stack
			drawingState.pushToUndoStack({
				objectId,
				originalPoints: stroke.points,
				timedPoints: stroke.timedPoints,
				style: stroke.style,
				snapped: smartInkResult.snapped,
				resultType: smartInkResult.type
			})

			onObjectCreated?.(objectId, smartInkResult.snapped)
		}

		// Create morph animation for snapped shapes
		if (result.snapped && morphManagerRef.current) {
			let animation = null

			switch (result.type) {
				case 'line':
					if (result.lineCandidate) {
						animation = createLineMorphAnimation(
							stroke.id,
							result.originalPoints,
							result.lineCandidate,
							stroke.style,
							() => commitResult(result)
						)
					}
					break
				case 'ellipse':
					if (result.ellipseCandidate) {
						animation = createEllipseMorphAnimation(
							stroke.id,
							result.originalPoints,
							result.ellipseCandidate,
							stroke.style,
							() => commitResult(result)
						)
					}
					break
				case 'rect':
					if (result.rectangleCandidate) {
						animation = createRectangleMorphAnimation(
							stroke.id,
							result.originalPoints,
							result.rectangleCandidate,
							stroke.style,
							() => commitResult(result)
						)
					}
					break
				case 'polygon':
					if (result.polygonCandidate) {
						animation = createPolygonMorphAnimation(
							stroke.id,
							result.originalPoints,
							result.polygonCandidate,
							stroke.style,
							() => commitResult(result)
						)
					}
					break
				case 'arrow':
					if (result.arrowCandidate) {
						animation = createArrowMorphAnimation(
							stroke.id,
							result.originalPoints,
							result.arrowCandidate,
							stroke.style,
							() => commitResult(result)
						)
					}
					break
			}

			if (animation) {
				morphManagerRef.current.start(animation)
			} else {
				// Fallback: commit immediately
				commitResult(result)
			}
		} else {
			// No animation needed for freehand, commit immediately
			commitResult(result)
		}
	}, [enabled, smartInk, drawingState, add, live, onObjectCreated])

	// Client-side undo (for strokes only)
	const undoStroke = React.useCallback(() => {
		const stroke = drawingState.popFromUndoStack()
		if (stroke) {
			// With binding cleanup, not a plain delete: Smart Ink may have snapped this stroke
			// into a rect that a connector has since bound to, and undoing it must freeze that
			// connector at its last resolved position rather than leave a dangling ref pointing
			// at the stale bind-time snapshot.
			const undone = edit(() => {
				deleteObjectsWithBindingCleanup(yDoc, doc, [stroke.objectId])
				return true
			})
			if (undone) drawingState.pushToRedoStack(stroke)
			// Refused: the stroke is still on the board, so it stays undoable
			else drawingState.pushToUndoStack(stroke, { keepRedo: true })
		}
	}, [drawingState, yDoc, doc, edit])

	const redoStroke = React.useCallback(() => {
		const stroke = drawingState.popFromRedoStack()
		if (stroke) {
			// Recognition is deterministic on the same points: detecting only when the original
			// snapped recreates that result, whatever the Smart Ink toggle says now
			const result = processSmartInk(stroke.timedPoints, { detectShapes: stroke.snapped })
			const objectId = add(strokeObject(result, stroke.style))
			if (objectId) drawingState.pushToUndoStack({ ...stroke, objectId }, { keepRedo: true })
			else drawingState.pushToRedoStack(stroke)
		}
	}, [drawingState, add])

	// Cleanup on unmount
	React.useEffect(() => {
		return () => {
			if (morphManagerRef.current) {
				morphManagerRef.current.destroy()
			}
		}
	}, [])

	// Memoize return value to prevent infinite re-render loops
	return React.useMemo(
		() => ({
			activeStroke: drawingState.activeStroke,
			handlePointerDown,
			handlePointerMove,
			handlePointerUp,
			undoStroke,
			redoStroke,
			canUndoStroke: drawingState.canUndoStroke,
			canRedoStroke: drawingState.canRedoStroke
		}),
		[
			drawingState.activeStroke,
			drawingState.canUndoStroke,
			drawingState.canRedoStroke,
			handlePointerDown,
			handlePointerMove,
			handlePointerUp,
			undoStroke,
			redoStroke
		]
	)
}

// vim: ts=4
