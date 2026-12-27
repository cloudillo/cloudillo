// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Container (layer/group) CRUD operations
 */

import * as Y from 'yjs'

import { getContainerChildren } from './document'
import type { ContainerId } from './ids'
import { generateContainerId } from './ids'
import { isContainerLocked, moveChildRef, reorderChildRef } from './object-ops'
import type { ContainerType } from './runtime-types'
import type { ChildRef, StoredContainer, YPrezilloDocument } from './stored-types'

/**
 * Create a new container (layer or group)
 */
export function createContainer(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	type: ContainerType,
	options?: {
		name?: string
		parentId?: ContainerId
		x?: number
		y?: number
		insertIndex?: number
	}
): ContainerId {
	const containerId = generateContainerId()

	yDoc.transact(() => {
		const container: StoredContainer = {
			t: type === 'layer' ? 'L' : 'G',
			n: options?.name || (type === 'layer' ? 'New Layer' : 'Group'),
			xy: [options?.x ?? 0, options?.y ?? 0],
			x: true // expanded by default
		}

		if (options?.parentId) {
			container.p = options.parentId
		}

		doc.c.set(containerId, container)

		// Create children array for container
		const children = new Y.Array<ChildRef>()
		doc.ch.set(containerId, children)

		// Add to parent or root
		const childRef: ChildRef = [1, containerId]

		if (options?.parentId) {
			const parentChildren = getContainerChildren(yDoc, doc, options.parentId)
			if (options.insertIndex !== undefined && options.insertIndex < parentChildren.length) {
				parentChildren.insert(options.insertIndex, [childRef])
			} else {
				parentChildren.push([childRef])
			}
		} else {
			if (options?.insertIndex !== undefined && options.insertIndex < doc.r.length) {
				doc.r.insert(options.insertIndex, [childRef])
			} else {
				doc.r.push([childRef])
			}
		}
	}, yDoc.clientID)

	return containerId
}

/** Whether container `id` is `ancestorId` or somewhere inside it, by the parent fields */
export function isContainerWithin(
	doc: YPrezilloDocument,
	id: string | undefined,
	ancestorId: string
): boolean {
	const seen = new Set<string>()
	while (id && !seen.has(id)) {
		if (id === ancestorId) return true
		seen.add(id)
		id = doc.c.get(id)?.p
	}
	return false
}

/**
 * Containers that concurrent moves left inside each other, so that no list under the root reaches
 * them: one per loop, the lowest id, so every client picks the same. Readers show it at the root.
 */
export function getLoopRoots(doc: YPrezilloDocument): ChildRef[] {
	const looped = [...doc.c.keys()].filter((id) => isContainerWithin(doc, doc.c.get(id)?.p, id))
	if (!looped.length) return []

	const reached = new Set<string>()
	const reach = (refs: ChildRef[]) => {
		for (const [type, id] of refs) {
			if (type !== 1 || reached.has(id)) continue
			reached.add(id)
			reach(doc.ch.get(id)?.toArray() ?? [])
		}
	}
	reach(doc.r.toArray())

	const roots: ChildRef[] = []
	for (const id of looped.sort()) {
		if (reached.has(id)) continue
		roots.push([1, id])
		reach([[1, id]])
	}
	return roots
}

/**
 * Move container to different parent/position. Does nothing if the new parent is the container
 * itself or inside it.
 */
export function moveContainer(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	containerId: ContainerId,
	newParentId: ContainerId | undefined,
	insertIndex?: number
): void {
	const container = doc.c.get(containerId)
	if (!container || isContainerWithin(doc, newParentId, containerId)) return

	yDoc.transact(() => {
		moveChildRef(yDoc, doc, [1, containerId], newParentId, insertIndex)

		// Update container's parentId
		if (newParentId) {
			doc.c.set(containerId, { ...container, p: newParentId })
		} else {
			const updated = { ...container }
			delete updated.p
			doc.c.set(containerId, updated)
		}
	}, yDoc.clientID)
}

/**
 * Reorder container within same parent (change z-index)
 */
export function reorderContainer(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	containerId: ContainerId,
	newIndex: number
): void {
	const container = doc.c.get(containerId)
	if (!container) return

	// Shown at the root, but not stored there: moving it there ends the loop
	if (getLoopRoots(doc).some(([, id]) => id === containerId)) {
		moveContainer(yDoc, doc, containerId, undefined, newIndex)
		return
	}

	const children = container.p ? doc.ch.get(container.p) : doc.r

	if (!children) return

	yDoc.transact(() => {
		reorderChildRef(children, [1, containerId], newIndex)
	}, yDoc.clientID)
}

export function toggleContainerVisibility(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	containerId: ContainerId
): void {
	const container = doc.c.get(containerId)
	if (!container) return

	const { v, ...rest } = container
	yDoc.transact(() => {
		doc.c.set(containerId, v === false ? rest : { ...rest, v: false })
	}, yDoc.clientID)
}

/** A locked container locks everything inside it (see `isLocked`) */
export function toggleContainerLock(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	containerId: ContainerId
): void {
	const container = doc.c.get(containerId)
	if (!container) return

	const { k, ...rest } = container
	yDoc.transact(() => {
		doc.c.set(containerId, k ? rest : { ...rest, k: true })
	}, yDoc.clientID)
}

/**
 * The layer new objects go into: the user's choice while it exists, else the first unlocked layer,
 * else the first one. Null only for a document without layers.
 */
export function resolveActiveContainer(
	doc: YPrezilloDocument,
	chosen: ContainerId | null
): ContainerId | null {
	if (chosen && doc.c.has(chosen)) return chosen
	const layers = doc.r
		.toArray()
		.filter(([kind, id]) => kind === 1 && doc.c.has(id))
		.map(([, id]) => id as ContainerId)
	return layers.find((id) => !isContainerLocked(doc, id)) ?? layers[0] ?? null
}

// vim: ts=4
