// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Runtime types - expanded from compact stored types
 * These are the types used in application logic and UI
 */

import type { Gradient } from '@cloudillo/canvas-tools'

import type { ContainerId, ObjectId, StyleId, TemplateId, ViewId } from './ids'

// Object types (expanded)
export type ObjectType =
	| 'rect'
	| 'ellipse'
	| 'line'
	| 'path'
	| 'polygon'
	| 'text'
	| 'image'
	| 'embed'
	| 'document'
	| 'connector'
	| 'qrcode'
	| 'pollframe'
	| 'tablegrid'
	| 'symbol'
	| 'statevar'
	| 'unknown' // placeholder for a stored type this client doesn't know (UnknownObject)

// State variable types (extensible for future: 'time' | 'slide' | 'total-slides')
export type StateVarType = 'users'

// QR Code error correction levels (expanded)
export type QrErrorCorrection = 'low' | 'medium' | 'quartile' | 'high'

// Container types
export type ContainerType = 'layer' | 'group'

// Blend modes (expanded)
export type BlendMode =
	| 'normal'
	| 'multiply'
	| 'screen'
	| 'overlay'
	| 'darken'
	| 'lighten'
	| 'color-dodge'
	| 'color-burn'
	| 'hard-light'
	| 'soft-light'
	| 'difference'
	| 'exclusion'

// Arrow types
export type ArrowType = 'none' | 'arrow' | 'triangle' | 'circle' | 'diamond' | 'bar'

// Arrow style
export interface ArrowStyle {
	type: ArrowType
	size?: number
	filled?: boolean
}

// Anchor point types
export type AnchorPointType =
	| 'center'
	| 'top'
	| 'bottom'
	| 'left'
	| 'right'
	| 'top-left'
	| 'top-right'
	| 'bottom-left'
	| 'bottom-right'
	| 'auto'

// Anchor point
export type AnchorPoint = AnchorPointType | { x: number; y: number }

// Routing types
export type Routing = 'straight' | 'orthogonal' | 'curved'

// Shape style (expanded)
export interface ShapeStyle {
	fill?: string
	/** The object's own gradient; wins over `fill` */
	fillGradient?: Gradient
	fillOpacity?: number
	stroke?: string
	strokeWidth?: number
	strokeOpacity?: number
	strokeDasharray?: string
	strokeLinecap?: 'butt' | 'round' | 'square'
	strokeLinejoin?: 'miter' | 'round' | 'bevel'
	shadow?: {
		offsetX: number
		offsetY: number
		blur: number
		color: string
	}
}

// Text style (expanded)
export interface TextStyle {
	fontFamily?: string
	fontSize?: number
	fontWeight?: 'normal' | 'bold' | number
	fontItalic?: boolean
	textDecoration?: 'none' | 'underline' | 'line-through'
	fill?: string
	textAlign?: 'left' | 'center' | 'right' | 'justify'
	verticalAlign?: 'top' | 'middle' | 'bottom'
	lineHeight?: number
	letterSpacing?: number
	listBullet?: string
}

// Resolved (fully computed) styles with defaults applied
export interface ResolvedShapeStyle {
	fill: string
	fillOpacity: number
	/** Optional gradient for fill (a palette gradient or the object's own) */
	fillGradient?: Gradient
	stroke: string
	strokeWidth: number
	strokeOpacity: number
	strokeDasharray: string
	strokeLinecap: 'butt' | 'round' | 'square'
	strokeLinejoin: 'miter' | 'round' | 'bevel'
	shadow?: {
		offsetX: number
		offsetY: number
		blur: number
		color: string
	}
}

export interface ResolvedTextStyle {
	fontFamily: string
	fontSize: number
	fontWeight: 'normal' | 'bold' | number
	fontItalic: boolean
	textDecoration: 'none' | 'underline' | 'line-through'
	fill: string
	textAlign: 'left' | 'center' | 'right' | 'justify'
	verticalAlign: 'top' | 'middle' | 'bottom'
	lineHeight: number
	letterSpacing: number
	listBullet?: string
}

// Base object (common fields)
export interface PrezilloObjectBase {
	id: ObjectId
	type: ObjectType
	parentId?: ContainerId
	pageId?: ViewId // If set, x/y are relative to page origin (page-relative coords)
	prototypeId?: ObjectId // If set, this object inherits from prototype (single level)
	x: number
	y: number
	width: number
	height: number
	rotation: number
	pivotX: number // 0-1, default 0.5 (center)
	pivotY: number // 0-1, default 0.5 (center)
	opacity: number
	visible: boolean
	locked: boolean
	hidden: boolean // Hidden in presentation mode, shown at 50% opacity in edit mode
	pinned?: boolean // Pinned to the screen: a slide's camera does not move it (absent = false)
	// [copied from, first original]; nothing reads it yet, recorded for the planned slide transitions
	copiedFrom?: [string] | [string, string]
	name?: string
	// Style system - resolution: defaults → styleId chain → style/textStyle
	shapeStyleId?: StyleId
	textStyleId?: StyleId
	style?: ShapeStyle // applied on top of shapeStyleId chain
	textStyle?: TextStyle // applied on top of textStyleId chain
}

// Rect object
export interface RectObject extends PrezilloObjectBase {
	type: 'rect'
	cornerRadius?: number | [number, number, number, number]
}

// Ellipse object
export interface EllipseObject extends PrezilloObjectBase {
	type: 'ellipse'
}

// Line object
export interface LineObject extends PrezilloObjectBase {
	type: 'line'
	points: [[number, number], [number, number]]
	startArrow?: ArrowStyle
	endArrow?: ArrowStyle
}

// Path object
export interface PathObject extends PrezilloObjectBase {
	type: 'path'
	pathData: string
}

// Polygon object
export interface PolygonObject extends PrezilloObjectBase {
	type: 'polygon'
	points: [number, number][]
	closed?: boolean
}

// Text object (rich text via Y.Text in doc.rt)
export interface TextObject extends PrezilloObjectBase {
	type: 'text'
	text: string // plain text representation (for display/measurement fallback)
	/** What happens to text that does not fit: it spills out of a fixed box (default) */
	textFit?: 'fixed' | 'grow'
}

// Image object
export interface ImageObject extends PrezilloObjectBase {
	type: 'image'
	fileId: string
	/** Visible part [x, y, w, h] as 0-1 fractions of the source image; absent = uncropped */
	crop?: [number, number, number, number]
	alt?: string
}

// Embed object
export interface EmbedObject extends PrezilloObjectBase {
	type: 'embed'
	embedType: 'iframe' | 'video' | 'audio'
	src: string
}

// Document embed object (embedded Cloudillo document)
export interface DocumentObject extends PrezilloObjectBase {
	type: 'document'
	fileId: string
	contentType: string
	appId?: string
	navState?: string // navigation state (opaque, app-specific)
	aspectRatio?: [number, number] // aspect ratio from embedded doc
	editable?: boolean // editors may edit the embedded document in place
}

// Connector object
export interface ConnectorObject extends PrezilloObjectBase {
	type: 'connector'
	startObjectId?: ObjectId
	startAnchor?: AnchorPoint
	endObjectId?: ObjectId
	endAnchor?: AnchorPoint
	waypoints?: [number, number][]
	routing?: Routing
	startArrow?: ArrowStyle
	endArrow?: ArrowStyle
}

// QR Code object
export interface QrCodeObject extends PrezilloObjectBase {
	type: 'qrcode'
	url: string // URL to encode
	errorCorrection?: QrErrorCorrection // default 'medium'
	foreground?: string // QR code color (default '#000000')
	background?: string // background color (default '#ffffff')
}

// Poll Frame object (interactive voting element for presentations)
export interface PollFrameObject extends PrezilloObjectBase {
	type: 'pollframe'
	shape?: 'rect' | 'ellipse' // Shape variant (default: 'rect')
	label?: string // Display label text
}

// Table Grid object (visual layout helper with snap points)
export interface TableGridObject extends PrezilloObjectBase {
	type: 'tablegrid'
	cols: number // Column count
	rows: number // Row count
	columnWidths?: number[] // Column width proportions (0-1), equal if omitted
	rowHeights?: number[] // Row height proportions (0-1), equal if omitted
	// Border styling via inherited ShapeStyle (style field) - line color, thickness
}

// Symbol object (from symbol library)
export interface SymbolObject extends PrezilloObjectBase {
	type: 'symbol'
	symbolId: string // Reference to symbol in library
}

// State Variable object (displays dynamic runtime values)
export interface StateVarObject extends PrezilloObjectBase {
	type: 'statevar'
	varType: StateVarType // Which variable to display
}

// Placeholder for an object written by a newer client: renders as a labelled box and
// round-trips its stored record untouched (compactObject returns `raw` with position updated)
export interface UnknownObject extends PrezilloObjectBase {
	type: 'unknown'
	storedType: string // the stored `t` code this client doesn't know
	raw: Record<string, unknown>
}

// Union of all object types
export type PrezilloObject =
	| UnknownObject
	| RectObject
	| EllipseObject
	| LineObject
	| PathObject
	| PolygonObject
	| TextObject
	| ImageObject
	| EmbedObject
	| DocumentObject
	| ConnectorObject
	| QrCodeObject
	| PollFrameObject
	| TableGridObject
	| SymbolObject
	| StateVarObject

// Container (layer or group)
export interface ContainerNode {
	id: ContainerId
	type: ContainerType
	parentId?: ContainerId
	name?: string
	x: number
	y: number
	rotation: number
	scaleX: number
	scaleY: number
	opacity: number
	blendMode: BlendMode
	visible: boolean
	locked: boolean
	expanded: boolean
}

// Child reference
export interface ChildRef {
	type: 'object' | 'container'
	id: ObjectId | ContainerId
}

// View (page/slide)
export interface ViewNode {
	id: ViewId
	name: string
	x: number
	y: number
	width: number
	height: number
	backgroundColor?: string
	backgroundGradient?: Gradient // Background gradient (takes precedence over backgroundColor)
	backgroundImage?: string
	backgroundFit?: 'contain' | 'cover' | 'fill' | 'tile'
	showBorder?: boolean
	transition?: {
		type: 'none' | 'fade' | 'slide' | 'zoom' | 'push'
		duration?: number
		direction?: 'left' | 'right' | 'up' | 'down'
	}
	hidden?: boolean
	duration?: number
	// Template support
	templateId?: TemplateId
	backgroundOverrides?: {
		backgroundColor?: boolean
		backgroundGradient?: boolean
		backgroundImage?: boolean
		backgroundFit?: boolean
	}
}

// ============================================================================
// Template System Types (Runtime)
// ============================================================================

// Snap guide (runtime)
export interface SnapGuide {
	direction: 'horizontal' | 'vertical'
	position: number // percentage (0-1) or absolute pixels
	absolute?: boolean // if true, position is in pixels
}

// Template (runtime)
export interface Template {
	id: TemplateId
	name: string
	width: number
	height: number
	backgroundColor?: string
	backgroundGradient?: Gradient
	backgroundImage?: string
	backgroundFit?: 'contain' | 'cover' | 'fill' | 'tile'
	snapGuides: SnapGuide[]
}

// Resolved view background (with inheritance info)
export interface ResolvedViewBackground {
	backgroundColor?: string
	backgroundGradient?: Gradient
	backgroundImage?: string
	backgroundFit?: 'contain' | 'cover' | 'fill' | 'tile'
	inheritedFrom?: TemplateId
	overrides: {
		backgroundColor: boolean
		backgroundGradient: boolean
		backgroundImage: boolean
		backgroundFit: boolean
	}
}

// Document metadata
export interface DocumentMeta {
	name?: string
	defaultViewWidth: number
	defaultViewHeight: number
	gridSize?: number
	snapToGrid?: boolean
	snapToObjects?: boolean
}

// Global style definition
export interface StyleDefinition {
	id: StyleId
	name: string
	type: 'shape' | 'text'
	parentId?: StyleId
	// Shape properties
	shapeStyle?: Partial<ShapeStyle>
	// Text properties
	textStyle?: Partial<TextStyle>
	// Extra shape-specific
	cornerRadius?: number
}

// ============================================================================
// Palette System Types (Runtime)
// ============================================================================

// Palette color slot names (expanded)
export type PaletteColorSlotName =
	'background' | 'text' | 'accent1' | 'accent2' | 'accent3' | 'accent4' | 'accent5' | 'accent6'

// Palette gradient slot names
export type PaletteGradientSlotName = 'gradient1' | 'gradient2' | 'gradient3' | 'gradient4'

// All palette slot names
export type PaletteSlotName = PaletteColorSlotName | PaletteGradientSlotName

// Palette color entry (runtime)
export interface PaletteColor {
	color: string // hex color
}

// Full palette definition (runtime)
export interface Palette {
	name: string
	// Color slots
	background?: PaletteColor
	text?: PaletteColor
	accent1?: PaletteColor
	accent2?: PaletteColor
	accent3?: PaletteColor
	accent4?: PaletteColor
	accent5?: PaletteColor
	accent6?: PaletteColor
	// Gradient slots
	gradient1?: Gradient
	gradient2?: Gradient
	gradient3?: Gradient
	gradient4?: Gradient
}

// Palette reference (runtime)
export interface PaletteRef {
	slotId?: PaletteSlotName // absent = a slot this client does not know
	opacity?: number // 0-1, default 1
	tint?: number // -1 to 1 (negative = shade, positive = tint)
}

// Resolved color value (after palette lookup)
export interface ResolvedColorValue {
	type: 'solid' | 'gradient'
	color?: string // for solid colors
	gradient?: Gradient // for gradients
	opacity: number
	isPaletteRef: boolean
	paletteSlot?: PaletteSlotName
}

// Re-export generic types from react-svg-canvas
export type { Bounds, Point, Transform } from 'react-svg-canvas'

// vim: ts=4
