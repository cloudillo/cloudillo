// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Dispatcher component that renders the appropriate component for each object type
 * Applies rotation transform around object's pivot point
 */

import type { CaretPoint } from '@cloudillo/canvas-text'
import { UnsupportedObjectPlaceholder } from '@cloudillo/canvas-tools'
import { type EmbedViewReportPayload, getAppBus } from '@cloudillo/core'
import { SvgViewEmbed } from '@cloudillo/react'
import type { TFunction } from 'i18next'
import type Quill from 'quill'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import type {
	DocumentObject,
	IdealloObject,
	ObjectId,
	TextBearingObject,
	YIdealloDocument
} from '../crdt/index.js'
import { getObjectYText, toObjectId } from '../crdt/index.js'
import type { UnknownObject } from '../crdt/runtime-types.js'
import { getRotationCenter } from '../utils/bounds.js'
import { isPaintSet } from '../utils/paint.js'
import { colorToCss } from '../utils/palette.js'
import { FrameRenderer } from './FrameRenderer.js'
import { FreehandPath } from './FreehandPath.js'
import { ImageRenderer } from './ImageRenderer.js'
import { ObjectTextDisplay } from './ObjectTextDisplay.js'
import { ObjectTextEditOverlay } from './ObjectTextEditOverlay.js'
import {
	ConnectorRenderer,
	EllipseRenderer,
	PolygonRenderer,
	RectRenderer
} from './ShapeRenderer.js'
import { StickyEditOverlay } from './StickyEditOverlay.js'
import { StickyNote } from './StickyNote.js'
import { TextEditOverlay } from './TextEditOverlay.js'
import { TextLabel } from './TextLabel.js'

export interface ObjectRendererProps {
	object: IdealloObject
	/** Document for accessing Y.Text content */
	doc?: YIdealloDocument
	// Owner tag for image URLs
	ownerTag?: string
	// Access token for iframe-sandboxed image fetches
	token?: string
	// Current canvas scale/zoom for optimal image variant selection
	scale?: number
	// Source file ID for document embedding
	sourceFileId?: string
	// Sticky/text editing props (passed when this object is being edited)
	isEditing?: boolean
	onSave?: () => void
	/** Undo/redo keys pressed inside the editor */
	onUndo?: () => void
	onRedo?: () => void
	/** Where the pointer was when editing started, so the caret lands there */
	caretPoint?: CaretPoint
	/** Blur into the property bar is the user styling what they are editing, not leaving it */
	shouldIgnoreBlur?: () => boolean
	onDragStart?: (e: React.PointerEvent) => void
	// Double-click handler for entering edit mode. Carries the event so the editor it opens can
	// put the caret where the user actually clicked.
	onDoubleClick?: (e: React.MouseEvent) => void
	// Quill ref for text formatting from PropertyBar
	quillRef?: React.MutableRefObject<Quill | null>
	// Whether this document embed is active (interactive)
	activeDocument?: boolean
	// Eraser highlight (object is under eraser brush during drag)
	isHighlighted?: boolean
	// Hover effect (object is under cursor in select mode)
	isHovered?: boolean
	// Eraser hover effect (object is under eraser cursor)
	isEraserHovered?: boolean
	// Stacked move highlight (object will move together with dragged object)
	isStacked?: boolean
	// Object is selected; a document embed shows its bar
	isSelected?: boolean
	// Chrome Interact / Done on an embedded document; null deactivates
	onDocumentActivate?: (id: ObjectId | null) => void
	// Embedded document reported its view (natural size, kind)
	onDocumentReport?: (objectId: string, report: EmbedViewReportPayload) => void
	// "Use current view" on an embedded document; set only when the board is editable
	onDocumentUseView?: (objectId: string, nav: string) => void
	// "Allow editing" on an embedded document; set only when the board is editable
	onDocumentEditable?: (objectId: string, fileId: string, editable: boolean) => unknown
}

type RenderProps = Pick<
	ObjectRendererProps,
	| 'doc'
	| 'ownerTag'
	| 'token'
	| 'scale'
	| 'sourceFileId'
	| 'isEditing'
	| 'onSave'
	| 'onUndo'
	| 'onRedo'
	| 'caretPoint'
	| 'shouldIgnoreBlur'
	| 'onDragStart'
	| 'quillRef'
	| 'activeDocument'
	| 'isHovered'
	| 'isEraserHovered'
	| 'isSelected'
	| 'onDocumentActivate'
	| 'onDocumentReport'
	| 'onDocumentUseView'
	| 'onDocumentEditable'
>

/** A shape's optional label, in display or edit form */
function renderObjectText(object: TextBearingObject, props: RenderProps): React.ReactNode {
	const yText = props.doc ? getObjectYText(props.doc, toObjectId(object.id)) : undefined
	if (props.isEditing && props.onSave) {
		return (
			<ObjectTextEditOverlay
				object={object}
				yText={yText}
				onSave={props.onSave}
				onUndo={props.onUndo}
				onRedo={props.onRedo}
				caretPoint={props.caretPoint}
				shouldIgnoreBlur={props.shouldIgnoreBlur}
				quillRef={props.quillRef}
			/>
		)
	}
	return <ObjectTextDisplay object={object} yText={yText} />
}

// Render the appropriate component for the object type
function renderObject(object: IdealloObject, props: RenderProps): React.ReactNode {
	switch (object.type) {
		case 'freehand':
			return <FreehandPath object={object} />
		// The three shapes COMPOSE their label over the shape renderer rather than swapping it
		// out, so the shape keeps exactly one source of truth for its own appearance.
		case 'rect':
			return (
				<>
					<RectRenderer object={object} />
					{renderObjectText(object, props)}
				</>
			)
		case 'ellipse':
			return (
				<>
					<EllipseRenderer object={object} />
					{renderObjectText(object, props)}
				</>
			)
		case 'connector':
			return <ConnectorRenderer object={object} />
		case 'frame':
			return <FrameRenderer object={object} scale={props.scale} />
		case 'polygon':
			return (
				<>
					<PolygonRenderer object={object} />
					{renderObjectText(object, props)}
				</>
			)
		case 'text': {
			const yText = props.doc ? getObjectYText(props.doc, toObjectId(object.id)) : undefined
			if (props.isEditing && props.onSave) {
				return (
					<TextEditOverlay
						object={object}
						yText={yText}
						onSave={props.onSave}
						onUndo={props.onUndo}
						onRedo={props.onRedo}
						caretPoint={props.caretPoint}
						shouldIgnoreBlur={props.shouldIgnoreBlur}
						quillRef={props.quillRef}
					/>
				)
			}
			return <TextLabel object={object} yText={yText} />
		}
		case 'sticky': {
			const yText = props.doc ? getObjectYText(props.doc, toObjectId(object.id)) : undefined
			// When editing, use the overlay instead of the display component
			if (props.isEditing && props.onSave) {
				return (
					<StickyEditOverlay
						object={object}
						yText={yText}
						onSave={props.onSave}
						onUndo={props.onUndo}
						onRedo={props.onRedo}
						caretPoint={props.caretPoint}
						shouldIgnoreBlur={props.shouldIgnoreBlur}
						onDragStart={props.onDragStart}
						quillRef={props.quillRef}
					/>
				)
			}
			return <StickyNote object={object} yText={yText} />
		}
		case 'image':
			return (
				<ImageRenderer
					object={object}
					ownerTag={props.ownerTag}
					token={props.token}
					scale={props.scale}
					isHovered={props.isHovered}
					isEraserHovered={props.isEraserHovered}
				/>
			)
		case 'document':
			return (
				<>
					<SvgViewEmbed
						x={object.x}
						y={object.y}
						width={object.width}
						height={object.height}
						fileId={object.fileId}
						contentType={object.contentType}
						sourceFileId={props.sourceFileId || ''}
						appId={object.appId}
						owner={props.ownerTag}
						access={object.editable && props.onDocumentEditable ? 'write' : 'read'}
						nav={object.navState || undefined}
						settings={{
							sizing: 'box',
							lastNatural: object.aspectRatio
						}}
						canInteract={!!props.activeDocument}
						active={!!props.activeDocument}
						canEdit={!!props.onDocumentUseView}
						selected={props.isSelected}
						onReport={
							props.onDocumentReport
								? (report) => props.onDocumentReport!(object.id, report)
								: undefined
						}
						actions={documentActions(object, props)}
					/>
					{/*
					 * The border is drawn HERE rather than passed to SvgViewEmbed: that
					 * component is shared across apps, and it renders a <foreignObject> with an
					 * iframe, which an SVG clipPath cannot reliably clip across browsers. So the
					 * embedded content's own corners are NOT clipped - the rounded border simply
					 * draws over them, above the iframe. pointerEvents="none" so it never steals a
					 * click from an active document.
					 */}
					{isPaintSet(object.style.strokeColor) && object.style.strokeWidth > 0 && (
						<rect
							x={object.x}
							y={object.y}
							width={object.width}
							height={object.height}
							rx={object.cornerRadius}
							fill="none"
							stroke={colorToCss(object.style.strokeColor)}
							strokeWidth={object.style.strokeWidth}
							pointerEvents="none"
						/>
					)}
				</>
			)
		case 'unknown':
			return <UnsupportedObject object={object} />
		default:
			return null
	}
}

/** Placeholder for an object type from a newer client */
function UnsupportedObject({ object }: { object: UnknownObject }) {
	const { t } = useTranslation()
	return (
		<UnsupportedObjectPlaceholder
			x={object.x}
			y={object.y}
			width={object.width}
			height={object.height}
			label={t('Unsupported object')}
		/>
	)
}

function documentActions(object: DocumentObject, props: RenderProps) {
	return {
		...(props.onDocumentActivate && {
			onActivate: () => props.onDocumentActivate!(object.id),
			onDeactivate: () => props.onDocumentActivate!(null)
		}),
		...(props.onDocumentUseView && {
			onUseCurrentView: (nav: string) => props.onDocumentUseView!(object.id, nav),
			onChangeView: async () => {
				const nav = await getAppBus().pickEmbedView({
					fileId: object.fileId,
					contentType: object.contentType,
					nav: object.navState,
					sourceFileId: props.sourceFileId
				})
				if (nav !== undefined) props.onDocumentUseView!(object.id, nav)
			}
		}),
		...(props.onDocumentEditable && {
			editable: !!object.editable,
			onEditableChange: (editable: boolean) =>
				props.onDocumentEditable!(object.id, object.fileId, editable)
		})
	}
}

/** Screen-reader name of an object: its type, plus its name or text if it has one */
export function objectLabel(
	t: TFunction,
	doc: YIdealloDocument | undefined,
	object: IdealloObject
): string {
	const types: Record<IdealloObject['type'], string> = {
		freehand: t('Drawing'),
		rect: t('Rectangle'),
		ellipse: t('Ellipse'),
		connector: t('Connector'),
		text: t('Text'),
		polygon: t('Polygon'),
		sticky: t('Sticky note'),
		image: t('Image'),
		document: t('Embedded document'),
		frame: t('Frame'),
		unknown: t('Unsupported object')
	}
	const name = 'name' in object ? object.name : undefined
	const text = (name || (doc && getObjectYText(doc, object.id)?.toString()) || '').trim()
	return text ? `${types[object.type]}, ${text.slice(0, 120)}` : types[object.type]
}

export function ObjectRenderer({
	object,
	doc,
	ownerTag,
	token,
	scale,
	sourceFileId,
	activeDocument,
	isEditing,
	onSave,
	onUndo,
	onRedo,
	caretPoint,
	shouldIgnoreBlur,
	onDragStart,
	onDoubleClick,
	quillRef,
	isHighlighted = false,
	isHovered = false,
	isEraserHovered = false,
	isStacked = false,
	isSelected,
	onDocumentActivate,
	onDocumentReport,
	onDocumentUseView,
	onDocumentEditable
}: ObjectRendererProps) {
	const { t } = useTranslation()
	const content = renderObject(object, {
		doc,
		ownerTag,
		token,
		scale,
		sourceFileId,
		activeDocument,
		isEditing,
		onSave,
		onUndo,
		onRedo,
		caretPoint,
		shouldIgnoreBlur,
		onDragStart,
		quillRef,
		isHovered,
		isEraserHovered,
		isSelected,
		onDocumentActivate,
		onDocumentReport,
		onDocumentUseView,
		onDocumentEditable
	})
	if (!content) return null
	const label = objectLabel(t, doc, object)

	// Build class name with optional highlight/hover
	// Images handle hover effects internally to avoid flickering issues with the loading placeholder
	const isImage = object.type === 'image'
	const classNames: string[] = []
	if (isHighlighted) classNames.push('eraser-highlighted')
	if (isHovered && !isImage) classNames.push('object-hovered')
	if (isEraserHovered && !isImage) classNames.push('eraser-hovered')
	if (isStacked) classNames.push('object-stacked')
	const className = classNames.length > 0 ? classNames.join(' ') : undefined

	// Handle double-click for entering edit mode (sticky notes)
	const handleDoubleClick = onDoubleClick
		? (e: React.MouseEvent) => {
				e.stopPropagation()
				onDoubleClick(e)
			}
		: undefined

	// Apply rotation if the object has a non-zero rotation
	if (object.rotation && Math.abs(object.rotation) > 0.1) {
		const [cx, cy] = getRotationCenter(object)
		return (
			<g
				transform={`rotate(${object.rotation} ${cx} ${cy})`}
				className={className}
				role="img"
				aria-label={label}
				onDoubleClick={handleDoubleClick}
			>
				{content}
			</g>
		)
	}

	// Always wrap in group to maintain consistent DOM structure
	// (conditional wrapping causes re-mounts which flicker images)
	return (
		<g className={className} role="img" aria-label={label} onDoubleClick={handleDoubleClick}>
			{content}
		</g>
	)
}

// vim: ts=4
