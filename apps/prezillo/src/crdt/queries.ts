// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Spatial queries and hierarchy traversal
 */

import { getLoopRoots } from './container-ops'
import type { ObjectId, ViewId } from './ids'
import { toObjectId } from './ids'
import { isLocked } from './object-ops'
import { resolveObject } from './prototype-ops'
import type { PrezilloObject } from './runtime-types'
import type { ChildRef, YPrezilloDocument } from './stored-types'
import { getAbsoluteBounds, objectIntersectsView } from './transforms'
import { getView } from './view-ops'

/**
 * Get all prototype object IDs (objects that are templates for instances).
 * These should be excluded from regular view queries.
 */
function getAllPrototypeIds(doc: YPrezilloDocument): Set<string> {
	const protoIds = new Set<string>()
	doc.tpo.forEach((yArray) => {
		yArray.toArray().forEach((id) => {
			protoIds.add(id)
		})
	})
	return protoIds
}

/**
 * Visit the layer tree in z-order, lowest first, skipping a container's children if `visit` returns
 * false. An id that concurrent moves listed twice counts once; containers left inside each other
 * come last.
 */
function walkRefs(
	doc: YPrezilloDocument,
	visit: (ref: ChildRef, parentId: string | undefined) => boolean | undefined
): void {
	const seen = new Set<string>()

	function traverse(children: ChildRef[], parentId?: string) {
		for (const ref of children) {
			const [type, id] = ref
			if (seen.has(id)) continue
			seen.add(id)
			if (visit(ref, parentId) !== false && type === 1) {
				traverse(doc.ch.get(id)?.toArray() ?? [], id)
			}
		}
	}

	traverse([...doc.r.toArray(), ...getLoopRoots(doc)])
}

/** Whether a container is there and shown */
function isContainerShown(doc: YPrezilloDocument, id: string): boolean {
	const container = doc.c.get(id)
	return !!container && container.v !== false
}

/** Whether an object is shown: not made invisible itself, nor by any container around it */
export function isObjectShown(doc: YPrezilloDocument, id: ObjectId): boolean {
	const object = doc.o.get(id)
	if (!object || object.v === false) return false
	// Concurrent moves can leave containers inside each other
	const seen = new Set<string>()
	let parentId: string | undefined = object.p
	while (parentId && !seen.has(parentId)) {
		seen.add(parentId)
		const container = doc.c.get(parentId)
		if (container?.v === false) return false
		parentId = container?.p
	}
	return true
}

/** The refs under each container (root: `''`), top of the z-order first, as the layer panel lists them */
export function getLayerRows(doc: YPrezilloDocument): Map<string, ChildRef[]> {
	const rows = new Map<string, ChildRef[]>()
	walkRefs(doc, (ref, parentId = '') => {
		const siblings = rows.get(parentId)
		if (siblings) siblings.push(ref)
		else rows.set(parentId, [ref])
		return undefined
	})
	for (const refs of rows.values()) refs.reverse()
	return rows
}

/**
 * Get objects visible in a view, in z-order.
 * Uses the same combined logic as getObjectsInView.
 */
export function getObjectsInViewInZOrder(doc: YPrezilloDocument, viewId: ViewId): PrezilloObject[] {
	const view = getView(doc, viewId)
	if (!view) return []

	const protoIds = getAllPrototypeIds(doc)
	const result: PrezilloObject[] = []

	walkRefs(doc, ([type, refId]) => {
		if (type === 1) return isContainerShown(doc, refId)
		const obj = doc.o.get(refId)
		if (!obj || obj.v === false) return
		// Skip prototype objects (they're for templates, not direct rendering)
		if (protoIds.has(refId)) return

		// Page-relative objects: include only if on THIS page. Floating ones: if they intersect it
		const id = toObjectId(refId)
		const inView = obj.vi ? obj.vi === viewId : objectIntersectsView(doc, id, view)
		const resolved = inView && resolveObject(doc, id)
		if (resolved) result.push(resolved)
	})
	return result
}

// Re-export shared overlap calculation from canvas-tools
export { calculateOverlapPercentage } from '@cloudillo/canvas-tools'

import { findStackedObjects, type StackableObject } from '@cloudillo/canvas-tools'

/**
 * Build a StackableObject[] from the prezillo document for use with shared stacking utilities.
 * Pre-filters out locked, invisible, and prototype objects. Array is in z-order.
 */
function buildStackableArray(doc: YPrezilloDocument): StackableObject[] {
	const prototypeIds = getAllPrototypeIds(doc)
	const result: StackableObject[] = []

	walkRefs(doc, ([type, refId]) => {
		if (type === 1) return isContainerShown(doc, refId)
		const id = toObjectId(refId)
		const obj = doc.o.get(refId)
		if (!obj || obj.v === false) return
		if (isLocked(doc, id)) return
		if (prototypeIds.has(refId)) return

		const bounds = getAbsoluteBounds(doc, id)
		if (bounds) result.push({ id: refId, bounds })
	})
	return result
}

/**
 * Get objects that are "stacked on top of" the given object.
 * An object is considered stacked if:
 * 1. It has a higher z-index (appears later in z-order traversal)
 * 2. Its bounding box overlaps with the target by at least the specified threshold (default 50%)
 * 3. It is not locked, itself or through a container (see `isLocked`)
 *
 * This recursively finds all stacked objects (if A is on B and C is on A, moving B moves both A and C).
 */
export function getStackedObjects(
	doc: YPrezilloDocument,
	objectId: ObjectId,
	overlapThreshold: number = 0.5
): ObjectId[] {
	const stackable = buildStackableArray(doc)
	return findStackedObjects(stackable, objectId, { overlapThreshold }) as ObjectId[]
}

// vim: ts=4
