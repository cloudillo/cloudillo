// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Compact CRDT-stored types
 * Uses short field names and tuples for storage efficiency
 *
 * Field naming conventions:
 * - t  = type
 * - p  = parentId (container hierarchy)
 * - vi = viewId (page association - if set, xy is relative to view origin)
 * - proto = prototypeId (prototype inheritance - if set, inherit from prototype)
 * - xy = position [x, y]
 * - wh = dimensions [width, height]
 * - r  = rotation
 * - pv = pivot point [x, y] relative (0-1), center is [0.5, 0.5]
 * - o  = opacity
 * - v  = visible (only stored if false)
 * - k  = locked (only stored if true)
 * - hid = hidden (only stored if true)
 * - pin = pinned to the screen, a slide's camera does not move it (only stored if true)
 * - cf = copy history [copied from, first original]
 * - n  = name
 * - s  = style (shape style, applied on top of si chain)
 * - ts = text style (applied on top of ti chain)
 * - si = styleId (reference to global shape style)
 * - ti = textStyleId (reference to global text style)
 * - ch = children
 * - tpl = templateId (view's template reference)
 * - vn = view notes (speaker notes, Y.Text keyed by view id)
 */

import type * as Y from 'yjs'

// Child reference: [type, id] where 0=object, 1=container
export type ChildRef = [0 | 1, string]

// Object type codes
export type ObjectTypeCode =
	'R' | 'E' | 'L' | 'P' | 'G' | 'T' | 'I' | 'M' | 'D' | 'C' | 'Q' | 'F' | 'Tg' | 'S' | 'V'
// R=rect, E=ellipse, L=line, P=path, G=polygon, T=text
// I=image, M=embed (media), D=document embed
// C=connector, Q=qrcode, F=pollframe, Tg=tablegrid, S=symbol, V=statevar

// State variable type codes
export type StateVarTypeCode = 'u' // u=users, future: t=time, s=slide, etc.

// QR Code error correction level codes
export type QrErrorCorrectionLevel = 'L' | 'M' | 'Q' | 'H'

// Container type codes
export type ContainerTypeCode = 'L' | 'G' // Layer or Group

// Blend mode codes
export type BlendModeCode =
	| 'N' // normal
	| 'M' // multiply
	| 'S' // screen
	| 'O' // overlay
	| 'D' // darken
	| 'L' // lighten
	| 'CD' // color-dodge
	| 'CB' // color-burn
	| 'HL' // hard-light
	| 'SL' // soft-light
	| 'DF' // difference
	| 'EX' // exclusion

// Arrow type codes: None/Arrow/Triangle/Circle/Diamond/Bar
export type ArrowTypeCode = 'N' | 'A' | 'T' | 'C' | 'D' | 'B'

// Arrow definition: [type, size?, filled?]
export type ArrowDef = [ArrowTypeCode, number?, boolean?]

// Anchor point codes
export type AnchorPointCode =
	| 'c'
	| 't'
	| 'b'
	| 'l'
	| 'r' // center/top/bottom/left/right
	| 'tl'
	| 'tr'
	| 'bl'
	| 'br' // corners
	| 'a' // auto

// Anchor point: code or relative position [x, y] (0-1)
export type AnchorPoint = AnchorPointCode | [number, number]

// Routing type codes
export type RoutingCode = 'S' | 'O' | 'C' // Straight/Orthogonal/Curved

// Palette slot codes (needed for ShapeStyle/TextStyle below)
export type PaletteColorSlot = 'bg' | 'tx' | 'a1' | 'a2' | 'a3' | 'a4' | 'a5' | 'a6'
export type PaletteGradientSlot = 'g1' | 'g2' | 'g3' | 'g4'
export type PaletteSlot = PaletteColorSlot | PaletteGradientSlot

// Palette reference (used in color fields below)
export interface StoredPaletteRef {
	pi: PaletteSlot // palette slot id
	o?: number // opacity override (0-1, default 1)
	t?: number // tint/shade adjustment (-1 to 1, 0 = original)
}

// Color value: can be raw hex string OR palette reference
export type ColorValue = string | StoredPaletteRef

// Shape style (compact)
export interface ShapeStyle {
	f?: string | StoredPaletteRef // fill color (hex OR palette reference)
	// own gradient fill, wins over f; f then holds the first stop's color for older clients
	fg?: StoredBackgroundGradient
	fo?: number // fillOpacity
	s?: string | StoredPaletteRef // stroke color (hex OR palette reference)
	sw?: number // strokeWidth
	so?: number // strokeOpacity
	sd?: string // strokeDasharray ('' = solid, overriding the template's dash on an instance)
	sc?: 'butt' | 'round' | 'square' // strokeLinecap
	sj?: 'miter' | 'round' | 'bevel' // strokeLinejoin
	// shadow: [offsetX, offsetY, blur, color]; zero offsets and blur = none, overriding the template's
	// on an instance
	sh?: [number, number, number, string | StoredPaletteRef]
}

// Text style (compact)
export interface TextStyle {
	ff?: string // fontFamily
	fs?: number // fontSize
	fw?: 'normal' | 'bold' | number // fontWeight
	fi?: boolean // fontItalic
	// textDecoration: underline/strikethrough; null = none, overriding the template's on an instance
	td?: 'u' | 's' | null
	fc?: string | StoredPaletteRef // fill color (hex OR palette reference)
	ta?: 'l' | 'c' | 'r' | 'j' // textAlign: left/center/right/justify
	va?: 't' | 'm' | 'b' // verticalAlign: top/middle/bottom
	lh?: number // lineHeight
	ls?: number // letterSpacing
	// listBullet: UTF-8 character for list prefix ('' = none, overriding the template's on an instance)
	lb?: string
}

// Base object fields (common to all objects)
export interface StoredObjectBase {
	t: ObjectTypeCode
	p?: string // parentId (omit if root)
	vi?: string // viewId - if set, xy is relative to view origin (page-relative coords)
	proto?: string // prototypeId - if set, inherit properties from prototype object
	xy: [number, number] // [x, y] - global canvas coords OR page-relative if vi is set
	wh: [number, number] // [width, height]
	r?: number // rotation (omit if 0)
	pv?: [number, number] // pivot point [px, py] relative (0-1), center [0.5, 0.5] is default
	o?: number // opacity (omit if 1)
	v?: false // visible (omit if true)
	k?: true // locked (omit if false)
	hid?: true // hidden (omit if false) - visible in edit mode at 50% opacity, invisible in presentation
	pin?: true // pinned to the screen (omit if false)
	// [copied from, first original], one id when equal; not read yet, for future slide transitions
	cf?: [string] | [string, string]
	n?: string // name
	// Style system - resolution: defaults → si/ti chain → s/ts
	si?: string // shapeStyleId (reference to global style)
	ti?: string // textStyleId (for text objects)
	s?: ShapeStyle // shape style (applied on top of si chain)
	ts?: TextStyle // text style (applied on top of ti chain)
}

// Rect
export interface StoredRect extends StoredObjectBase {
	t: 'R'
	cr?: number | [number, number, number, number] // cornerRadius
}

// Ellipse
export interface StoredEllipse extends StoredObjectBase {
	t: 'E'
}

// Line
export interface StoredLine extends StoredObjectBase {
	t: 'L'
	pts: [[number, number], [number, number]] // [start, end] relative
	// Arrows: null = none, overriding the template's on an instance
	sa?: ArrowDef | null // startArrow
	ea?: ArrowDef | null // endArrow
}

// Path
export interface StoredPath extends StoredObjectBase {
	t: 'P'
	d: string // SVG path data
}

// Polygon
export interface StoredPolygon extends StoredObjectBase {
	t: 'G'
	pts: [number, number][] // points array
	cl?: boolean // closed
}

// Text (rich text stored in doc.rt Y.Map<Y.Text>, plain text fallback in tx)
export interface StoredText extends StoredObjectBase {
	t: 'T'
	tx?: string // legacy plain text content (migrated to doc.rt on load)
	mh?: number // legacy minimum height, neither read nor written
	tf?: 'F' | 'G' // text fit: fixed box (default) or grow to the text; a newer client may add codes
}

// Image
export interface StoredImage extends StoredObjectBase {
	t: 'I'
	fid: string // fileId from MediaPicker
	// crop: [x, y, w, h] as 0-1 fractions of the source image; null = uncropped, overriding the
	// template's crop on an instance
	cp?: [number, number, number, number] | null
	alt?: string // alt text ('' = none, overriding the template's on an instance)
}

// Embed (media)
export interface StoredEmbed extends StoredObjectBase {
	t: 'M'
	mt: 'iframe' | 'video' | 'audio' // mediaType
	src: string
}

// Document embed (embedded Cloudillo document via auth flow)
export interface StoredDocEmbed extends StoredObjectBase {
	t: 'D'
	fid: string // fileId of the embedded document
	ct: string // contentType (e.g. 'cloudillo/quillo')
	aid?: string // appId (resolved from contentType)
	ns?: string // navigation state (opaque, app-specific)
	ar?: [number, number] // aspect ratio from embedded doc (e.g. [16, 9])
	ed?: boolean // editors may edit the embedded document in place
}

// Connector
export interface StoredConnector extends StoredObjectBase {
	t: 'C'
	so_?: string // startObjectId (using so_ to avoid conflict with style override)
	sa?: AnchorPoint // startAnchor
	eo?: string // endObjectId
	ea?: AnchorPoint // endAnchor
	wp?: [number, number][] // waypoints
	rt?: RoutingCode // routing
	// Arrows: null = none, overriding the template's on an instance
	sar?: ArrowDef | null // startArrow
	ear?: ArrowDef | null // endArrow
}

// QR Code
export interface StoredQrCode extends StoredObjectBase {
	t: 'Q'
	url: string // URL to encode
	ecl?: QrErrorCorrectionLevel // error correction level (default 'M')
	fg?: string // foreground color (default '#000000')
	bg?: string // background color (default '#ffffff')
}

// Poll Frame (interactive voting element for presentations)
export interface StoredPollFrame extends StoredObjectBase {
	t: 'F'
	sh?: 'R' | 'E' // shape: R=rect (default), E=ellipse
	lb?: string // label text to display on frame
}

// Table Grid (visual layout helper with snap points)
export interface StoredTableGrid extends StoredObjectBase {
	t: 'Tg'
	c: number // cols (column count)
	rw: number // rows (row count)
	cw?: number[] // column widths (proportions 0-1, equal if omitted)
	rh?: number[] // row heights (proportions 0-1, equal if omitted)
	// Border styling via inherited ShapeStyle (s field) - line color, thickness
}

// Symbol (from symbol library)
export interface StoredSymbol extends StoredObjectBase {
	t: 'S'
	sid: string // symbolId - reference to symbol library
}

// State Variable (displays dynamic runtime values)
export interface StoredStateVar extends StoredObjectBase {
	t: 'V'
	var: StateVarTypeCode // Which variable to display
}

// Union of all stored object types
export type StoredObject =
	| StoredRect
	| StoredEllipse
	| StoredLine
	| StoredPath
	| StoredPolygon
	| StoredText
	| StoredImage
	| StoredEmbed
	| StoredDocEmbed
	| StoredConnector
	| StoredQrCode
	| StoredPollFrame
	| StoredTableGrid
	| StoredSymbol
	| StoredStateVar

// Container (layer or group)
export interface StoredContainer {
	t: ContainerTypeCode // 'L' layer, 'G' group
	p?: string // parentId
	n?: string // name
	xy: [number, number] // position
	r?: number // rotation
	sc?: [number, number] // scale [scaleX, scaleY]
	o?: number // opacity
	bm?: BlendModeCode // blendMode
	v?: false // visible (omit if true)
	k?: true // locked (omit if false)
	x?: boolean // expanded (UI state)
	// Note: children is a Y.Array, not stored directly
}

// Background gradient (compact format)
export interface StoredBackgroundGradient {
	gt?: 'l' | 'r' // gradientType: 'l'=linear, 'r'=radial (omit for solid)
	ga?: number // gradientAngle (linear only)
	gx?: number // centerX (radial only, 0-1)
	gy?: number // centerY (radial only, 0-1)
	gs?: Array<[string, number]> // stops: [[color, position], ...]
}

// ============================================================================
// Template System Types
// ============================================================================

// Snap guide definition (for templates)
export interface StoredSnapGuide {
	d: 'h' | 'v' // direction: 'h'=horizontal, 'v'=vertical
	p: number // position: percentage (0-1) or absolute pixels
	a?: boolean // absolute: if true, p is in pixels; otherwise percentage
}

// Template definition (background + guides; objects use proto reference)
export interface StoredTemplate {
	n: string // name
	w: number // width (default page size)
	h: number // height (default page size)
	bc?: string // backgroundColor
	bg?: StoredBackgroundGradient // backgroundGradient
	bi?: string // backgroundImage
	bf?: 'contain' | 'cover' | 'fill' | 'tile' // backgroundFit
	sg?: StoredSnapGuide[] // snapGuides
}

// ============================================================================
// Palette System Types
// ============================================================================

// Stored palette color entry (solid color, no opacity)
export interface StoredPaletteColor {
	c: string // hex color
}

// Full palette definition
export interface StoredPalette {
	n: string // palette name (e.g., "Office Blue", "Custom Theme")
	// Color slots
	bg?: StoredPaletteColor // background
	tx?: StoredPaletteColor // text
	a1?: StoredPaletteColor // accent 1
	a2?: StoredPaletteColor // accent 2
	a3?: StoredPaletteColor // accent 3
	a4?: StoredPaletteColor // accent 4
	a5?: StoredPaletteColor // accent 5
	a6?: StoredPaletteColor // accent 6
	// Gradient slots (reuse StoredBackgroundGradient structure)
	g1?: StoredBackgroundGradient
	g2?: StoredBackgroundGradient
	g3?: StoredBackgroundGradient
	g4?: StoredBackgroundGradient
}

// View (page/slide)
export interface StoredView {
	name: string
	// No x/y: canvas position is derived from `vo` order (getViewPositions); old docs may still carry them
	width: number
	height: number
	backgroundColor?: string
	backgroundGradient?: StoredBackgroundGradient // Background gradient (takes precedence over backgroundColor)
	backgroundImage?: string
	backgroundFit?: 'contain' | 'cover' | 'fill' | 'tile'
	showBorder?: boolean
	transition?: {
		type: 'none' | 'fade' | 'slide' | 'zoom' | 'push'
		duration?: number
		direction?: 'left' | 'right' | 'up' | 'down'
	}
	/** @deprecated Speaker notes live in `YPrezilloDocument.vn`; read only by the migration and the PPTX fallback. */
	notes?: string
	hidden?: boolean
	duration?: number
	// Template support - background fields override template when present
	tpl?: string // templateId reference
}

/** A view of a document not yet migrated off the free-form layout (see migrateLegacyViewLayout) */
export type LegacyStoredView = StoredView & { x?: number; y?: number }

// Document meta
export interface StoredMeta {
	name?: string
	defaultViewWidth?: number
	defaultViewHeight?: number
	gridSize?: number
	snapToGrid?: boolean
	snapToObjects?: boolean
}

// Global style definition
export interface StoredStyle {
	n: string // name (user-visible)
	t: 'S' | 'T' // type: Shape or Text
	p?: string // parent styleId (inheritance)
	// Shape style properties (when t='S')
	f?: string | StoredPaletteRef // fill (hex or palette ref)
	fo?: number // fillOpacity
	s?: string | StoredPaletteRef // stroke (hex or palette ref)
	sw?: number // strokeWidth
	so?: number // strokeOpacity
	sd?: string // strokeDasharray
	sc?: 'butt' | 'round' | 'square' // strokeLinecap
	sj?: 'miter' | 'round' | 'bevel' // strokeLinejoin
	sh?: [number, number, number, string | StoredPaletteRef] // shadow (color can be palette ref)
	cr?: number // cornerRadius (for rects)
	// Text style properties (when t='T')
	ff?: string // fontFamily
	fs?: number // fontSize
	fw?: 'normal' | 'bold' | number // fontWeight
	fi?: boolean // fontItalic
	td?: 'u' | 's' // textDecoration
	fc?: string | StoredPaletteRef // fill color (hex or palette ref)
	ta?: 'l' | 'c' | 'r' | 'j' // textAlign
	va?: 't' | 'm' | 'b' // verticalAlign
	lh?: number // lineHeight
	ls?: number // letterSpacing
	lb?: string // listBullet
}

// Steps of a slide
export interface StoredStep {
	v: string // view id
	k: number // order within the slide, ties sort by id
	auto?: true // starts by itself after the previous step (omit = on click)
	w?: number // wait before an automatic start, ms
}

export type CurveCode = 'b' | 'l' // bouncy, linear; omitted = smooth

export interface StoredTiming {
	at?: number // start within the step, ms (omit if 0)
	d?: number // duration, ms (omit if 600)
	cv?: CurveCode
}

// Changed properties of an object, from this step on
export interface StoredChange extends StoredTiming {
	// Stored field names; `s` and `ts` hold only the changed sub-fields. `null` = key absent
	set: Record<string, unknown>
	// Control point of a quadratic movement curve, relative to the middle of the straight line
	p?: [number, number]
}

export interface StoredEffect extends StoredTiming {
	e: string // effect code, see animation/keyframes.ts; an unknown one plays as a fade
	m?: 'in' | 'out'
	dir?: 'l' | 'r' | 'u' | 'd'
	n?: number // repeat count (omit if 1), 0 = until the next step
}

export interface StoredCamera extends StoredTiming {
	c: [number, number] // center, relative to the slide's origin
	z: number // zoom, 1 = whole slide
	r?: number // rotation
}

export type StoredStepEntry = StoredChange | StoredEffect | StoredCamera

// Document structure with Yjs types
export interface YPrezilloDocument {
	o: Y.Map<StoredObject> // objects (high volume)
	c: Y.Map<StoredContainer> // containers (medium volume)
	r: Y.Array<ChildRef> // rootChildren
	v: Y.Map<StoredView> // views (low volume)
	vo: Y.Array<string> // viewOrder (ViewId strings)
	m: Y.Map<unknown> // meta
	rt: Y.Map<Y.Text> // richTexts (for textbox content)
	vn: Y.Map<Y.Text> // view notes (speaker notes, keyed by ViewId)
	st: Y.Map<StoredStyle> // styles (global definitions)
	pl: Y.Map<StoredPalette> // palette (single entry keyed by 'default')
	// Container children are stored separately
	ch: Y.Map<Y.Array<ChildRef>> // children arrays by containerId
	// Template system
	tpl: Y.Map<StoredTemplate> // templates (background + guides)
	tpo: Y.Map<Y.Array<string>> // template prototype objects: templateId → [objectId, ...]
	// Steps
	sp: Y.Map<StoredStep> // steps by step id
	// `<stepId>/<objectId>` change, `<stepId>/<objectId>/<suffix>` effect, `<stepId>/@camera` camera
	se: Y.Map<StoredStepEntry>
}

// vim: ts=4
