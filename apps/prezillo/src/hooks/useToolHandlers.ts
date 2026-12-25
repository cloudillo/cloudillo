// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Hook for tool start/move/end handlers (shape creation via drawing tools)
 */

import * as React from 'react'
import type { ToolEvent } from 'react-svg-canvas'

import type {
	ContainerId,
	ObjectId,
	PrezilloObject,
	SymbolObject,
	TemplateId,
	ViewId
} from '../crdt'
import {
	addObject,
	addObjectToTemplate,
	createObject,
	findViewAtPoint,
	generateObjectId,
	getView,
	isContainerLocked
} from '../crdt'
import type { DragState } from './useObjectDrag'
import type { UsePrezilloDocumentResult } from './usePrezilloDocument'
import type { TemplateLayout } from './useTemplateLayout'

export interface UseToolHandlersOptions {
	prezillo: UsePrezilloDocumentResult
	templateLayouts: Map<TemplateId, TemplateLayout>
	isResizing: boolean
	dragState: DragState | null
	setDragState: React.Dispatch<React.SetStateAction<DragState | null>>
	/** The layer new objects go into; null only in a document without layers */
	selectedContainerId: ContainerId | null
	selectedSymbolId: string | null
	isReadOnly: boolean
	startTextEdit: (id: ObjectId) => void
	/** A stroke was refused because the selected layer is locked */
	onLockedLayer: () => void
}

export interface UseToolHandlersResult {
	toolEvent: ToolEvent | undefined
	/** False: the stroke is refused, so its moves must not reach `handleToolMove` */
	handleToolStart: (evt: ToolEvent) => undefined | false
	handleToolMove: (evt: ToolEvent) => void
	handleToolEnd: () => void
}

export function useToolHandlers({
	prezillo,
	templateLayouts,
	isResizing,
	dragState,
	setDragState,
	selectedContainerId,
	selectedSymbolId,
	isReadOnly,
	startTextEdit,
	onLockedLayer
}: UseToolHandlersOptions): UseToolHandlersResult {
	const [toolEvent, setToolEvent] = React.useState<ToolEvent | undefined>()

	// Find template at canvas point (for direct template editing)
	function findTemplateAtPoint(canvasX: number, canvasY: number): TemplateId | null {
		for (const [templateId, layout] of templateLayouts) {
			if (
				canvasX >= layout.x &&
				canvasX <= layout.x + layout.width &&
				canvasY >= layout.y &&
				canvasY <= layout.y + layout.height
			) {
				return templateId
			}
		}
		return null
	}

	// Handle tool start
	function handleToolStart(evt: ToolEvent): undefined | false {
		if (isReadOnly) return // Don't allow tools in read-only mode
		if (isResizing) return // Don't start drag while resizing

		if (prezillo.activeTool) {
			// These insert through a picker, outside any layer
			const usesPicker = prezillo.activeTool === 'image' || prezillo.activeTool === 'document'
			if (
				!usesPicker &&
				!findTemplateAtPoint(evt.startX, evt.startY) &&
				isContainerLocked(prezillo.doc, selectedContainerId ?? undefined)
			) {
				onLockedLayer()
				return false
			}
			// Start drawing a new shape
			setToolEvent(evt)
		}
		// Note: Dragging selected objects is now handled by ObjectShape's onPointerDown
		// via handleObjectPointerDown, not here
	}

	// Handle tool move
	function handleToolMove(evt: ToolEvent) {
		if (isResizing) return // Resize is handled by window events
		if (dragState) return // Drag is handled by window events

		if (prezillo.activeTool) {
			setToolEvent(evt)
		}
	}

	// Handle tool end
	function handleToolEnd() {
		if (isResizing) return // Resize is handled by window events

		if (dragState) {
			setDragState(null)
			return
		}

		if (!toolEvent || !prezillo.activeTool) return

		let x = Math.min(toolEvent.startX, toolEvent.x)
		let y = Math.min(toolEvent.startY, toolEvent.y)
		let width = Math.abs(toolEvent.x - toolEvent.startX)
		let height = Math.abs(toolEvent.y - toolEvent.startY)

		const isTextTool = prezillo.activeTool === 'text'
		const isSymbolTool = prezillo.activeTool === 'symbol'
		const isQRCodeTool = prezillo.activeTool === 'qrcode'
		const isLineTool = prezillo.activeTool === 'line'

		// Enforce 1:1 aspect ratio for symbol and qrcode tools during drag
		if (isSymbolTool || isQRCodeTool) {
			const maxDim = Math.max(width, height)
			width = maxDim
			height = maxDim
		}

		let linePoints: [[number, number], [number, number]] | undefined
		if (isLineTool) {
			const dragGoesRight = toolEvent.x >= toolEvent.startX
			const dragGoesDown = toolEvent.y >= toolEvent.startY
			if (dragGoesRight === dragGoesDown) {
				linePoints = [
					[0, 0],
					[width, height]
				]
			} else {
				linePoints = [
					[0, height],
					[width, 0]
				]
			}
		}

		if (isLineTool) {
			const lineLength = Math.sqrt(width * width + height * height)
			if (lineLength < 5) {
				setToolEvent(undefined)
				return
			}
			if (width < 1) width = 1
			if (height < 1) height = 1
		} else if (width < 5 || height < 5) {
			if (isTextTool) {
				// Click-to-create: use default size at click point
				x = toolEvent.startX
				y = toolEvent.startY
				width = 800
				height = 80
			} else if (isSymbolTool) {
				// Click-to-create: 80x80 symbol centered on click
				x = toolEvent.startX - 40
				y = toolEvent.startY - 40
				width = 80
				height = 80
			} else if (isQRCodeTool) {
				// Click-to-create: 200x200 QR code centered on click
				x = toolEvent.startX - 100
				y = toolEvent.startY - 100
				width = 200
				height = 200
			} else {
				setToolEvent(undefined)
				return
			}
		}

		const { yDoc, doc, activeTool } = prezillo
		const create = (
			atX: number,
			atY: number,
			parentId?: ContainerId,
			pageId?: ViewId // Page-relative coordinates if set
		): ObjectId => {
			if (isSymbolTool && selectedSymbolId) {
				const symbolObject: SymbolObject = {
					id: generateObjectId(),
					type: 'symbol',
					x: atX,
					y: atY,
					width,
					height,
					rotation: 0,
					pivotX: 0.5,
					pivotY: 0.5,
					opacity: 1,
					visible: true,
					locked: false,
					hidden: false,
					symbolId: selectedSymbolId
				}
				return addObject(yDoc, doc, symbolObject, parentId, undefined, pageId)
			}
			return createObject(
				yDoc,
				doc,
				activeTool as Exclude<PrezilloObject['type'], 'unknown'>,
				atX,
				atY,
				width,
				height,
				parentId,
				undefined, // insertIndex
				pageId,
				linePoints
			)
		}

		const objectId = prezillo.edit(() => {
			// Creating on a template frame (direct template editing): template-relative coordinates,
			// and a prototype has neither parent nor page
			const templateId = findTemplateAtPoint(toolEvent.startX, toolEvent.startY)
			if (templateId) {
				const layout = templateLayouts.get(templateId)!
				const id = create(x - layout.x, y - layout.y)
				addObjectToTemplate(yDoc, doc, templateId, id)
				return id
			}

			// Normal mode: into the selected layer, page-relative if on a page
			const pageId = findViewAtPoint(doc, toolEvent.startX, toolEvent.startY)
			const view = pageId ? getView(doc, pageId) : undefined
			return create(
				x - (view?.x ?? 0),
				y - (view?.y ?? 0),
				selectedContainerId ?? undefined,
				pageId ?? undefined
			)
		})

		prezillo.setActiveTool(null)
		setToolEvent(undefined)
		if (!objectId) return
		// selectObject automatically handles template/page selection
		prezillo.selectObject(objectId)

		// Start editing immediately for text objects (better UX - no double-click needed)
		if (isTextTool) {
			startTextEdit(objectId)
		}
	}

	return {
		toolEvent,
		handleToolStart,
		handleToolMove,
		handleToolEnd
	}
}

// vim: ts=4
