// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Prototype-based inheritance operations for objects
 *
 * Objects can have a `proto` field pointing to a prototype object.
 * This enables single-level inheritance where instances inherit from prototypes.
 *
 * - No chaining: Only one level of inheritance (instance → prototype)
 * - When duplicating an instance: Copy proto reference + all local overrides
 * - Local fields override prototype fields
 */

import * as Y from 'yjs'

import type { ContainerId, ObjectId, ViewId } from './ids'
import { toObjectId, toStyleId } from './ids'
import type {
	ConnectorObject,
	ImageObject,
	LineObject,
	PrezilloObject,
	QrCodeObject,
	QrErrorCorrection,
	RectObject,
	TableGridObject,
	TextObject
} from './runtime-types'
import { dropInheritedHide, settleInherited } from './step-ops'
import type {
	QrErrorCorrectionLevel,
	StoredImage,
	StoredObject,
	YPrezilloDocument
} from './stored-types'
import { effectiveHeight } from './text-fit'
import {
	expandAlt,
	expandArrowStyle,
	expandCrop,
	expandObject,
	expandShapeStyle,
	expandTextFit,
	expandTextStyle
} from './type-converters'

/** Map stored QR error correction levels to runtime names */
const QR_ECL_MAP: Record<QrErrorCorrectionLevel, QrErrorCorrection> = {
	L: 'low',
	M: 'medium',
	Q: 'quartile',
	H: 'high'
}

/**
 * Resolve an object with prototype inheritance (single level)
 * If the object has a prototype, merges prototype values with local overrides.
 * The height is the effective one, for reading only: see `effectiveHeight`.
 */
export function resolveObject(
	doc: YPrezilloDocument,
	objectId: ObjectId
): PrezilloObject | undefined {
	const stored = doc.o.get(objectId)
	const object = stored && resolveStored(doc, objectId, stored)
	if (object) object.height = effectiveHeight(doc, objectId, stored) ?? object.height
	return object
}

function resolveStored(
	doc: YPrezilloDocument,
	objectId: ObjectId,
	stored: StoredObject
): PrezilloObject | undefined {
	// No prototype - return expanded object directly
	if (!stored.proto) {
		// Check for required fields (prototype objects may lack these)
		if (!stored.xy || !stored.wh) {
			// This is likely a prototype object - skip it
			return undefined
		}
		return expandObject(objectId, stored)
	}

	// Has prototype - get prototype and merge (single level, no recursion)
	const protoStored = doc.o.get(stored.proto)
	if (!protoStored) {
		// Prototype not found - can only expand if instance has required fields
		if (!stored.xy || !stored.wh) {
			console.warn(
				`Object ${objectId} has missing prototype ${stored.proto} and lacks required fields`
			)
			return undefined
		}
		return expandObject(objectId, stored)
	}

	// Merge: prototype values as base, local values as overrides
	return mergeObjectWithPrototype(objectId, stored, protoStored)
}

/**
 * Merge an instance object with its prototype
 * Local fields override prototype fields
 */
function mergeObjectWithPrototype(
	objectId: string,
	instance: StoredObject,
	prototype: StoredObject
): PrezilloObject {
	// Start with expanded prototype
	const base = expandObject(objectId, prototype)

	// Override with locally defined fields from instance
	// A field is "locally defined" if it exists in the stored instance

	// Position
	if (instance.xy !== undefined) {
		base.x = instance.xy[0]
		base.y = instance.xy[1]
	}

	// Size
	if (instance.wh !== undefined) {
		base.width = instance.wh[0]
		base.height = instance.wh[1]
	}

	// Transform
	if (instance.r !== undefined) base.rotation = instance.r
	if (instance.pv !== undefined) {
		base.pivotX = instance.pv[0]
		base.pivotY = instance.pv[1]
	}

	// Appearance
	if (instance.o !== undefined) base.opacity = instance.o
	if (instance.v !== undefined) base.visible = instance.v !== false
	if (instance.k !== undefined) base.locked = instance.k === true
	if (instance.hid !== undefined) base.hidden = instance.hid === true
	if (instance.pin !== undefined) base.pinned = instance.pin === true

	// Metadata
	if (instance.n !== undefined) base.name = instance.n
	// The copy history is the instance's own, never the prototype's
	base.copiedFrom = instance.cf

	// Page/parent association (these should always be from instance)
	if (instance.vi !== undefined) base.pageId = toObjectId(instance.vi) as unknown as ViewId
	if (instance.p !== undefined) base.parentId = toObjectId(instance.p) as unknown as ContainerId

	// Style references - instance can have its own style refs that override prototype's
	// Extract style fields directly without calling expandObject (which requires xy/wh)
	if (instance.si !== undefined || instance.s !== undefined) {
		base.shapeStyleId = instance.si ? toStyleId(instance.si) : undefined
		base.style = expandShapeStyle(instance.s)
	}

	if (instance.ti !== undefined || instance.ts !== undefined) {
		base.textStyleId = instance.ti ? toStyleId(instance.ti) : undefined
		base.textStyle = expandTextStyle(instance.ts)
	}

	// Type-specific fields - use instance values if present
	// This requires checking each type and their specific fields
	mergeTypeSpecificFields(base, instance, prototype)

	// Set the prototype reference in the result
	base.prototypeId = toObjectId(instance.proto!)

	// Use instance's own ID
	base.id = toObjectId(objectId)

	return base
}

/**
 * Merge type-specific fields from instance over prototype
 */
function mergeTypeSpecificFields(
	result: PrezilloObject,
	instance: StoredObject,
	_prototype: StoredObject
): void {
	// Handle type-specific fields based on object type
	switch (instance.t) {
		case 'R': // Rect
			if ('cr' in instance && instance.cr !== undefined) {
				;(result as RectObject).cornerRadius = instance.cr
			}
			break

		case 'T': // Text
			if ('tx' in instance && instance.tx !== undefined) {
				;(result as TextObject).text = instance.tx
			}
			if ('tf' in instance && instance.tf !== undefined) {
				;(result as TextObject).textFit = expandTextFit(instance.tf)
			}
			break

		case 'I': // Image; a null crop is an explicit "uncropped"
			if ('fid' in instance && instance.fid !== undefined) {
				;(result as ImageObject).fileId = instance.fid
			}
			if ('cp' in instance && instance.cp !== undefined) {
				;(result as ImageObject).crop = expandCrop(instance.cp)
			}
			if ('alt' in instance && instance.alt !== undefined) {
				;(result as ImageObject).alt = expandAlt(instance.alt)
			}
			break

		case 'Q': // QR Code
			if ('url' in instance && instance.url !== undefined) {
				;(result as QrCodeObject).url = instance.url
			}
			if ('ecl' in instance && instance.ecl !== undefined) {
				;(result as QrCodeObject).errorCorrection = QR_ECL_MAP[instance.ecl]
			}
			if ('fg' in instance && instance.fg !== undefined) {
				;(result as QrCodeObject).foreground = instance.fg
			}
			if ('bg' in instance && instance.bg !== undefined) {
				;(result as QrCodeObject).background = instance.bg
			}
			break

		case 'L': // Line; a null arrow is an explicit none
			if ('pts' in instance && instance.pts !== undefined) {
				;(result as LineObject).points = instance.pts
			}
			if ('sa' in instance && instance.sa !== undefined) {
				;(result as LineObject).startArrow = expandArrowStyle(instance.sa)
			}
			if ('ea' in instance && instance.ea !== undefined) {
				;(result as LineObject).endArrow = expandArrowStyle(instance.ea)
			}
			break

		case 'C': // Connector; its sa/ea are anchors
			if ('sar' in instance && instance.sar !== undefined) {
				;(result as ConnectorObject).startArrow = expandArrowStyle(instance.sar)
			}
			if ('ear' in instance && instance.ear !== undefined) {
				;(result as ConnectorObject).endArrow = expandArrowStyle(instance.ear)
			}
			break

		case 'Tg': // Table grid
			if ('c' in instance && instance.c !== undefined) {
				;(result as TableGridObject).cols = instance.c
			}
			if ('rw' in instance && instance.rw !== undefined) {
				;(result as TableGridObject).rows = instance.rw
			}
			break

		// Add other type-specific handling as needed
		// For most types, the base fields are sufficient
	}
}

/**
 * Check if an object is an instance (has a prototype)
 */
export function isInstance(doc: YPrezilloDocument, objectId: ObjectId): boolean {
	const stored = doc.o.get(objectId)
	return stored?.proto !== undefined
}

// ============================================================================
// Prototype resolution helpers for stored objects
// These are used throughout the codebase to resolve inherited properties
// ============================================================================

/**
 * Get resolved xy coordinates for a stored object.
 * Returns object's own xy if present, otherwise resolves from prototype.
 * Returns null if neither object nor prototype have xy.
 */
export function getResolvedXy(
	doc: YPrezilloDocument,
	object: StoredObject
): [number, number] | null {
	if (object.xy) return object.xy
	if (object.proto) {
		const proto = doc.o.get(object.proto as ObjectId)
		if (proto?.xy) return proto.xy
	}
	return null
}

/**
 * Get resolved wh dimensions for a stored object.
 * Returns object's own wh if present, otherwise resolves from prototype.
 * Returns null if neither object nor prototype have wh.
 */
export function getResolvedWh(
	doc: YPrezilloDocument,
	object: StoredObject
): [number, number] | null {
	if (object.wh) return object.wh
	if (object.proto) {
		const proto = doc.o.get(object.proto as ObjectId)
		if (proto?.wh) return proto.wh
	}
	return null
}

/** Attribute on an own `Y.Text`: a box that is blank on purpose. It counts only while the text is empty */
const BLANK = 'blank'

/**
 * The text to show for an object:
 *
 * | Own `Y.Text`     | Mark | Shown                |
 * |------------------|------|----------------------|
 * | has content      | any  | own text             |
 * | empty or missing | no   | the prototype's text |
 * | empty            | yes  | blank                |
 *
 * The prototype's text is only shown, never written into the instance: two clients that each write
 * a copy lose text or double it. The mark is on the text, not in `doc.o`, whose records are replaced
 * whole, so that a concurrent move would erase it.
 */
export function resolveRichText(doc: YPrezilloDocument, objectId: ObjectId): Y.Text | undefined {
	const own = doc.rt.get(objectId)
	if (own && (own.length > 0 || own.getAttribute(BLANK))) return own
	const proto = doc.o.get(objectId)?.proto
	return (proto ? doc.rt.get(proto) : undefined) ?? own
}

/** Whether a text object is an instance that shows its prototype's text */
export function isTextInherited(doc: YPrezilloDocument, objectId: ObjectId): boolean {
	const stored = doc.o.get(objectId)
	if (stored?.t !== 'T' || !stored.proto) return false
	const own = doc.rt.get(objectId)
	return !own || (own.length === 0 && !own.getAttribute(BLANK))
}

/** Mark an object's empty text as blank on purpose, so that it does not show the prototype's */
export function setTextBlank(yDoc: Y.Doc, doc: YPrezilloDocument, objectId: ObjectId): void {
	yDoc.transact(() => {
		let own = doc.rt.get(objectId)
		if (!own) {
			own = new Y.Text()
			doc.rt.set(objectId, own)
		}
		own.setAttribute(BLANK, true)
	}, yDoc.clientID)
}

/** Drop an instance's own text, so that it shows the prototype's again */
export function resetText(yDoc: Y.Doc, doc: YPrezilloDocument, objectId: ObjectId): void {
	const own = doc.rt.get(objectId)
	if (!own || !isInstance(doc, objectId)) return
	yDoc.transact(() => {
		own.delete(0, own.length)
		own.removeAttribute(BLANK)
	}, yDoc.clientID)
}

/** A new `Y.Text` with the content and the blank mark of `text` */
export function copyRichText(text: Y.Text): Y.Text {
	const copy = new Y.Text()
	copy.applyDelta(text.toDelta())
	if (text.getAttribute(BLANK)) copy.setAttribute(BLANK, true)
	return copy
}

/**
 * Give a text object that shows its prototype's text a copy of its own. Opens no transaction, so
 * the caller's origin decides about undo; a detach calls it while `proto` is still set and the
 * prototype still exists.
 *
 * Always a new `Y.Text`, never a write into the existing one: of two concurrent detaches one wins,
 * where two inserts into one text would double it. The limit of that: the first text a peer types
 * into the box concurrently with the detach can be lost.
 */
function copyInheritedText(doc: YPrezilloDocument, objectId: ObjectId): void {
	if (doc.o.get(objectId)?.t !== 'T') return
	const own = doc.rt.get(objectId)
	const shown = resolveRichText(doc, objectId)
	if (own && shown === own) return
	const copy = new Y.Text()
	if (shown) copy.applyDelta(shown.toDelta())
	doc.rt.set(objectId, copy)
}

/**
 * Get all instances of a prototype object
 */
export function getInstancesOfPrototype(doc: YPrezilloDocument, prototypeId: ObjectId): ObjectId[] {
	const instances: ObjectId[] = []
	doc.o.forEach((obj, id) => {
		if (obj.proto === prototypeId) {
			instances.push(toObjectId(id))
		}
	})
	return instances
}

/**
 * Detach an instance from its prototype.
 * Copies all inherited values from the prototype to the instance,
 * then removes the proto reference, making it a standalone object.
 */
export function detachInstance(yDoc: Y.Doc, doc: YPrezilloDocument, objectId: ObjectId): void {
	if (!isInstance(doc, objectId)) return
	yDoc.transact(() => detachFromPrototype(doc, objectId), yDoc.clientID)
}

/** Make an instance a plain object that keeps its look, also in the steps. Opens no transaction. */
export function detachFromPrototype(doc: YPrezilloDocument, objectId: ObjectId): void {
	const obj = doc.o.get(objectId)
	if (!obj?.proto) return
	const proto = doc.o.get(obj.proto)
	copyInheritedText(doc, objectId)
	settleInherited(doc, objectId, proto)
	doc.o.set(objectId, dropInheritedHide(doc, objectId, obj, detachedObject(obj, proto)))
}

/**
 * An instance as a plain object: prototype fields as base, instance overrides, its own parent kept.
 * Styles merge per property, as on the canvas, so one override does not drop the prototype's others.
 */
export function detachedObject(obj: StoredObject, proto: StoredObject | undefined): StoredObject {
	const merged = { ...proto, ...obj } as StoredObject
	if (proto?.s) {
		merged.s = { ...proto.s, ...obj.s }
		// The instance's own plain fill hid the prototype's gradient
		if (obj.s?.f !== undefined && obj.s.fg === undefined) delete merged.s.fg
	}
	if (proto?.ts) merged.ts = { ...proto.ts, ...obj.ts }
	delete merged.proto
	if (obj.p === undefined) delete merged.p
	if (obj.cf === undefined) delete merged.cf
	return merged
}

// ============================================================================
// Property Group Operations for Lock/Unlock UI
// ============================================================================

/**
 * Property groups for lock/unlock UI in property panel
 */
export type PropertyGroup =
	| 'position'
	| 'size'
	| 'rotation'
	| 'pivot'
	| 'opacity'
	| 'shapeStyle' // Combined fill + stroke + shadow
	| 'textStyle'
	| 'textFit'
	| 'cornerRadius'
	| 'arrows' // Lines and connectors only
	| 'qrUrl'
	| 'qrColors'
	| 'qrErrorCorrection'
	| 'tableGrid' // Columns and rows
	| 'picture' // File and crop: a crop is in fractions of its own file
	| 'alt'
	| 'pin'

/**
 * Mapping from property groups to stored field names; read it through `groupFields`
 */
const propertyGroupFields: Record<PropertyGroup, string[]> = {
	position: ['xy'],
	size: ['wh'],
	rotation: ['r'],
	pivot: ['pv'],
	opacity: ['o'],
	shapeStyle: ['si', 's'], // Shape style contains fill + stroke + shadow
	textStyle: ['ti', 'ts'],
	textFit: ['tf'],
	cornerRadius: ['cr'],
	arrows: [], // By type, see `groupFields`
	qrUrl: ['url'],
	qrColors: ['fg', 'bg'],
	qrErrorCorrection: ['ecl'],
	tableGrid: ['c', 'rw'],
	picture: ['fid', 'cp'],
	alt: ['alt'],
	pin: ['pin']
}

export const PROPERTY_GROUPS = Object.keys(propertyGroupFields) as PropertyGroup[]

/** The stored fields of a group on this object. A line is drawn from `pts`, so they go with its size */
function groupFields(stored: StoredObject, group: PropertyGroup): string[] {
	if (stored.t === 'L' && group === 'size') return ['wh', 'pts']
	if (stored.t === 'L' && group === 'arrows') return ['sa', 'ea']
	// A connector's `sa`/`ea` are anchors
	if (stored.t === 'C' && group === 'arrows') return ['sar', 'ear']
	return propertyGroupFields[group]
}

/**
 * Fields a prototype omits at their default. Unlocking must write that default, or the group
 * would stay locked. For an arrow it is `null`, the explicit none.
 */
const omittedFieldDefaults: Record<string, unknown> = {
	r: 0,
	o: 1,
	pv: [0.5, 0.5],
	pin: false,
	sa: null,
	ea: null,
	sar: null,
	ear: null
}

/**
 * Check if a property group is overridden (has local values instead of inheriting from prototype)
 * Returns false if object is not an instance
 */
function isPropertyGroupOverridden(
	doc: YPrezilloDocument,
	objectId: ObjectId,
	group: PropertyGroup
): boolean {
	const stored = doc.o.get(objectId)
	if (!stored?.proto) return false // Not an instance

	const fields = groupFields(stored, group)
	return fields.some(
		(field) => (stored as unknown as Record<string, unknown>)[field] !== undefined
	)
}

/**
 * Check if a property group is locked (not overridden, inheriting from prototype)
 * Returns false if object is not an instance (non-instances are always "unlocked")
 */
export function isPropertyGroupLocked(
	doc: YPrezilloDocument,
	objectId: ObjectId,
	group: PropertyGroup
): boolean {
	const stored = doc.o.get(objectId)
	if (!stored?.proto) return false // Not an instance, always unlocked

	return !isPropertyGroupOverridden(doc, objectId, group)
}

/**
 * Unlock a property group by copying the prototype value to the instance
 * This makes the property editable (creates a local override with current value)
 */
export function unlockPropertyGroup(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	group: PropertyGroup
): void {
	const stored = doc.o.get(objectId)
	if (!stored?.proto) return // Not an instance

	const protoStored = doc.o.get(stored.proto)
	if (!protoStored) return // Prototype not found

	yDoc.transact(() => {
		const obj = doc.o.get(objectId)
		if (!obj) return

		const updated = { ...obj }
		const fields = groupFields(obj, group)

		// Copy each field from prototype to instance (creating override)
		for (const field of fields) {
			const protoValue =
				(protoStored as unknown as Record<string, unknown>)[field] ??
				omittedFieldDefaults[field]
			if (protoValue !== undefined) {
				// Deep copy arrays to avoid shared references
				;(updated as unknown as Record<string, unknown>)[field] = Array.isArray(protoValue)
					? [...protoValue]
					: typeof protoValue === 'object' && protoValue !== null
						? { ...protoValue }
						: protoValue
			}
		}

		doc.o.set(objectId, updated as StoredObject)
	}, yDoc.clientID)
}

/**
 * Unlock a property group unless it is already overridden: unlocking again would replace the
 * instance's own value with the template's. No-op on a plain object.
 */
export function unlockIfLocked(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	group: PropertyGroup
): void {
	if (isPropertyGroupLocked(doc, objectId, group)) unlockPropertyGroup(yDoc, doc, objectId, group)
}

type Point = [number, number]

/** Where a point of the object, in fractions of its box, is once the object is rotated */
function rotatedPoint(
	doc: YPrezilloDocument,
	objectId: ObjectId,
	stored: StoredObject,
	[x, y]: Point,
	[atX, atY]: Point
): Point {
	const proto = stored.proto ? doc.o.get(stored.proto) : undefined
	const wh = getResolvedWh(doc, stored) ?? [0, 0]
	const width = wh[0]
	const height = effectiveHeight(doc, objectId, stored) ?? wh[1]
	const [px, py] = stored.pv ?? proto?.pv ?? [0.5, 0.5]
	const radians = ((stored.r ?? proto?.r ?? 0) * Math.PI) / 180
	const cos = Math.cos(radians)
	const sin = Math.sin(radians)
	const dx = (atX - px) * width
	const dy = (atY - py) * height
	return [x + px * width + dx * cos - dy * sin, y + py * height + dx * sin + dy * cos]
}

/** The position at which the center of the object is shown at `center` */
function positionAround(
	doc: YPrezilloDocument,
	objectId: ObjectId,
	stored: StoredObject,
	center: Point
): Point {
	const [x, y] = rotatedPoint(doc, objectId, stored, [0, 0], [0.5, 0.5])
	return [center[0] - x, center[1] - y]
}

/**
 * Where the center of an object with an own position has to be after a reset of `group`;
 * undefined if the position can stay
 */
function shownCenterAfterReset(
	doc: YPrezilloDocument,
	objectId: ObjectId,
	before: StoredObject,
	after: StoredObject,
	group: PropertyGroup
): Point | undefined {
	if (!before.xy) return undefined
	if (group === 'pivot') {
		const proto = before.proto ? doc.o.get(before.proto) : undefined
		if (!before.pv || !(before.r ?? proto?.r)) return undefined
		return rotatedPoint(doc, objectId, before, before.xy, [0.5, 0.5])
	}
	// Only moving an edge of the crop stores a size with it; moving the picture leaves the box alone
	if (before.t !== 'I' || after.t !== 'I' || !before.wh || after.wh) return undefined
	const crop = expandCrop(before.cp)
	if (!crop) return undefined
	// The part of the picture that will be in the middle of the box: the template's crop is for the
	// template's file, and an uncropped picture is centered
	const proto = before.proto ? doc.o.get(before.proto) : undefined
	const next = before.fid === undefined && proto?.t === 'I' ? expandCrop(proto.cp) : undefined
	const [x, y, w, h] = next ?? [0, 0, 1, 1]
	return rotatedPoint(doc, objectId, before, before.xy, [
		(x + w / 2 - crop[0]) / crop[2],
		(y + h / 2 - crop[1]) / crop[3]
	])
}

/**
 * Whether resetting the group changes the pivot or the crop, which no step can record: at a step
 * it would change the whole slide
 */
export function resetChangesSlide(
	doc: YPrezilloDocument,
	objectId: ObjectId,
	group: PropertyGroup
): boolean {
	if (group === 'pivot' || group === 'picture') return true
	const stored = doc.o.get(objectId)
	return group === 'size' && stored?.t === 'I' && !!stored.cp
}

/**
 * Reset (lock) a property group by removing the local override
 * The property will then inherit from the prototype.
 * The crop and the box of an image belong together, or the picture would be stretched: resetting
 * one resets the other too.
 * An own position is adjusted, so that what is shown does not jump: moving the pivot of a rotated
 * object and cropping an edge have both written one.
 */
export function resetPropertyGroup(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	group: PropertyGroup
): void {
	const stored = doc.o.get(objectId)
	if (!stored?.proto) return // Not an instance

	yDoc.transact(() => {
		const obj = doc.o.get(objectId)
		if (!obj) return

		const updated = { ...obj }
		const fields = groupFields(obj, group)

		// Remove each field (so it inherits from prototype)
		for (const field of fields) {
			delete (updated as unknown as Record<string, unknown>)[field]
		}

		if (obj.t === 'I') {
			const image = updated as Partial<StoredImage>
			if (group === 'size' && obj.cp) {
				// The template's crop is for the template's file
				if (obj.fid !== undefined) image.cp = null
				else delete image.cp
			}
			if (group === 'picture' && obj.cp !== undefined) delete image.wh
		}

		if (obj.xy) {
			const center = shownCenterAfterReset(doc, objectId, obj, updated as StoredObject, group)
			if (center) updated.xy = positionAround(doc, objectId, updated as StoredObject, center)
		}

		doc.o.set(objectId, updated as StoredObject)
	}, yDoc.clientID)
}

// ============================================================================
// Per-Field Text Style Operations
// For granular lock/unlock/reset of individual text style properties
// ============================================================================

/** Text style field names */
export type TextStyleField =
	'ff' | 'fs' | 'fw' | 'fi' | 'td' | 'fc' | 'ta' | 'va' | 'lh' | 'ls' | 'lb'

/**
 * Check if a specific text style field is overridden (has local value)
 * Returns false if object is not an instance
 */
export function isTextStyleFieldOverridden(
	doc: YPrezilloDocument,
	objectId: ObjectId,
	field: TextStyleField
): boolean {
	const stored = doc.o.get(objectId)
	if (!stored?.proto) return false
	return stored.ts?.[field] !== undefined
}

/**
 * Unlock a text style field by copying the prototype's value to the instance
 * This creates a local override with the current inherited value
 */
export function unlockTextStyleField(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	field: TextStyleField
): void {
	const stored = doc.o.get(objectId)
	if (!stored?.proto) return

	const protoStored = doc.o.get(stored.proto)
	if (!protoStored) return

	yDoc.transact(() => {
		const obj = doc.o.get(objectId)
		if (!obj) return

		// Get the prototype's value for this field
		const protoValue = protoStored.ts?.[field]
		if (protoValue === undefined) return

		// Copy to instance
		const newTs = { ...(obj.ts || {}), [field]: protoValue }
		doc.o.set(objectId, { ...obj, ts: newTs } as StoredObject)
	}, yDoc.clientID)
}

/**
 * Reset a text style field to inherit from prototype
 * Removes the local override for this field
 */
export function resetTextStyleField(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	field: TextStyleField
): void {
	const stored = doc.o.get(objectId)
	if (!stored?.proto || !stored.ts) return

	yDoc.transact(() => {
		const obj = doc.o.get(objectId)
		if (!obj?.ts) return

		const newTs = { ...obj.ts }
		delete newTs[field]

		// If no fields left, remove ts entirely
		const hasProps = Object.keys(newTs).length > 0
		doc.o.set(objectId, { ...obj, ts: hasProps ? newTs : undefined } as StoredObject)
	}, yDoc.clientID)
}

// vim: ts=4
