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

/**
 * Move container to different parent/position
 */
export function moveContainer(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	containerId: ContainerId,
	newParentId: ContainerId | undefined,
	insertIndex?: number
): void {
	const container = doc.c.get(containerId)
	if (!container) return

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
