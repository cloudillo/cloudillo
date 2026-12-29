// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Object CRUD operations
 */

import { type ZOrderOp, zOrderTarget } from '@cloudillo/canvas-tools'
import { deleteItems, dropRepeats } from '@cloudillo/crdt'
import { LAYOUT_ORIGIN, naturalSizeChanged } from '@cloudillo/react'
import * as Y from 'yjs'

import { getContainerChildren } from './document'
import type { ContainerId, ObjectId, ViewId } from './ids'
import { generateObjectId } from './ids'
import {
	detachedObject,
	detachFromPrototype,
	getInstancesOfPrototype,
	getResolvedWh,
	getResolvedXy,
	resolveObject,
	resolveRichText
} from './prototype-ops'
import type * as Runtime from './runtime-types'
import type { PrezilloObject } from './runtime-types'
import {
	copyObjectEntries,
	deleteObjectEntries,
	dropInheritedHide,
	settleInherited
} from './step-ops'
import type {
	ArrowDef,
	ChildRef,
	ShapeStyle,
	StoredConnector,
	StoredDocEmbed,
	StoredEmbed,
	StoredImage,
	StoredLine,
	StoredObject,
	StoredPaletteRef,
	StoredPath,
	StoredPollFrame,
	StoredPolygon,
	StoredQrCode,
	StoredRect,
	StoredSymbol,
	StoredTableGrid,
	StoredText,
	YPrezilloDocument
} from './stored-types'
import { getTemplateIdForPrototype } from './template-ops'
import { effectiveHeight, isGrowingText } from './text-fit'
import { getAbsolutePositionStored } from './transforms'
import {
	compactAnchorPoint,
	compactArrowStyle,
	compactObject,
	compactShapeStyle,
	compactTextStyle,
	expandObject,
	isKnownObjectType
} from './type-converters'
import { getViewOrigin } from './view-layout'

/**
 * Add a new object to the document.
 * @param pageId - If provided, object coordinates are page-relative
 */
export function addObject(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	object: PrezilloObject,
	parentId?: ContainerId,
	insertIndex?: number,
	pageId?: ViewId
): ObjectId {
	const objectId = object.id || generateObjectId()
	const stored = compactObject({ ...object, id: objectId, parentId, pageId })

	yDoc.transact(() => {
		// Store the object
		doc.o.set(objectId, stored)

		// For text objects, create Y.Text entry in doc.rt
		if (stored.t === 'T') {
			const yText = new Y.Text()
			const textContent = (stored as StoredText).tx
			if (textContent) {
				yText.insert(0, textContent)
			}
			doc.rt.set(objectId, yText)
			// Remove tx from stored object (content lives in doc.rt)
			if (textContent !== undefined) {
				const updated = { ...stored }
				delete (updated as StoredText).tx
				doc.o.set(objectId, updated)
			}
		}

		// Create child reference
		const childRef: ChildRef = [0, objectId]

		// Add to parent's children or root
		if (parentId) {
			const children = getContainerChildren(yDoc, doc, parentId)
			if (insertIndex !== undefined && insertIndex < children.length) {
				children.insert(insertIndex, [childRef])
			} else {
				children.push([childRef])
			}
		} else {
			if (insertIndex !== undefined && insertIndex < doc.r.length) {
				doc.r.insert(insertIndex, [childRef])
			} else {
				doc.r.push([childRef])
			}
		}
	}, yDoc.clientID)

	return objectId
}

/**
 * Create a new object with defaults.
 * @param pageId - If provided, x/y are page-relative coordinates
 */
export function createObject(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	type: Exclude<PrezilloObject['type'], 'unknown'>,
	x: number,
	y: number,
	width: number,
	height: number,
	parentId?: ContainerId,
	insertIndex?: number,
	pageId?: ViewId,
	linePoints?: [[number, number], [number, number]]
): ObjectId {
	const objectId = generateObjectId()

	const base = {
		id: objectId,
		x,
		y,
		width,
		height,
		rotation: 0,
		pivotX: 0.5,
		pivotY: 0.5,
		opacity: 1,
		visible: true,
		locked: false,
		hidden: false
	}

	let object: PrezilloObject

	switch (type) {
		case 'rect':
			object = { ...base, type: 'rect' }
			break
		case 'ellipse':
			object = { ...base, type: 'ellipse' }
			break
		case 'line':
			object = {
				...base,
				type: 'line',
				points:
					linePoints ??
					([
						[0, height / 2],
						[width, height / 2]
					] as [[number, number], [number, number]])
			}
			break
		case 'path':
			object = { ...base, type: 'path', pathData: '' }
			break
		case 'polygon':
			object = { ...base, type: 'polygon', points: [], closed: true }
			break
		case 'text':
			object = { ...base, type: 'text', text: '' }
			break
		case 'image':
			object = { ...base, type: 'image', fileId: '' }
			break
		case 'embed':
			object = { ...base, type: 'embed', embedType: 'iframe', src: '' }
			break
		case 'connector':
			object = { ...base, type: 'connector' }
			break
		case 'qrcode':
			object = {
				...base,
				type: 'qrcode',
				url: ''
			}
			break
		case 'pollframe':
			object = {
				...base,
				type: 'pollframe',
				shape: 'rect',
				label: ''
			}
			break
		case 'tablegrid':
			object = {
				...base,
				type: 'tablegrid',
				cols: 3,
				rows: 3,
				// Default style: transparent fill, light gray stroke for grid lines
				style: {
					fill: 'none',
					stroke: '#cccccc',
					strokeWidth: 1
				}
			}
			break
		case 'symbol':
			object = {
				...base,
				type: 'symbol',
				symbolId: '' // Will be set by caller via addObject
			}
			break
		case 'statevar':
			object = {
				...base,
				type: 'statevar',
				varType: 'users'
			}
			break
		default:
			// Unreachable by type: placeholders ('unknown') are never created, only expanded
			throw new Error(`Unknown object type: ${type}`)
	}

	return addObject(yDoc, doc, object, parentId, insertIndex, pageId)
}

/**
 * Get an object by ID (returns runtime type with prototype values resolved)
 */
export function getObject(doc: YPrezilloDocument, objectId: ObjectId): PrezilloObject | undefined {
	return resolveObject(doc, objectId)
}

// Routing type reverse map for connector routing conversion
const ROUTING_REVERSE: Record<Runtime.Routing, 'S' | 'O' | 'C'> = {
	straight: 'S',
	orthogonal: 'O',
	curved: 'C'
}

// Poll frame shape reverse map
const POLL_SHAPE_REVERSE: Record<'rect' | 'ellipse', 'R' | 'E'> = {
	rect: 'R',
	ellipse: 'E'
}

// QR Error correction reverse map
const QR_ERROR_CORRECTION_REVERSE: Record<Runtime.QrErrorCorrection, 'L' | 'M' | 'Q' | 'H'> = {
	low: 'L',
	medium: 'M',
	quartile: 'Q',
	high: 'H'
}

/** A field's own value, else the prototype's. */
function resolvedField<K extends 'pv' | 'r' | 'k'>(
	doc: YPrezilloDocument,
	stored: StoredObject,
	key: K
): StoredObject[K] | undefined {
	return stored[key] ?? (stored.proto ? doc.o.get(stored.proto)?.[key] : undefined)
}

/** Center is the default: omitted on a plain object, explicit on an instance (see `inherited`) */
function setStoredPivot(stored: StoredObject, pv: [number, number]): void {
	if (pv[0] === 0.5 && pv[1] === 0.5 && !stored.proto) delete stored.pv
	else stored.pv = pv
}

/** No arrow: omitted on a plain object, an explicit `null` on an instance (see `inherited`) */
function setStoredArrow<K extends 'sa' | 'ea' | 'sar' | 'ear'>(
	stored: { proto?: string } & { [key in K]?: ArrowDef | null },
	key: K,
	value: unknown
): void {
	const arrow = compactArrowStyle(value as Runtime.ArrowStyle | undefined)
	const target: { [key in K]?: ArrowDef | null } = stored
	if (!arrow && !stored.proto) delete target[key]
	else target[key] = arrow ?? null
}

/**
 * Ungated stored fields whose default value is omitted from the stored object:
 * set the field when the value differs from the default, delete it otherwise.
 * An `inherited` field is stored on an instance even at its default: without the key, the
 * prototype's value would come back.
 */
const SIMPLE_STORED_FIELDS: Record<
	string,
	{
		stored: string
		isDefault: (value: unknown) => boolean
		canonical?: unknown
		inherited?: true
	}
> = {
	rotation: { stored: 'r', isDefault: (v) => v === 0, inherited: true },
	opacity: { stored: 'o', isDefault: (v) => v === 1, inherited: true },
	visible: { stored: 'v', isDefault: (v) => v === true, canonical: false, inherited: true },
	locked: { stored: 'k', isDefault: (v) => v === false, canonical: true, inherited: true },
	hidden: { stored: 'hid', isDefault: (v) => v === false, canonical: true, inherited: true },
	pinned: { stored: 'pin', isDefault: (v) => !v, canonical: true, inherited: true },
	name: { stored: 'n', isDefault: (v) => !v },
	pageId: { stored: 'vi', isDefault: (v) => !v },
	parentId: { stored: 'p', isDefault: (v) => !v },
	prototypeId: { stored: 'proto', isDefault: (v) => !v },
	shapeStyleId: { stored: 'si', isDefault: (v) => !v },
	textStyleId: { stored: 'ti', isDefault: (v) => !v }
}

/**
 * Apply a single runtime property update directly to a stored object.
 * This preserves existing stored properties (like palette refs) that aren't being updated.
 * A default value is omitted on a plain object, but stored on an instance (see `inherited`).
 * @param doc - Read only, for what an instance inherits
 * @param stored - The stored object to update (mutated in place)
 * @param key - The runtime property name
 * @param value - The runtime property value
 */
function applyRuntimeUpdateToStored(
	doc: YPrezilloDocument,
	stored: StoredObject,
	key: string,
	value: unknown
): void {
	switch (key) {
		// Skip immutable fields
		case 'id':
		case 'type':
			break

		// Base position/size fields
		case 'x':
			stored.xy = [value as number, getResolvedXy(doc, stored)?.[1] ?? 0]
			break
		case 'y':
			stored.xy = [getResolvedXy(doc, stored)?.[0] ?? 0, value as number]
			break
		case 'width':
			stored.wh = [value as number, getResolvedWh(doc, stored)?.[1] ?? 0]
			break
		case 'height':
			stored.wh = [getResolvedWh(doc, stored)?.[0] ?? 0, value as number]
			break
		case 'pivotX':
			setStoredPivot(stored, [value as number, resolvedField(doc, stored, 'pv')?.[1] ?? 0.5])
			break
		case 'pivotY':
			setStoredPivot(stored, [resolvedField(doc, stored, 'pv')?.[0] ?? 0.5, value as number])
			break

		// Style: MERGE into existing s, don't replace (preserves palette refs)
		case 'style':
			if (value) {
				const compacted = compactShapeStyle(value as Runtime.ShapeStyle)
				if (compacted) {
					stored.s = { ...(stored.s || {}), ...compacted }
					// A new plain fill replaces the object's own gradient
					if (compacted.f !== undefined && !compacted.fg) delete stored.s.fg
				}
			}
			break

		// Text style: MERGE into existing ts, don't replace (preserves palette refs)
		case 'textStyle':
			if (value) {
				const compacted = compactTextStyle(value as Runtime.TextStyle)
				if (compacted) {
					stored.ts = { ...(stored.ts || {}), ...compacted }
				}
			}
			break

		// Type-specific: Text
		// Note: text content is now stored in doc.rt Y.Text, not in tx.
		// The 'text' runtime field is a read-only plain text representation.
		case 'text':
			// Legacy: only write to tx if explicitly set (for backwards compat during transition)
			break
		case 'textFit':
			if (stored.t === 'T') {
				if (value !== 'grow' && !stored.proto) delete (stored as StoredText).tf
				else (stored as StoredText).tf = value === 'grow' ? 'G' : 'F'
			}
			break

		// Type-specific: Rect
		case 'cornerRadius':
			if (stored.t === 'R') {
				if (!value && !stored.proto) delete (stored as StoredRect).cr
				else {
					;(stored as StoredRect).cr =
						(value as number | [number, number, number, number] | undefined) || 0
				}
			}
			break

		// Type-specific: Image
		case 'fileId':
			if (stored.t === 'I') (stored as StoredImage).fid = value as string
			break
		case 'crop':
			if (stored.t === 'I') {
				if (!value && !stored.proto) delete (stored as StoredImage).cp
				else (stored as StoredImage).cp = (value as Runtime.ImageObject['crop']) ?? null
			}
			break
		case 'alt':
			if (stored.t === 'I') {
				if (!value && !stored.proto) delete (stored as StoredImage).alt
				else (stored as StoredImage).alt = (value as string | undefined) ?? ''
			}
			break

		// Type-specific: Path
		case 'pathData':
			if (stored.t === 'P') (stored as StoredPath).d = value as string
			break

		// Type-specific: Line
		case 'points':
			if (stored.t === 'L') {
				;(stored as StoredLine).pts = value as [[number, number], [number, number]]
			} else if (stored.t === 'G') {
				;(stored as StoredPolygon).pts = value as [number, number][]
			}
			break

		// Type-specific: Polygon
		case 'closed':
			if (stored.t === 'G') {
				if (!value) delete (stored as StoredPolygon).cl
				else (stored as StoredPolygon).cl = value as boolean
			}
			break

		// Type-specific: QrCode
		case 'url':
			if (stored.t === 'Q') (stored as StoredQrCode).url = value as string
			break
		case 'errorCorrection':
			if (stored.t === 'Q') {
				const ecl = value as Runtime.QrErrorCorrection
				if (ecl === 'medium' && !stored.proto) delete (stored as StoredQrCode).ecl
				else (stored as StoredQrCode).ecl = QR_ERROR_CORRECTION_REVERSE[ecl]
			}
			break
		case 'foreground':
			if (stored.t === 'Q') {
				if (value === '#000000' && !stored.proto) delete (stored as StoredQrCode).fg
				else (stored as StoredQrCode).fg = value as string
			}
			break
		case 'background':
			if (stored.t === 'Q') {
				if (value === '#ffffff' && !stored.proto) delete (stored as StoredQrCode).bg
				else (stored as StoredQrCode).bg = value as string
			}
			break

		// Type-specific: TableGrid
		case 'cols':
			if (stored.t === 'Tg') (stored as StoredTableGrid).c = value as number
			break
		case 'rows':
			if (stored.t === 'Tg') (stored as StoredTableGrid).rw = value as number
			break
		case 'columnWidths':
			if (stored.t === 'Tg') {
				if (!value) delete (stored as StoredTableGrid).cw
				else (stored as StoredTableGrid).cw = value as number[]
			}
			break
		case 'rowHeights':
			if (stored.t === 'Tg') {
				if (!value) delete (stored as StoredTableGrid).rh
				else (stored as StoredTableGrid).rh = value as number[]
			}
			break

		// Type-specific: Symbol
		case 'symbolId':
			if (stored.t === 'S') (stored as StoredSymbol).sid = value as string
			break

		// Type-specific: Embed
		case 'embedType':
			if (stored.t === 'M') (stored as StoredEmbed).mt = value as 'iframe' | 'video' | 'audio'
			break
		case 'src':
			if (stored.t === 'M') (stored as StoredEmbed).src = value as string
			break

		// Type-specific: PollFrame
		case 'label':
			if (stored.t === 'F') {
				if (!value) delete (stored as StoredPollFrame).lb
				else (stored as StoredPollFrame).lb = value as string
			}
			break
		case 'shape':
			if (stored.t === 'F') {
				const shape = value as 'rect' | 'ellipse'
				if (shape === 'rect') delete (stored as StoredPollFrame).sh
				else (stored as StoredPollFrame).sh = POLL_SHAPE_REVERSE[shape]
			}
			break

		// Type-specific: Connector
		case 'startObjectId':
			if (stored.t === 'C') {
				if (!value) delete (stored as StoredConnector).so_
				else (stored as StoredConnector).so_ = value as string
			}
			break
		case 'endObjectId':
			if (stored.t === 'C') {
				if (!value) delete (stored as StoredConnector).eo
				else (stored as StoredConnector).eo = value as string
			}
			break
		case 'startAnchor':
			if (stored.t === 'C') {
				const anchor = compactAnchorPoint(value as Runtime.AnchorPoint)
				if (!anchor) delete (stored as StoredConnector).sa
				else (stored as StoredConnector).sa = anchor
			}
			break
		case 'endAnchor':
			if (stored.t === 'C') {
				const anchor = compactAnchorPoint(value as Runtime.AnchorPoint)
				if (!anchor) delete (stored as StoredConnector).ea
				else (stored as StoredConnector).ea = anchor
			}
			break
		case 'waypoints':
			if (stored.t === 'C') {
				if (!value || (value as [number, number][]).length === 0)
					delete (stored as StoredConnector).wp
				else (stored as StoredConnector).wp = value as [number, number][]
			}
			break
		case 'routing':
			if (stored.t === 'C') {
				const routing = value as Runtime.Routing | undefined
				if (!routing) delete (stored as StoredConnector).rt
				else (stored as StoredConnector).rt = ROUTING_REVERSE[routing]
			}
			break

		// Arrow styles (used by both Line and Connector)
		case 'startArrow':
			if (stored.t === 'L') setStoredArrow(stored as StoredLine, 'sa', value)
			else if (stored.t === 'C') setStoredArrow(stored as StoredConnector, 'sar', value)
			break
		case 'endArrow':
			if (stored.t === 'L') setStoredArrow(stored as StoredLine, 'ea', value)
			else if (stored.t === 'C') setStoredArrow(stored as StoredConnector, 'ear', value)
			break

		default: {
			// Ungated simple fields: default value -> omit, else set.
			const simple = SIMPLE_STORED_FIELDS[key]
			if (simple) {
				const s = stored as unknown as Record<string, unknown>
				if (simple.isDefault(value)) {
					if (simple.inherited && stored.proto) s[simple.stored] = value
					else delete s[simple.stored]
				}
				// `??`, not `||`: `canonical: false` must be written, not skipped.
				else s[simple.stored] = simple.canonical ?? value
			}
			break
		}
	}
}

/**
 * Update an existing object.
 * Works directly on stored format to preserve palette references and other data
 * that isn't properly handled by the expand/compact cycle.
 */
export function updateObject(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	updates: Partial<PrezilloObject>
): void {
	const existing = doc.o.get(objectId)
	if (!existing) return

	yDoc.transact(() => {
		if (!isKnownObjectType(existing.t)) {
			// Unknown types round-trip through the placeholder, which never invents xy/wh
			doc.o.set(
				objectId,
				compactObject({ ...expandObject(objectId, existing), ...updates } as PrezilloObject)
			)
			return
		}

		// Clone existing stored object (preserves ALL data including palette refs)
		const updated = { ...existing }

		// Apply each update directly to stored format
		for (const [key, value] of Object.entries(updates)) {
			applyRuntimeUpdateToStored(doc, updated, key, value)
		}

		doc.o.set(objectId, updated)
	}, yDoc.clientID)
}

/**
 * Update object position
 */
export function updateObjectPosition(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	x: number,
	y: number
): void {
	updateObject(yDoc, doc, objectId, { x, y })
}

/**
 * A line's points scaled with its box, or `undefined` if they stay. They are what is drawn. An axis
 * without extent (a horizontal or vertical line) has nothing to scale.
 */
function scaledLinePoints(
	doc: YPrezilloDocument,
	objectId: ObjectId,
	bounds: Partial<Runtime.Bounds>
): Runtime.LineObject['points'] | undefined {
	const stored = doc.o.get(objectId)
	if (stored?.t !== 'L') return undefined
	const wh = getResolvedWh(doc, stored)
	const points = (resolveObject(doc, objectId) as Runtime.LineObject | undefined)?.points
	if (!wh || !points) return undefined

	const scaleX = bounds.width !== undefined && wh[0] ? bounds.width / wh[0] : 1
	const scaleY = bounds.height !== undefined && wh[1] ? bounds.height / wh[1] : 1
	if (scaleX === 1 && scaleY === 1) return undefined
	const [[x1, y1], [x2, y2]] = points
	return [
		[x1 * scaleX, y1 * scaleY],
		[x2 * scaleX, y2 * scaleY]
	]
}

/**
 * A resize by the user. Pass only what the user changed: a height that merely grew to fit the text
 * must not be stored. Changing the height of a growing text box makes it a fixed one. A line's
 * points scale along; an instance gets its own. A flat line stays flat.
 */
export function resizeObject(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	bounds: Partial<Runtime.Bounds>
): void {
	const fix = bounds.height !== undefined && isGrowingText(doc, doc.o.get(objectId))
	const points = scaledLinePoints(doc, objectId, bounds)
	const sized = { ...bounds }
	const stored = doc.o.get(objectId)
	if (stored?.t === 'L') {
		// A box larger than the flat line in it would be wrong
		const wh = getResolvedWh(doc, stored)
		if (wh?.[0] === 0) delete sized.width
		if (wh?.[1] === 0) delete sized.height
	}
	updateObject(yDoc, doc, objectId, {
		...sized,
		...(points && { points }),
		...(fix && { textFit: 'fixed' })
	} as Partial<PrezilloObject>)
}

/**
 * Update object rotation
 */
export function updateObjectRotation(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	rotation: number
): void {
	// Normalize rotation to 0-360 range; the stored write omits 0 on plain objects.
	updateObject(yDoc, doc, objectId, { rotation: ((rotation % 360) + 360) % 360 })
}

/**
 * Update object opacity directly on stored format.
 * Avoids expand/compact cycle which loses palette references in style.
 */
export function updateObjectOpacity(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	opacity: number
): void {
	updateObject(yDoc, doc, objectId, { opacity })
}

/**
 * Update object pivot point
 * When the object has non-zero rotation, also adjusts position to keep the object
 * visually in the same place (compensates for the change in rotation center).
 * @param pivotX - X pivot (0-1), default 0.5 (center)
 * @param pivotY - Y pivot (0-1), default 0.5 (center)
 */
export function updateObjectPivot(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	pivotX: number,
	pivotY: number
): void {
	const existing = doc.o.get(objectId)
	if (!existing) return
	const xy = getResolvedXy(doc, existing)
	const wh = getResolvedWh(doc, existing)
	if (!xy || !wh) return

	yDoc.transact(() => {
		// Clamp to 0-1 range
		const newPx = Math.max(0, Math.min(1, pivotX))
		const newPy = Math.max(0, Math.min(1, pivotY))

		// Get current values
		const [oldPx, oldPy] = resolvedField(doc, existing, 'pv') ?? [0.5, 0.5]
		const rotation = resolvedField(doc, existing, 'r') ?? 0
		const [x, y] = xy
		const width = wh[0]
		const height = effectiveHeight(doc, objectId, existing) ?? wh[1]
		const updated = { ...existing }

		// Calculate position compensation if rotated
		if (rotation !== 0) {
			// When pivot changes on a rotated object, we need to adjust position
			// to keep the visual appearance the same.
			// Formula derived from keeping the rotated visual position constant:
			const dpx = oldPx - newPx
			const dpy = oldPy - newPy
			const radians = rotation * (Math.PI / 180)
			const cos = Math.cos(radians)
			const sin = Math.sin(radians)

			updated.xy = [
				x + width * dpx * (1 - cos) + height * dpy * sin,
				y + height * dpy * (1 - cos) - width * dpx * sin
			]
		}

		setStoredPivot(updated, [newPx, newPy])
		doc.o.set(objectId, updated)
	}, yDoc.clientID)
}

/**
 * Update an object's page association.
 * Converts coordinates between global and page-relative as needed.
 *
 * @param newPageId - Target page (null = make floating with global coords)
 * @param options.preserveGlobalPosition - If true (default), converts coords to keep visual position
 *
 * The object's step entries belong to the steps of the page it leaves, so they are deleted.
 */
export function updateObjectPageAssociation(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	newPageId: ViewId | null,
	options?: { preserveGlobalPosition?: boolean }
): void {
	const object = doc.o.get(objectId)
	if (!object) return

	const currentPageId = object.vi
	// No change needed
	if (currentPageId === newPageId || (currentPageId === undefined && newPageId === null)) return

	const preserveGlobal = options?.preserveGlobalPosition !== false

	// Resolve xy from prototype if needed
	const xy = object.xy ?? (object.proto ? doc.o.get(object.proto as ObjectId)?.xy : undefined)
	if (!xy) return

	yDoc.transact(() => {
		let newX = xy[0]
		let newY = xy[1]

		if (preserveGlobal) {
			// Get current global position
			const globalPos = getAbsolutePositionStored(doc, object)
			if (!globalPos) return

			if (newPageId) {
				// Converting to page-relative: subtract view origin
				const newPage = getViewOrigin(doc, newPageId)
				if (newPage) {
					newX = globalPos.x - newPage.x
					newY = globalPos.y - newPage.y
				}
			} else {
				// Becoming floating: use global coordinates
				newX = globalPos.x
				newY = globalPos.y
			}
		}

		// Build updated object
		const updated: StoredObject = {
			...object,
			xy: [newX, newY] as [number, number]
		}

		if (newPageId) {
			updated.vi = newPageId
		} else {
			delete updated.vi
		}

		deleteObjectEntries(doc, [objectId])
		doc.o.set(objectId, updated)
	}, yDoc.clientID)
}

/**
 * Merge stored-format shape style properties into an object's own style.
 * `undefined` deletes a key, so an instance inherits it again; `NO_SHADOW` is an explicit "none".
 */
export function updateObjectShapeStyle(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	partial: Partial<ShapeStyle>
): void {
	const existing = doc.o.get(objectId)
	if (!existing) return

	const s = Object.fromEntries(
		Object.entries({ ...existing.s, ...partial }).filter(([, value]) => value !== undefined)
	) as ShapeStyle

	yDoc.transact(() => {
		const updated = { ...existing, s }
		if (Object.keys(s).length === 0) delete (updated as Partial<StoredObject>).s
		doc.o.set(objectId, updated)
	}, yDoc.clientID)
}

/**
 * Update text style properties on an object
 * Pass null to delete a property (reset to default). On an instance that would bring the template's
 * value back, so for `td` and `lb`, whose default has no value of its own, null stores an explicit
 * none there (`td: null`, `lb: ''`).
 */
export function updateObjectTextStyle(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	textStyleUpdates: {
		ta?: 'l' | 'c' | 'r' | 'j' | null // textAlign: left/center/right/justify
		va?: 't' | 'm' | 'b' | null // verticalAlign: top/middle/bottom
		ff?: string | null // fontFamily
		fs?: number | null // fontSize
		fw?: 'normal' | 'bold' | number | null // fontWeight
		fi?: boolean | null // fontItalic
		td?: 'u' | 's' | null // textDecoration: underline/strikethrough
		fc?: string | StoredPaletteRef | null // fill color (hex or palette ref)
		lh?: number | null // lineHeight
		ls?: number | null // letterSpacing
		lb?: string | null // listBullet
	}
): void {
	const existing = doc.o.get(objectId)
	if (!existing) return

	// Always use ts - works for both instances and non-instances
	// Resolution handles inheritance automatically
	const existingStyle = existing.ts || {}
	const newStyle: typeof existingStyle = { ...existingStyle }

	// Apply updates (null means delete the property)
	if (textStyleUpdates.ta !== undefined) {
		if (textStyleUpdates.ta === null) delete newStyle.ta
		else newStyle.ta = textStyleUpdates.ta
	}
	if (textStyleUpdates.va !== undefined) {
		if (textStyleUpdates.va === null) delete newStyle.va
		else newStyle.va = textStyleUpdates.va
	}
	if (textStyleUpdates.ff !== undefined) {
		if (textStyleUpdates.ff === null) delete newStyle.ff
		else newStyle.ff = textStyleUpdates.ff
	}
	if (textStyleUpdates.fs !== undefined) {
		if (textStyleUpdates.fs === null) delete newStyle.fs
		else newStyle.fs = textStyleUpdates.fs
	}
	if (textStyleUpdates.fw !== undefined) {
		if (textStyleUpdates.fw === null) delete newStyle.fw
		else newStyle.fw = textStyleUpdates.fw
	}
	if (textStyleUpdates.fi !== undefined) {
		if (textStyleUpdates.fi === null) delete newStyle.fi
		else newStyle.fi = textStyleUpdates.fi
	}
	if (textStyleUpdates.td !== undefined) {
		if (textStyleUpdates.td === null && !existing.proto) delete newStyle.td
		else newStyle.td = textStyleUpdates.td
	}
	if (textStyleUpdates.fc !== undefined) {
		if (textStyleUpdates.fc === null) delete newStyle.fc
		else newStyle.fc = textStyleUpdates.fc
	}
	if (textStyleUpdates.lh !== undefined) {
		if (textStyleUpdates.lh === null) delete newStyle.lh
		else newStyle.lh = textStyleUpdates.lh
	}
	if (textStyleUpdates.ls !== undefined) {
		if (textStyleUpdates.ls === null) delete newStyle.ls
		else newStyle.ls = textStyleUpdates.ls
	}
	if (textStyleUpdates.lb !== undefined) {
		if (textStyleUpdates.lb === null && !existing.proto) delete newStyle.lb
		else newStyle.lb = textStyleUpdates.lb ?? ''
	}

	yDoc.transact(() => {
		const hasProperties = Object.keys(newStyle).length > 0
		doc.o.set(objectId, {
			...existing,
			ts: hasProperties ? newStyle : undefined
		})
	}, yDoc.clientID)
}

/**
 * Delete an object with its step entries
 */
export function deleteObject(yDoc: Y.Doc, doc: YPrezilloDocument, objectId: ObjectId): void {
	const object = doc.o.get(objectId)
	if (!object) return

	// Template instances cannot be deleted - hide them instead
	if (object.proto && object.vi) {
		yDoc.transact(() => {
			// An `in` effect or a recorded visibility would show it again
			deleteObjectEntries(doc, [objectId])
			const updated = { ...object, hid: true as const }
			doc.o.set(objectId, updated)
		}, yDoc.clientID)
		return
	}

	yDoc.transact(() => {
		// Remove from parent's children
		if (object.p) {
			const children = doc.ch.get(object.p)
			if (children) {
				removeChildRef(children, [0, objectId])
			}
		} else {
			removeChildRef(doc.r, [0, objectId])
		}

		// Clean up Y.Text entry for text objects
		if (object.t === 'T') {
			doc.rt.delete(objectId)
		}

		// Delete object
		deleteObjectEntries(doc, [objectId])
		doc.o.delete(objectId)
	}, yDoc.clientID)
}

/**
 * Delete a prototype object and handle its instances
 * @param strategy - 'delete-instances' removes instances, 'detach-instances' copies prototype values to instances
 */
export function deletePrototypeWithInstances(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	prototypeId: ObjectId,
	strategy: 'delete-instances' | 'detach-instances' = 'delete-instances'
): void {
	const instances = getInstancesOfPrototype(doc, prototypeId)
	// Find which template this prototype belongs to
	const templateId = getTemplateIdForPrototype(doc, prototypeId)

	yDoc.transact(() => {
		deleteObjectEntries(
			doc,
			strategy === 'delete-instances' ? [...instances, prototypeId] : [prototypeId]
		)
		if (strategy === 'delete-instances') {
			// Delete all instances first
			for (const instanceId of instances) {
				const instance = doc.o.get(instanceId)
				if (!instance) continue

				// Remove from parent's children
				if (instance.p) {
					const children = doc.ch.get(instance.p)
					if (children) {
						removeChildRef(children, [0, instanceId])
					}
				} else {
					removeChildRef(doc.r, [0, instanceId])
				}

				// Delete instance
				doc.o.delete(instanceId)
			}
		} else {
			// Detach: copy prototype values to instances
			if (doc.o.has(prototypeId)) {
				for (const instanceId of instances) detachFromPrototype(doc, instanceId)
			}
		}

		// Remove prototype from template's tpo array
		if (templateId) {
			const protoArray = doc.tpo.get(templateId)
			if (protoArray) {
				const index = protoArray.toArray().indexOf(prototypeId)
				if (index !== -1) {
					protoArray.delete(index, 1)
				}
			}
		}

		// Now delete the prototype itself
		const prototype = doc.o.get(prototypeId)
		if (prototype) {
			// Remove from parent's children
			if (prototype.p) {
				const children = doc.ch.get(prototype.p)
				if (children) {
					removeChildRef(children, [0, prototypeId])
				}
			} else {
				removeChildRef(doc.r, [0, prototypeId])
			}

			// Delete prototype
			doc.o.delete(prototypeId)
		}
	}, yDoc.clientID)
}

/**
 * Move object to different parent/position
 */
export function moveObject(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	newParentId: ContainerId | undefined,
	insertIndex?: number
): void {
	const object = doc.o.get(objectId)
	if (!object) return

	yDoc.transact(() => {
		moveChildRef(yDoc, doc, [0, objectId], newParentId, insertIndex)

		// Update object's parentId
		doc.o.set(objectId, { ...object, p: newParentId })
	}, yDoc.clientID)
}

/**
 * Reorder object within same parent (change z-index)
 */
export function reorderObject(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	newIndex: number
): void {
	const object = doc.o.get(objectId)
	if (!object) return

	const children = object.p ? doc.ch.get(object.p) : doc.r

	if (!children) return

	yDoc.transact(() => {
		reorderChildRef(children, [0, objectId], newIndex)
	}, yDoc.clientID)
}

/** Moves the objects within their containers. They keep their order among themselves. */
export function reorderObjects(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectIds: Iterable<ObjectId>,
	operation: ZOrderOp
): void {
	const selected = new Set<string>(objectIds)
	const byParent = new Map<Y.Array<ChildRef>, string[]>()
	for (const id of selected) {
		const object = doc.o.get(id)
		const children = object && (object.p ? doc.ch.get(object.p) : doc.r)
		if (children) byParent.set(children, [...(byParent.get(children) ?? []), id])
	}

	const oneStep = operation === 'forward' || operation === 'backward'
	// The object that ends up furthest goes last to an end, but first by one step
	const ascending = operation === 'toFront' || operation === 'backward'

	yDoc.transact(() => {
		for (const [children, ids] of byParent) {
			dropRepeatedRefs(children)
			const ordered = ids
				.map((id) => ({ id, index: findChildRefIndex(children, [0, id]) }))
				.filter(({ index }) => index >= 0)
				.sort((a, b) => (ascending ? a.index - b.index : b.index - a.index))

			for (const { id } of ordered) {
				// Again: the moves before it can have shifted it
				const index = findChildRefIndex(children, [0, id])
				const target = zOrderTarget(index, children.length, operation)
				if (target < 0) continue
				// Objects already at the edge must not swap among themselves
				if (oneStep) {
					const [type, neighbour] = children.get(target)
					if (type === 0 && selected.has(neighbour)) continue
				}
				children.delete(index, 1)
				children.insert(target, [[0, id]])
			}
		}
	}, yDoc.clientID)
}

/**
 * Toggle object visibility
 */
export function toggleObjectVisibility(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId
): void {
	const object = resolveObject(doc, objectId)
	if (object) updateObject(yDoc, doc, objectId, { visible: !object.visible })
}

/** The nearest locked container: the given one or any around it */
export function lockedContainerOf(
	doc: YPrezilloDocument,
	containerId: string | undefined
): ContainerId | undefined {
	// Concurrent moves can leave containers inside each other
	const seen = new Set<string>()
	let id = containerId
	while (id && !seen.has(id)) {
		seen.add(id)
		const container = doc.c.get(id)
		if (container?.k) return id as ContainerId
		id = container?.p
	}
	return undefined
}

export function isContainerLocked(
	doc: YPrezilloDocument,
	containerId: string | undefined
): boolean {
	return lockedContainerOf(doc, containerId) !== undefined
}

/**
 * Whether an object may not be moved, resized, rotated or deleted: its own lock (else its
 * prototype's), or the lock of any container around it.
 */
export function isLocked(doc: YPrezilloDocument, objectId: ObjectId): boolean {
	const object = doc.o.get(objectId)
	if (!object) return false
	return !!resolvedField(doc, object, 'k') || isContainerLocked(doc, object.p)
}

/** Toggles its own or inherited lock, not that of a container around it */
export function toggleObjectLock(yDoc: Y.Doc, doc: YPrezilloDocument, objectId: ObjectId): void {
	const object = resolveObject(doc, objectId)
	if (object) updateObject(yDoc, doc, objectId, { locked: !object.locked })
}

/**
 * Toggle object hidden state
 * Hidden objects are visible in edit mode (50% opacity) but invisible in presentation mode
 */
export function toggleObjectHidden(yDoc: Y.Doc, doc: YPrezilloDocument, objectId: ObjectId): void {
	const object = resolveObject(doc, objectId)
	if (object) updateObject(yDoc, doc, objectId, { hidden: !object.hidden })
}

/** `cf` of a copy of `src`: [copied from, first original], or one id when they are the same */
export function copyHistory(srcId: string, src: StoredObject): [string] | [string, string] {
	// Not trusted: peers may write anything
	const original: unknown = Array.isArray(src.cf) ? src.cf.at(-1) : undefined
	return typeof original === 'string' && original !== srcId ? [srcId, original] : [srcId]
}

/**
 * Duplicate an object
 * @param targetViewId - If provided and object has no pageId, place duplicate on this view
 *                       This is important for duplicating prototype objects (templates)
 * @param options.copyEntries - Copy what the object does in the steps of its slide (default true)
 */
export function duplicateObject(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	offsetX: number = 20,
	offsetY: number = 20,
	targetViewId?: ViewId,
	options: { copyEntries?: boolean } = {}
): ObjectId | undefined {
	const object = doc.o.get(objectId)
	if (!object) return undefined

	const xy = getResolvedXy(doc, object)
	// Known types cannot be drawn without geometry; unknown ones keep whatever they have
	if (isKnownObjectType(object.t) && !(xy && getResolvedWh(doc, object))) return undefined

	// A clone of the stored record, so palette references survive; an instance becomes standalone
	const proto = object.proto ? doc.o.get(object.proto) : undefined
	let copy = object.proto ? detachedObject(object, proto) : ({ ...object } as StoredObject)
	if (xy) copy.xy = [xy[0] + offsetX, xy[1] + offsetY]
	if (copy.n) copy.n = `${copy.n} (copy)`
	copy.cf = copyHistory(objectId, object)

	// Prototypes have no page of their own: their duplicate goes on the current one
	const viewId = object.vi ?? targetViewId
	if (viewId) copy.vi = viewId
	else delete copy.vi

	const newId = generateObjectId()
	yDoc.transact(() => {
		if (copy.t === 'T') {
			const source = resolveRichText(doc, objectId)
			const text = new Y.Text(source?.length ? undefined : copy.tx)
			delete copy.tx
			doc.rt.set(newId, text)
			if (source?.length) text.applyDelta(source.toDelta())
		}
		// Without a slide of its own the source is in no step
		if (object.vi && options.copyEntries !== false) {
			// `settleInherited` reads the object from `doc.o`, still as an instance
			if (proto) doc.o.set(newId, object)
			copyObjectEntries(doc, new Map([[objectId, newId]]), { offset: [offsetX, offsetY] })
			if (proto) {
				// A position reset to the template's has to move by the offset too
				const { xy } = proto
				const shifted = xy ? { ...proto, xy: [xy[0] + offsetX, xy[1] + offsetY] } : proto
				settleInherited(doc, newId, shifted as StoredObject)
				copy = dropInheritedHide(doc, objectId, object, copy)
			}
		}
		doc.o.set(newId, copy)

		const siblings = copy.p ? getContainerChildren(yDoc, doc, copy.p as ContainerId) : doc.r
		siblings.push([[0, newId]])
	}, yDoc.clientID)

	return newId
}

// Helper functions

/** Remove every copy of a ref: concurrent moves can list one twice. */
export function removeChildRef(array: Y.Array<ChildRef>, ref: ChildRef): void {
	deleteItems(array, ([type, id]) => type === ref[0] && id === ref[1])
}

/**
 * Keep only the first copy of each ref, which is the one readers show. Every write that takes an
 * index calls it first, so that index means the same place as in what the user sees.
 */
function dropRepeatedRefs(array: Y.Array<ChildRef>): void {
	dropRepeats(array, (ref) => ref[1])
}

function findChildRefIndex(array: Y.Array<ChildRef>, ref: ChildRef): number {
	const arr = array.toArray()
	return arr.findIndex((r) => r[0] === ref[0] && r[1] === ref[1])
}

/**
 * Put a ref at `insertIndex` (default: the end) of a parent's list and nowhere else: concurrent
 * moves can leave it in a list its parent field does not name. Call it in a transaction.
 */
export function moveChildRef(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	ref: ChildRef,
	newParentId: ContainerId | undefined,
	insertIndex?: number
): void {
	const target = newParentId ? getContainerChildren(yDoc, doc, newParentId) : doc.r
	dropRepeatedRefs(target)
	removeChildRef(doc.r, ref)
	doc.ch.forEach((children) => {
		removeChildRef(children, ref)
	})
	target.insert(Math.min(insertIndex ?? target.length, target.length), [ref])
}

/** Move a ref to `newIndex` (counted before the move) of its own list. Call it in a transaction. */
export function reorderChildRef(
	children: Y.Array<ChildRef>,
	ref: ChildRef,
	newIndex: number
): void {
	dropRepeatedRefs(children)
	const currentIndex = findChildRefIndex(children, ref)
	if (currentIndex < 0 || currentIndex === newIndex) return

	children.delete(currentIndex, 1)
	const adjustedIndex = newIndex > currentIndex ? newIndex - 1 : newIndex
	children.insert(Math.min(adjustedIndex, children.length), [ref])
}

// ============================================================================
// Document Consistency / Maintenance Operations
// ============================================================================

export type DocumentIssueType = 'orphaned-instance' | 'orphaned-child-ref' | 'missing-view-ref'

export interface DocumentIssue {
	type: DocumentIssueType
	objectId: string
	description: string
	details?: string
}

export interface DocumentConsistencyReport {
	issues: DocumentIssue[]
	summary: {
		orphanedInstances: number
		orphanedChildRefs: number
		missingViewRefs: number
		total: number
	}
}

/**
 * Check document for consistency issues without modifying anything
 * Returns a report of all issues found
 */
export function checkDocumentConsistency(doc: YPrezilloDocument): DocumentConsistencyReport {
	const issues: DocumentIssue[] = []

	// Check for orphaned instances (proto points to non-existent object)
	doc.o.forEach((obj, objId) => {
		if (obj.proto && !doc.o.has(obj.proto)) {
			issues.push({
				type: 'orphaned-instance',
				objectId: objId,
				description: `Instance references missing prototype`,
				details: `Object ${objId} has proto="${obj.proto}" but that object doesn't exist`
			})
		}
	})

	// Check for orphaned child refs in root array
	const rootArray = doc.r.toArray()
	for (const [type, id] of rootArray) {
		if (type === 0 && !doc.o.has(id)) {
			issues.push({
				type: 'orphaned-child-ref',
				objectId: id,
				description: `Root child reference to missing object`,
				details: `Root array contains reference to object ${id} which doesn't exist`
			})
		} else if (type === 1 && !doc.c.has(id)) {
			issues.push({
				type: 'orphaned-child-ref',
				objectId: id,
				description: `Root child reference to missing container`,
				details: `Root array contains reference to container ${id} which doesn't exist`
			})
		}
	}

	// Check for objects with view refs to non-existent views
	doc.o.forEach((obj, objId) => {
		if (obj.vi && !doc.v.has(obj.vi)) {
			issues.push({
				type: 'missing-view-ref',
				objectId: objId,
				description: `Object references missing view`,
				details: `Object ${objId} has vi="${obj.vi}" but that view doesn't exist`
			})
		}
	})

	// Build summary
	const summary = {
		orphanedInstances: issues.filter((i) => i.type === 'orphaned-instance').length,
		orphanedChildRefs: issues.filter((i) => i.type === 'orphaned-child-ref').length,
		missingViewRefs: issues.filter((i) => i.type === 'missing-view-ref').length,
		total: issues.length
	}

	return { issues, summary }
}

/**
 * Fix all document consistency issues
 * Should be called after checkDocumentConsistency to fix the reported issues
 */
export function fixDocumentIssues(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	report: DocumentConsistencyReport
): { fixed: number } {
	if (report.issues.length === 0) {
		return { fixed: 0 }
	}

	let fixed = 0

	yDoc.transact(() => {
		for (const issue of report.issues) {
			switch (issue.type) {
				case 'orphaned-instance': {
					// Delete the orphaned instance
					deleteObjectEntries(doc, [issue.objectId])
					doc.o.delete(issue.objectId)
					// Remove from root children
					const rootArray = doc.r.toArray()
					for (let i = rootArray.length - 1; i >= 0; i--) {
						if (rootArray[i][1] === issue.objectId) {
							doc.r.delete(i, 1)
						}
					}
					fixed++
					break
				}
				case 'orphaned-child-ref': {
					// Remove orphaned reference from root array
					const rootArr = doc.r.toArray()
					for (let i = rootArr.length - 1; i >= 0; i--) {
						if (rootArr[i][1] === issue.objectId) {
							doc.r.delete(i, 1)
						}
					}
					fixed++
					break
				}
				case 'missing-view-ref': {
					// Clear the invalid view reference
					const obj = doc.o.get(issue.objectId)
					if (obj) {
						deleteObjectEntries(doc, [issue.objectId])
						const updated = { ...obj }
						delete updated.vi
						doc.o.set(issue.objectId, updated as StoredObject)
					}
					fixed++
					break
				}
			}
		}
	}, yDoc.clientID)

	console.log(`[fixDocumentIssues] Fixed ${fixed} issues`)
	return { fixed }
}

/**
 * Persist the navigation state of a document embed object ("Use current view").
 * A user action, so written under the local client origin and undoable.
 */
export function updateDocumentNavState(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	navState: string
): void {
	const existing = doc.o.get(objectId)
	if (existing?.t !== 'D') return

	const stored = existing as StoredDocEmbed
	if (stored.ns === navState) return

	yDoc.transact(() => {
		doc.o.set(objectId, { ...stored, ns: navState })
	}, yDoc.clientID)
}

/**
 * Persist the "Allow editing" flag of a document embed object.
 * A user action, so written under the local client origin and undoable.
 */
export function updateDocumentEditable(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	editable: boolean
): void {
	const existing = doc.o.get(objectId)
	if (existing?.t !== 'D') return

	const { ed: _ed, ...stored } = existing as StoredDocEmbed
	yDoc.transact(() => {
		doc.o.set(objectId, editable ? { ...stored, ed: true } : stored)
	}, yDoc.clientID)
}

/**
 * Store the natural size a fixed-aspect embedded document reported (`ar`; also locks the resize
 * aspect). Written under a non-client origin: it follows from loading, not from a user edit, so
 * the UndoManager (tracking only yDoc.clientID) ignores it. Small changes are ignored
 * (`naturalSizeChanged`).
 */
export function updateDocumentAspect(
	yDoc: Y.Doc,
	doc: YPrezilloDocument,
	objectId: ObjectId,
	natural: [number, number]
): void {
	const existing = doc.o.get(objectId)
	if (existing?.t !== 'D') return

	const stored = existing as StoredDocEmbed
	if (
		stored.ar &&
		!naturalSizeChanged({ w: stored.ar[0], h: stored.ar[1] }, { w: natural[0], h: natural[1] })
	) {
		return
	}

	yDoc.transact(() => {
		doc.o.set(objectId, { ...stored, ar: natural })
	}, LAYOUT_ORIGIN)
}

// vim: ts=4
