// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** What the property sections share to read and write one or several selected objects */

import { useTranslation } from 'react-i18next'
import type * as Y from 'yjs'

import type {
	ArrangeResult,
	PrezilloObject,
	PropertyGroup,
	TextStyleField,
	YPrezilloDocument
} from '../../crdt'
import {
	isInstance,
	isLocked,
	isPropertyGroupLocked,
	isTextStyleFieldOverridden,
	lockedContainerOf,
	resetPropertyGroup,
	resetTextStyleField,
	unlockIfLocked,
	updateObject
} from '../../crdt'
import { useEdit } from '../../hooks/useEdit'

/** The objects have different values */
export const MIXED: unique symbol = Symbol('mixed')

/** The value all the items have, compared by content, or `MIXED` */
export function commonValue<O, T>(items: readonly O[], read: (item: O) => T): T | typeof MIXED {
	const [first, ...others] = items.map(read)
	const key = JSON.stringify(first)
	return others.every((value) => JSON.stringify(value) === key) ? first : MIXED
}

/** For controls that show `undefined` as mixed */
export function unmixed<T>(value: T | typeof MIXED): T | undefined {
	return value === MIXED ? undefined : (value as T)
}

/** For `NumberInput`; a decimal comma is fine too */
export const parseNumber = (text: string) => Number.parseFloat(text.replace(',', '.'))

/** Props of every property section */
export interface SelectionProps<O extends PrezilloObject = PrezilloObject> {
	doc: YPrezilloDocument
	yDoc: Y.Doc
	/** The selected objects; at least one */
	objects: readonly O[]
	/** Tells the user something, e.g. how many objects an edit skipped */
	onNotice?: (message: string) => void
}

/**
 * Writes to all the selected objects. Each call is one undo step; locked objects are skipped and
 * reported through `onNotice`.
 */
export function useSelectionEdit<O extends PrezilloObject>({
	doc,
	yDoc,
	objects,
	onNotice
}: SelectionProps<O>) {
	const { t } = useTranslation()
	const edit = useEdit()

	function report({ template, locked }: ArrangeResult['skipped']) {
		if (template > 0) {
			onNotice?.(
				t('{{count}} objects skipped — locked by template', {
					count: template,
					defaultValue_one: '{{count}} object skipped — locked by template'
				})
			)
		}
		if (locked > 0) {
			onNotice?.(
				t('{{count}} objects skipped — locked', {
					count: locked,
					defaultValue_one: '{{count}} object skipped — locked'
				})
			)
		}
	}

	function arrange(op: () => ArrangeResult, mergeKey?: string) {
		const result = edit(op, mergeKey && selectionKey(mergeKey))
		if (result) report(result.skipped)
	}

	/** `mergeKey` needs no object id */
	function writeEach(write: (object: O) => void, mergeKey?: string) {
		arrange(() => {
			const skipped = { template: 0, locked: 0 }
			for (const object of objects) {
				if (isLocked(doc, object.id)) skipped.locked++
				else write(object)
			}
			return { skipped }
		}, mergeKey)
	}

	function selectionKey(mergeKey: string) {
		return `${objects.map(({ id }) => id).join()}:${mergeKey}`
	}

	return {
		arrange,
		writeEach,

		/** Edit-to-override: template instances get their own value of the group first */
		overrideEach(group: PropertyGroup, write: (object: O) => void, mergeKey?: string) {
			writeEach((object) => {
				unlockIfLocked(yDoc, doc, object.id, group)
				write(object)
			}, mergeKey)
		},

		/** For commands that skip locked objects on their own */
		reportLocked() {
			const locked = objects.filter(({ id }) => isLocked(doc, id)).length
			report({ template: 0, locked })
		},

		/** `InheritMarker` props: overridden if any object overrides the group */
		groupMarker(group: PropertyGroup) {
			const instances = objects.filter(({ id }) => isInstance(doc, id))
			return {
				isInstance: instances.length > 0,
				isLocked: instances.every(({ id }) => isPropertyGroupLocked(doc, id, group)),
				onReset: () => writeEach(({ id }) => resetPropertyGroup(yDoc, doc, id, group))
			}
		},

		/** `InheritMarker` props: overridden if any object overrides any of the fields */
		textMarker(...fields: TextStyleField[]) {
			return {
				isInstance: objects.some(({ id }) => isInstance(doc, id)),
				isLocked: !objects.some(({ id }) =>
					fields.some((field) => isTextStyleFieldOverridden(doc, id, field))
				),
				onReset: () =>
					writeEach(({ id }) => {
						for (const field of fields) resetTextStyleField(yDoc, doc, id, field)
					})
			}
		}
	}
}

/** The lock of all the selected objects; the toggle brings all of them to the same state */
export function useSelectionLock({
	doc,
	yDoc,
	objects
}: Pick<SelectionProps, 'doc' | 'yDoc' | 'objects'>) {
	const edit = useEdit()
	const locked = objects.every(({ id }) => isLocked(doc, id))
	return {
		locked,
		/** The lock is the layer's, so it cannot be opened on the objects */
		layerLocked: objects.every(
			({ id }) => lockedContainerOf(doc, doc.o.get(id)?.p) !== undefined
		),
		toggleLock() {
			edit(() => {
				for (const { id } of objects) updateObject(yDoc, doc, id, { locked: !locked })
			})
		}
	}
}

// vim: ts=4
