// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Hook for managing lockable property groups on template instances
 */

import * as React from 'react'
import type * as Y from 'yjs'

import type { ObjectId, PropertyGroup, YPrezilloDocument } from '../crdt'
import {
	isInstance,
	isPropertyGroupLocked,
	resetPropertyGroup,
	unlockIfLocked,
	unlockPropertyGroup
} from '../crdt'
import { useEdit } from './useEdit'

export interface UseLockablePropertyResult {
	/** Whether the object is a template instance */
	isInstance: boolean
	/** Whether the property group is locked (inheriting from prototype) */
	isLocked: boolean
	/** Whether inputs should be disabled (isInstance && isLocked) */
	isDisabled: boolean
	/** Callback to unlock the property group (copy prototype value to instance) */
	handleUnlock: () => void
	/** Callback to reset the property group (clear override, return to inherited) */
	handleReset: () => void
	/**
	 * Edit-to-override, for appearance groups: unlocks the group if it is locked, then runs `fn`, in
	 * one undo step. Geometry groups keep the explicit unlock.
	 */
	editUnlocking: (fn: () => void, mergeKey?: string) => void
}

/**
 * Hook for managing lockable property groups on template instances.
 *
 * Provides the lock state, disabled state, and handlers for unlocking/resetting
 * a property group. This eliminates repetitive callback definitions across
 * PropertiesPanel sections.
 *
 * @param yDoc - Yjs document for transactions
 * @param doc - Prezillo document
 * @param objectId - ID of the object being edited
 * @param propertyGroup - Name of the property group (e.g., 'position', 'size', 'fill')
 * @returns Lock state and handlers
 *
 * @example
 * ```tsx
 * const { isInstance, isLocked, isDisabled, handleUnlock, handleReset } =
 *   useLockableProperty(yDoc, doc, objectId, 'position')
 *
 * return (
 *   <>
 *     <InheritMarker
 *       kind="geometry"
 *       isInstance={isInstance}
 *       isLocked={isLocked}
 *       onUnlock={handleUnlock}
 *       onReset={handleReset}
 *     />
 *     <NumberInput disabled={isDisabled} ... />
 *   </>
 * )
 * ```
 */
export function useLockableProperty(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	propertyGroup: PropertyGroup
): UseLockablePropertyResult {
	const edit = useEdit()

	// Check if this object is a template instance
	const objectIsInstance = isInstance(doc, objectId)

	// Check if this property group is locked
	const isLocked = isPropertyGroupLocked(doc, objectId, propertyGroup)

	// Determine if inputs should be disabled
	const isDisabled = objectIsInstance && isLocked

	// Unlock handler - copy prototype value to instance
	const handleUnlock = React.useCallback(() => {
		edit(() => unlockPropertyGroup(yDoc, doc, objectId, propertyGroup))
	}, [edit, yDoc, doc, objectId, propertyGroup])

	// Reset handler - clear override, return to inherited
	const handleReset = React.useCallback(() => {
		edit(() => resetPropertyGroup(yDoc, doc, objectId, propertyGroup))
	}, [edit, yDoc, doc, objectId, propertyGroup])

	const editUnlocking = React.useCallback(
		(fn: () => void, mergeKey?: string) => {
			edit(() => {
				unlockIfLocked(yDoc, doc, objectId, propertyGroup)
				fn()
			}, mergeKey)
		},
		[edit, yDoc, doc, objectId, propertyGroup]
	)

	return {
		isInstance: objectIsInstance,
		isLocked,
		isDisabled,
		handleUnlock,
		handleReset,
		editUnlocking
	}
}

// vim: ts=4
