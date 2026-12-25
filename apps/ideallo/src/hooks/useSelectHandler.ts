// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Hook for handling object selection and dragging
 *
 * IMPORTANT: CRDT is only updated on pointer up (mouse release).
 * During drag, we use local state + awareness for real-time preview.
 */

import {
	findStackedObjects,
	findStackedObjectsForSelection,
	MAX_PRESENCE_BOXES,
	type PresenceBox,
	type StackableObject
} from '@cloudillo/canvas-tools'
import type { EditFn, LivePresence } from '@cloudillo/crdt'
import * as React from 'react'
import { boundsFromPoints, getObjectsIntersectingRect } from 'react-svg-canvas'
import type * as Y from 'yjs'

import type { IdealloObject, ObjectId, StoredObject, YIdealloDocument } from '../crdt/index.js'
import { getAllObjects, getAllResolvedObjects, getObject, translateObject } from '../crdt/index.js'
import { DRAG_THRESHOLD_PX, takePending } from '../tools/lifecycle.js'
import { getObjectBounds, getRotatedObjectBounds } from '../utils/bounds.js'
import type { Point } from '../utils/geometry.js'
import { hitTestObject } from '../utils/hit-testing.js'
import type { IdealloPresence } from './useIdealloDocument.js'
import { useLatestRef } from './useLatestRef.js'

const HIT_TOLERANCE = 8

export interface UseSelectHandlerOptions {
	yDoc: Y.Doc
	doc: YIdealloDocument
	edit: EditFn
	live: LivePresence | null
	selectedIds: Set<ObjectId>
	selectObject: (id: ObjectId, addToSelection?: boolean) => void
	clearSelection: () => void
	/** Marquee result. Optional for standalone callers, whose marquee then selects nothing. */
	selectObjects?: (ids: ObjectId[], addToSelection?: boolean) => void
	enabled: boolean
	/** Pass objects state to trigger stacked-highlight recomputation on changes */
	objects?: Record<string, StoredObject> | null
	/** The same for changes outside the records: outlines, and texts that make their box grow */
	geometryRev?: number
	/**
	 * Shared, already-resolved objects for hit testing.
	 *
	 * Resolving expands every stored object and rebuilds a ShapeGeometry per object, which is far
	 * too much to redo on every pointermove. app.tsx memoises one pass per document revision and
	 * injects it here. Standalone callers can omit it and pay the per-call cost.
	 */
	getResolvedObjects?: () => IdealloObject[]
	/** World to screen, for the click-vs-drag threshold. Defaults to 1 for standalone callers. */
	scale?: number
}

export interface DragOffset {
	dx: number
	dy: number
	objectIds: Set<ObjectId>
}

/** Rubber band in canvas coordinates; Shift (`additive`) adds to the selection instead of replacing it */
export interface Marquee {
	start: Point
	current: Point
	additive: boolean
}

interface DragState {
	startX: number
	startY: number
	currentX: number
	currentY: number
	/**
	 * Whether the press has travelled far enough to be a move rather than a click.
	 *
	 * A press on a movable object arms a drag immediately (originals snapshotted then and there) but
	 * stays invisible until it crosses DRAG_THRESHOLD_PX: no preview, no presence, no commit. Lets
	 * one gesture both select and move without every slightly wobbly click nudging the object.
	 */
	active: boolean
	objectIds: Set<ObjectId>
	// Store original object data for committing on release
	originalObjects: Map<ObjectId, IdealloObject>
	/** Boxes of the originals, which every broadcast shifts by the current offset */
	originalBounds: PresenceBox[]
	/** Pressed member of a multi-selection: a release without a drag selects only this one */
	collapseToId?: ObjectId
}

/**
 * Find the topmost object at a given point
 */
function findObjectAtPoint(
	objects: IdealloObject[],
	point: Point,
	scale: number
): IdealloObject | null {
	// Hit test in reverse order (top objects first)
	for (let i = objects.length - 1; i >= 0; i--) {
		if (hitTestObject(objects[i], point, HIT_TOLERANCE, scale)) {
			return objects[i]
		}
	}
	return null
}

/**
 * Build a StackableObject[] from the document for use with shared stacking utilities.
 * Pre-filters out locked objects. Array is in z-order (lowest index = backmost).
 */
function buildStackableArray(doc: YIdealloDocument): StackableObject[] {
	const allObjs = getAllObjects(doc)
	const result: StackableObject[] = []
	for (const obj of allObjs) {
		if (obj.locked) continue
		// A bound connector already follows its shapes; stacking it as well would offset it twice
		if (obj.type === 'connector' && (obj.startObjectId || obj.endObjectId)) continue
		result.push({ id: obj.id, bounds: getObjectBounds(obj) })
	}
	return result
}

export function useSelectHandler(options: UseSelectHandlerOptions) {
	const {
		yDoc,
		doc,
		edit,
		live,
		selectedIds,
		selectObject,
		clearSelection,
		selectObjects,
		enabled,
		objects,
		geometryRev,
		getResolvedObjects,
		scale = 1
	} = options
	// Through a ref: handlePointerMove must not get a new identity on every zoom step
	const scaleRef = useLatestRef(scale)
	// Resolved: a bound connector is hit along its route, not along its stored endpoints
	const resolveAll = React.useCallback(
		() => getResolvedObjects?.() ?? getAllResolvedObjects(doc),
		[doc, getResolvedObjects]
	)
	const [dragState, setDragState] = React.useState<DragState | null>(null)
	const [hoveredId, setHoveredId] = React.useState<ObjectId | null>(null)
	const [stackedHighlightIds, setStackedHighlightIds] = React.useState<Set<ObjectId>>(new Set())
	const dragStateRef = React.useRef<DragState | null>(null)
	// Only set once the press has travelled past DRAG_THRESHOLD_PX; the ref also holds the armed one
	const [marquee, setMarquee] = React.useState<Marquee | null>(null)
	const marqueeRef = React.useRef<(Marquee & { active: boolean }) | null>(null)

	// Every pointer move reaches this handler twice, once through Canvas' tool move and once
	// through app.tsx's cursor broadcast. Written eagerly rather than through useLatestRef: the
	// second call lands in the SAME event, before any effect has run.
	const lastMovePointRef = React.useRef<{ x: number; y: number } | null>(null)

	// NOT useLatestRef: takePending clears this eagerly, and a later insertion-effect write would
	// resurrect the drag it just consumed.
	React.useEffect(() => {
		dragStateRef.current = dragState
	}, [dragState])

	// A band or drag armed in select mode must not survive a tool switch or the loss of write
	// access: pointer-up bails on !enabled before clearing it, so it would otherwise go on with the
	// next move back in select mode. The clear also covers app.tsx's resize and rotate, which are
	// switched off together with this tool.
	React.useEffect(() => {
		if (enabled) return
		marqueeRef.current = null
		setMarquee(null)
		dragStateRef.current = null
		setDragState(null)
		live?.clear('editing')
	}, [enabled, live])

	// Compute drag offset for rendering
	const dragOffset = React.useMemo<DragOffset | null>(() => {
		// An armed but not yet active drag is invisible to every consumer of the offset - the
		// pending geometry, the hover gate and the selection bounds all key off this being null.
		if (!dragState?.active) return null
		return {
			dx: dragState.currentX - dragState.startX,
			dy: dragState.currentY - dragState.startY,
			objectIds: dragState.objectIds
		}
	}, [dragState])

	// Recompute stacked highlight IDs when hover/selection/objects change
	React.useEffect(() => {
		if (!enabled || !doc) {
			setStackedHighlightIds(new Set())
			return
		}

		// During drag, don't recompute highlights (they're baked into dragState). Only an ACTIVE
		// drag: a press arms one before this effect runs, so keying on the mere presence of a drag
		// would leave the highlights stale for the object a plain click just selected.
		if (dragStateRef.current?.active) return

		const stackable = buildStackableArray(doc)

		if (selectedIds.size > 0) {
			const stacked = findStackedObjectsForSelection(stackable, Array.from(selectedIds))
			setStackedHighlightIds(new Set(stacked as ObjectId[]))
		} else if (hoveredId) {
			const stacked = findStackedObjects(stackable, hoveredId)
			setStackedHighlightIds(new Set(stacked as ObjectId[]))
		} else {
			setStackedHighlightIds(new Set())
		}
	}, [enabled, doc, objects, geometryRev, hoveredId, selectedIds])

	const handlePointerDown = React.useCallback(
		(
			x: number,
			y: number,
			shiftKey: boolean = false,
			altKey: boolean = false,
			pointerType?: string
		): undefined | false => {
			if (!enabled) return

			const point: Point = [x, y]
			const hitObject = findObjectAtPoint(resolveAll(), point, scaleRef.current)

			if (hitObject) {
				// Pressing a member of a multi-selection may start a drag of all of it, so the
				// selection is kept until the release tells a click from a drag
				const keepSelection =
					!shiftKey &&
					!hitObject.locked &&
					selectedIds.size > 1 &&
					selectedIds.has(hitObject.id)
				if (!keepSelection) selectObject(hitObject.id, shiftKey)

				/*
				 * A locked object is SELECTABLE but not movable.
				 *
				 * Selectable, because unlocking is a property-bar button and ideallo has no
				 * context menu: a locked object that could not be picked up again would be locked
				 * forever (the marquee picks locked objects up too). Not movable, because that is what the lock means
				 * - Canvas withholds the resize, rotate and pivot handles for the same reason,
				 * and the eraser already skips it.
				 */
				if (hitObject.locked) {
					return
				}

				// Determine which objects to drag (base selection)
				const baseDragIds =
					shiftKey || keepSelection
						? new Set([...selectedIds, hitObject.id])
						: new Set([hitObject.id])

				// Find stacked objects (unless Alt is held to suppress stacking)
				let idsToTrack: Set<ObjectId>
				if (altKey) {
					idsToTrack = baseDragIds
				} else {
					const stackable = buildStackableArray(doc)
					const stackedIds = findStackedObjectsForSelection(
						stackable,
						Array.from(baseDragIds)
					)
					idsToTrack = new Set([...baseDragIds, ...(stackedIds as ObjectId[])])
				}

				// The originals the release commits against. A locked object caught up in a
				// shift-selection or a stack is dropped here rather than dragged along.
				const originalObjects = new Map<ObjectId, IdealloObject>()
				idsToTrack.forEach((id) => {
					const obj = getObject(doc, id)
					if (obj && !obj.locked) {
						originalObjects.set(id, obj)
					}
				})

				// Drive the preview off the same set that will be committed, so a locked object
				// never slides under the pointer and then snaps back on release
				const dragIds = new Set(originalObjects.keys())
				if (!dragIds.size) return

				// So a fresh gesture starting exactly where the last one ended is not swallowed
				lastMovePointRef.current = null

				// Armed, not active: nothing is previewed or broadcast until it crosses the threshold
				setDragState({
					startX: x,
					startY: y,
					currentX: x,
					currentY: y,
					active: false,
					objectIds: dragIds,
					originalObjects,
					originalBounds: Array.from(originalObjects.values())
						.slice(0, MAX_PRESENCE_BOXES)
						.map((obj) => ({ id: obj.id, ...getObjectBounds(obj) })),
					collapseToId: keepSelection ? hitObject.id : undefined
				})
			} else if (pointerType === 'touch') {
				// One finger on empty canvas pans: decline, and SvgCanvas starts a pan instead
				clearSelection()
				return false
			} else {
				// Empty space arms a marquee. Shift keeps the selection; a click that never
				// travels is just the clear below.
				if (!shiftKey) clearSelection()
				marqueeRef.current = {
					start: point,
					current: point,
					additive: shiftKey,
					active: false
				}
			}
		},
		[enabled, doc, resolveAll, selectedIds, selectObject, clearSelection]
	)

	const handlePointerMove = React.useCallback(
		(x: number, y: number) => {
			if (!enabled) return

			const band = marqueeRef.current
			if (band) {
				// Same screen-px slop as a drag; a duplicate delivery of the same point is a no-op
				const travel = Math.hypot(x - band.start[0], y - band.start[1]) * scaleRef.current
				if (!band.active && travel <= DRAG_THRESHOLD_PX) return
				if (band.active && band.current[0] === x && band.current[1] === y) return
				const next = { ...band, current: [x, y] as Point, active: true }
				marqueeRef.current = next
				setMarquee({ start: next.start, current: next.current, additive: next.additive })
				return
			}

			// If dragging, handle drag movement
			if (dragStateRef.current) {
				const drag = dragStateRef.current

				/*
				 * Still a click until the pointer has travelled far enough. In SCREEN pixels, so
				 * the slop feels the same at every zoom, and measured against the press origin -
				 * the object then jumps the whole delta on promotion instead of trailing the
				 * cursor by the threshold forever. A pure function of that origin, so the latch
				 * survives the duplicate delivery noted at lastMovePointRef.
				 */
				if (!drag.active) {
					const travel = Math.hypot(x - drag.startX, y - drag.startY) * scaleRef.current
					// Return before touching hoveredId: a press that turns out to be a click must
					// leave hover rendering exactly as it was
					if (travel <= DRAG_THRESHOLD_PX) return
				}

				// The duplicate delivery carries identical coordinates and has nothing to add: a
				// second DragState allocation and a second publish per frame. Below
				// the threshold check, so a sub-threshold press still records no point.
				if (lastMovePointRef.current?.x === x && lastMovePointRef.current?.y === y) return
				lastMovePointRef.current = { x, y }

				const dx = x - drag.startX
				const dy = y - drag.startY

				// Update local drag state (NOT CRDT)
				setDragState((prev) =>
					prev ? { ...prev, active: true, currentX: x, currentY: y } : null
				)

				// Targets, not the offset: a peer that already has the commit then sees no jump
				const editing: IdealloPresence['editing'] = {
					action: 'drag',
					objects: drag.originalBounds.map((b) => ({ ...b, x: b.x + dx, y: b.y + dy })),
					objectIds: drag.originalBounds.map((b) => b.id),
					dx,
					dy
				}
				live?.publish({ editing })

				// Clear hover during drag
				setHoveredId(null)
			} else {
				// Not dragging - update hover state
				const point: Point = [x, y]
				const hitObj = findObjectAtPoint(resolveAll(), point, scaleRef.current)
				setHoveredId(hitObj?.id ?? null)
			}
		},
		[enabled, resolveAll, live]
	)

	const handlePointerUp = React.useCallback(() => {
		if (!enabled) return

		lastMovePointRef.current = null

		const band = marqueeRef.current
		if (band) {
			marqueeRef.current = null
			setMarquee(null)
			if (!band.active) return
			const rect = boundsFromPoints(
				{ x: band.start[0], y: band.start[1] },
				{ x: band.current[0], y: band.current[1] }
			)
			// Drawn (rotated) bounds; locked objects included, as a click selects them too
			const hits = getObjectsIntersectingRect(
				resolveAll().map((obj) => ({ id: obj.id, bounds: getRotatedObjectBounds(obj) })),
				rect
			)
			selectObjects?.(
				hits.map((hit) => hit.id),
				band.additive
			)
			return
		}

		// Consumed, not just read: the effect that mirrors dragState into this ref does not run
		// until the next render, so a second release in the same frame would find the same drag
		// still pending and apply its delta twice - the object ends up jumping twice as far as it
		// was dragged.
		const drag = takePending(dragStateRef)
		if (!drag) return

		const dx = drag.currentX - drag.startX
		const dy = drag.currentY - drag.startY

		// A drag that never crossed the threshold was a click: it selected the object and nothing
		// more, so nothing reaches the CRDT or the undo stack. State still has to be cleared below.
		if (drag.active && (dx !== 0 || dy !== 0)) {
			// One edit for all of them, so the whole move undoes together, as one step
			edit(() => {
				drag.originalObjects.forEach((origObj, objectId) => {
					translateObject(yDoc, doc, objectId, origObj, dx, dy)
				})
			})
		}

		if (!drag.active && drag.collapseToId) selectObject(drag.collapseToId)

		// After the commit, so peers never see the objects jump back
		setDragState(null)
		live?.clear('editing')
	}, [enabled, yDoc, doc, edit, live, resolveAll, selectObject, selectObjects])

	// Clear hover on pointer leave
	const handlePointerLeave = React.useCallback(() => {
		setHoveredId(null)
	}, [])

	// Memoize return value to prevent infinite re-render loops
	// Without this, the returned object changes on every render, causing
	// callbacks in app.tsx that depend on selectHandler to recreate,
	// which can trigger cascading re-renders
	//
	// IMPORTANT: We intentionally do NOT include dragState in dependencies.
	// - isDragging is derived from dragOffset !== null (which already depends on dragState internally)
	// - The handlers use dragStateRef (ref) to avoid recreating on every dragState change
	// - Including dragState here would cause the return object to change on every mouse move
	//   during drag, triggering cascading re-renders (Maximum update depth exceeded)
	// - isPressed flips only twice per gesture (press, release), so it is safe as a dep
	const isPressed = dragState !== null
	return React.useMemo(
		() => ({
			isDragging: dragOffset !== null,
			isPressed,
			dragOffset,
			marquee,
			hoveredId,
			stackedHighlightIds,
			handlePointerDown,
			handlePointerMove,
			handlePointerUp,
			handlePointerLeave
		}),
		[
			dragOffset,
			isPressed,
			marquee,
			hoveredId,
			stackedHighlightIds,
			handlePointerDown,
			handlePointerMove,
			handlePointerUp,
			handlePointerLeave
		]
	)
}

// vim: ts=4
