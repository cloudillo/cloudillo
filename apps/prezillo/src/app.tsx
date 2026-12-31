// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import {
	boundsFromPoints,
	getObjectsIntersectingRect,
	getRotatedBoundsProjection,
	type SnapSpatialObject,
	SvgCanvas,
	type SvgCanvasContext,
	type SvgCanvasHandle,
	type ToolEvent,
	useSnapping,
	useSvgCanvas
} from 'react-svg-canvas'

import {
	FixedPivotHandle,
	FixedPivotMarker,
	FixedRotationHandle,
	FixedSelectionBox,
	FixedSnapGuides,
	FixedTextEditHandle
} from './components/FixedLayerWrappers'

import '@symbion/opalui'
import '@symbion/opalui/themes/opaque.css'
import '@symbion/opalui/themes/glass.css'
import '@cloudillo/fonts/fonts.css'
import '@cloudillo/react/components.css'
import '@cloudillo/canvas-tools/components.css'
import './style.css'

import { RichTextEditor } from '@cloudillo/canvas-text'
import {
	canvasPasteOffset,
	clipboardImageFile,
	clipboardSource,
	decodeCanvasClipboard,
	encodeCanvasClipboard,
	isBounds,
	resolveForeignPaste,
	uploadPastedImage,
	VIEWPORT_PADDING
} from '@cloudillo/canvas-tools'
import { docRef, getAppBus } from '@cloudillo/core'
import { downloadYDocExport } from '@cloudillo/crdt'
import {
	AppDocBar,
	type BottomSheetSnapPoint,
	Button,
	CloseCodeError,
	DialogContainer,
	DocBarMenu,
	ExportProgressDialog,
	IcCopyLink,
	IcExport,
	IcFullscreen,
	IcPdf,
	IcShare,
	LoadingSpinner,
	MenuDivider,
	MenuHeader,
	MenuItem,
	Toasts,
	useCopyEmbedLink,
	useDialog,
	useDocPresence,
	useDocumentEmbedHandlers,
	useEmbedLayout,
	useExportProgress,
	useIsMobile,
	useToast
} from '@cloudillo/react'

import { ContextMenu } from './components/ContextMenu'
import {
	CornerRadiusHandle,
	MIN_SECONDARY_HANDLE_SIZE
} from './components/handles/CornerRadiusHandle'
import {
	type CropChange,
	CropHandles,
	loadImageSize,
	sliceCrop
} from './components/handles/CropHandles'
import { type GradientGeometry, GradientHandle } from './components/handles/GradientHandle'
import { LineEndpointHandles, type LineGeometry } from './components/handles/LineEndpointHandles'
import { ObjectShape, objectLabel } from './components/ObjectShape'
import { PresentationMode, PresentationSlide } from './components/PresentationMode'
import {
	MobilePropertyPanel,
	PrezilloPropertiesPanel,
	type PropertyPreview
} from './components/PropertiesPanel'
import { ownGradient, writeGradient } from './components/PropertiesPanel/AppearanceSection'
import { SHEET_HEIGHTS } from './components/PropertiesPanel/MobilePropertyPanel'
import type {
	CanvasMode,
	CanvasModeProps
} from './components/PropertiesPanel/PrezilloPropertiesPanel'
import type { BarMode, CanvasModeControls } from './components/PropertyBar/bar-slots'
import { PrezilloPropertyBar } from './components/PropertyBar/PrezilloPropertyBar'
import type { BarCommands } from './components/PropertyBar/popovers'
import { RemotePresenceOverlay } from './components/RemotePresenceOverlay'
import { SlidesRail } from './components/SlidesRail'
import { splitViewOccupants } from './components/SlideThumbnail'
import { StepBar } from './components/StepBar'
import { StepCanvasLayer } from './components/StepCanvasLayer'
import { StepPreview } from './components/StepPreview'
import { TemplateFrame } from './components/TemplateFrame'
import { TemplateGuideRenderer } from './components/TemplateGuideRenderer'
import { TemplateZoneEmptyState } from './components/TemplateZoneEmptyState'
import { Toolbar } from './components/Toolbar'
import { ToolPreview } from './components/ToolPreview'
import { ViewFrame } from './components/ViewFrame'
import { ViewPicker } from './components/ViewPicker'
import { ZoneDivider } from './components/ZoneDivider'
import type {
	ContainerId,
	ImageObject,
	LineObject,
	ObjectId,
	PrezilloObject,
	RectObject,
	TableGridObject,
	TemplateId,
	ViewId
} from './crdt'
import {
	getObject,
	updateDocumentAspect,
	updateDocumentEditable,
	updateDocumentNavState
} from './crdt'
import { buildBulletIconUrl } from './data/bullet-icons'
import {
	type TemplateLockBlockedFn,
	type TempObjectState,
	useDocumentHandler,
	useGetParent,
	useImageHandler,
	useObjectDrag,
	usePresentationMode,
	usePrezilloDocument,
	useSnappingConfig,
	useSnapSettings,
	useStepEditing,
	useTableGridSnaps,
	useTemplateGuides,
	useTemplates,
	useTextEditing,
	useTextFitRev,
	useTextFormat,
	useViewNavigation
} from './hooks'
import { useCanvasEventHandlers } from './hooks/useCanvasEventHandlers'
import { useCanvasViewport } from './hooks/useCanvasViewport'
import { EditProvider } from './hooks/useEdit'
import { useInteractionHooks } from './hooks/useInteractionHooks'
import { useTemplateLayout } from './hooks/useTemplateLayout'
import { useToolHandlers } from './hooks/useToolHandlers'
import { useViewObjects, useVisibleViewObjects } from './hooks/useViewObjects'
import { useViews } from './hooks/useViews'
import { useVisibleViews } from './hooks/useVisibleViews'

// App version injected at build time
declare const __APP_VERSION__: string

/**
 * Extended type for canvas objects that may include template metadata
 * Used when rendering prototype objects on template frames
 */
/** Screen px a no-tool press must travel before it is a marquee rather than a click */
const MARQUEE_SLOP_PX = 3

/**
 * Using these leaves an open text edit open: the properties panel, the property bar with its
 * popovers and sheets (their backdrops too), and the font list, which can be outside of both.
 */
const KEEPS_TEXT_EDIT_SELECTOR = [
	'[data-properties-panel]',
	'[data-property-bar]',
	'dialog:has([data-property-bar])',
	'.c-action-sheet-backdrop:has([data-property-bar])',
	'.c-font-picker__menu'
].join(', ')

/** Rubber band in the fixed layer; nothing until the press passes MARQUEE_SLOP_PX */
function FixedMarquee({ band }: { band: ToolEvent }) {
	const { translateFrom } = useSvgCanvas()
	const [x1, y1] = translateFrom(band.startX, band.startY)
	const [x2, y2] = translateFrom(band.x, band.y)
	if (Math.hypot(x2 - x1, y2 - y1) <= MARQUEE_SLOP_PX) return null
	return (
		<rect
			x={Math.min(x1, x2)}
			y={Math.min(y1, y2)}
			width={Math.abs(x2 - x1)}
			height={Math.abs(y2 - y1)}
			style={{
				fill: 'var(--col-primary, #3b82f6)',
				fillOpacity: 0.1,
				stroke: 'var(--col-primary, #3b82f6)',
				strokeDasharray: '4 3'
			}}
			strokeWidth={1}
			pointerEvents="none"
		/>
	)
}

type CanvasObject = PrezilloObject & {
	/** Template ID if this is a prototype rendered on a template frame */
	_templateId?: TemplateId
	/** True if this is a prototype object (not a regular view object) */
	_isPrototype?: boolean
}

import {
	CLIPBOARD_APP,
	clipboardFileRef,
	collectClipboard,
	type PrezilloClipboard,
	pasteClipboard
} from './clipboard'
import {
	addObjectToTemplate,
	createTemplate,
	getAbsoluteBounds,
	getStackedObjects,
	getView,
	getViewsUsingTemplate,
	isLocked,
	isPropertyGroupLocked,
	reorderObjects,
	resolveActiveContainer,
	resolveShapeStyle,
	resolveTextStyle,
	unlockIfLocked,
	updateObject,
	updateObjectPosition,
	updateObjectRotation
} from './crdt'
import { downloadPDF, downloadPPTX } from './export'
import { addObjectOnSlide, registerPendingImageTempId } from './hooks'
import { IcAudience, IcDebug, IcPlay, IcPptx, IcRepair } from './icons.js'
import { openPresenterWindow } from './presenter'
import { captureMode, restoreCaptured } from './utils/canvas-mode'
import { isEditableTarget } from './utils/editable-target'
import { toStoredPosition } from './utils/stored-position'

//////////////
// Main App //
//////////////
export function PrezilloApp() {
	const { t } = useTranslation()
	const prezillo = usePrezilloDocument()
	// Debug helper - access via window.prezillo in browser console
	;(window as unknown as Record<string, unknown>).prezillo = prezillo
	const isReadOnly = prezillo.cloudillo.access !== 'write'
	const embedLayout = useEmbedLayout()
	const [activeDocumentId, setActiveDocumentId] = React.useState<ObjectId | null>(null)
	const copyEmbedLink = useCopyEmbedLink()

	/*
	 * Embedded document reports: only a fixed-aspect source's natural size is persisted (the
	 * resize locks on it). Panning inside an embed is never written - only "Use current view"
	 * persists the nav. The callbacks are passed only when the presentation is editable.
	 */
	const {
		onReport: handleDocumentReport,
		onUseView: handleDocumentUseView,
		onEditable: handleDocumentEditable
	} = useDocumentEmbedHandlers({
		getFileId: () => prezillo.cloudillo.fileId,
		setAspect: (objectId, natural, fixed) => {
			if (!fixed) return
			updateDocumentAspect(prezillo.yDoc, prezillo.doc, objectId as ObjectId, natural)
		},
		setNav: (objectId, nav) => {
			prezillo.edit(() =>
				updateDocumentNavState(prezillo.yDoc, prezillo.doc, objectId as ObjectId, nav)
			)
		},
		setEditable: (objectId, editable) => {
			prezillo.edit(() =>
				updateDocumentEditable(prezillo.yDoc, prezillo.doc, objectId as ObjectId, editable)
			)
		},
		isOtherEditable: (objectId, targetFileId) => {
			for (const [id, o] of prezillo.doc.o.entries()) {
				if (id !== objectId && o.t === 'D' && o.ed && o.fid === targetFileId) return true
			}
			return false
		}
	})

	const views = useViews(prezillo.doc)
	// Slides not marked "skip in presentation": what presentation and PDF show
	const presentedViews = React.useMemo(() => views.filter((v) => !v.hidden), [views])

	// Active view objects (for snapping - within active page only)
	const activeViewObjects = useViewObjects(prezillo.doc, prezillo.activeViewId)

	// Snapping configuration and hook
	const snapConfig = useSnappingConfig(prezillo.doc)
	const getParent = useGetParent(prezillo.doc)
	const snapSettings = useSnapSettings(prezillo.doc)

	// Template guides for current view
	const templateGuides = useTemplateGuides(prezillo.doc, prezillo.activeViewId)

	// Templates for the templates row
	const { templates: templatesWithUsage, getTemplateObjects } = useTemplates(prezillo.doc)

	// Dialog for confirmations
	const dialog = useDialog()

	// Toast for notifications
	const { toast, dismiss: dismissToast } = useToast()

	// Notices of the properties panel. A slider repeats one on every move: show it once.
	const lastNoticeRef = React.useRef({ message: '', at: 0 })
	const handlePanelNotice = React.useCallback(
		(message: string) => {
			const { message: lastMessage, at } = lastNoticeRef.current
			const now = Date.now()
			lastNoticeRef.current = { message, at: now }
			if (message !== lastMessage || now - at > 2000) toast({ variant: 'warning', message })
		},
		[toast]
	)

	// Presentation mode (extracted hook)
	const {
		isPresentationMode,
		presentationFullscreen,
		presentationWithNotes,
		presenterWindow,
		isFullscreenFollowing,
		followedPresenter,
		castSend,
		handleStartPresenting,
		handlePresentOn,
		handleStopPresenting,
		handleExitFullscreenFollowing
	} = usePresentationMode({ prezillo, toast })

	// Embedded presentation returns to the embedded slide, so the host sees no drift
	const presentFromRef = React.useRef<ViewId | null>(null)
	const isMobile = useIsMobile()
	const startPresenting = React.useCallback(
		(fullscreen?: boolean, withNotes?: boolean) => {
			presentFromRef.current = prezillo.activeViewId
			// The presenter popup must open here, inside the click (popup blocker); phones and a
			// blocked popup fall back to the notes drawer in PresentationMode
			const win =
				withNotes && !isMobile ? openPresenterWindow(t('Presenter view — Prezillo')) : null
			handleStartPresenting(fullscreen, withNotes, win)
		},
		[prezillo.activeViewId, handleStartPresenting, isMobile, t]
	)
	const stopPresenting = React.useCallback(() => {
		handleStopPresenting()
		if (getAppBus().embedded && presentFromRef.current) {
			prezillo.setActiveViewId(presentFromRef.current)
		}
		presentFromRef.current = null
	}, [handleStopPresenting, prezillo.setActiveViewId])

	// The host took interact mode away (click outside, Esc): end an embedded presentation
	React.useEffect(() => {
		if (getAppBus().embedded && isPresentationMode && !embedLayout?.interactive)
			stopPresenting()
	}, [embedLayout?.interactive])

	// Share link handlers
	const handleSharePresent = React.useCallback(async () => {
		try {
			await getAppBus().requestShareLink({
				accessLevel: 'read',
				params: 'mode=present',
				description: 'Presentation view'
			})
		} catch (err) {
			console.error('[Prezillo] Share for presenting failed:', err)
		}
	}, [])

	const handleShareFollow = React.useCallback(async () => {
		const idTag = prezillo.cloudillo.idTag
		try {
			await getAppBus().requestShareLink({
				accessLevel: 'read',
				params: idTag ? `mode=follow&follow=${encodeURIComponent(idTag)}` : 'mode=follow',
				description: 'Follow my presentation'
			})
		} catch (err) {
			console.error('[Prezillo] Share for following failed:', err)
		}
	}, [prezillo.cloudillo.idTag])

	// Auto-start based on launch params
	const autoStartedRef = React.useRef(false)
	React.useEffect(() => {
		if (autoStartedRef.current || !prezillo.cloudillo.synced) return

		const mode = prezillo.cloudillo.parsedParams.get('mode')
		if (mode === 'present') {
			autoStartedRef.current = true
			console.log('[Prezillo] Auto-starting presentation mode')
			// Start in windowed mode — fullscreen requires user gesture (browser restriction)
			handleStartPresenting(false)
		} else if (mode === 'follow') {
			autoStartedRef.current = true
			console.log('[Prezillo] Auto-starting follow mode')
			handleStartPresenting(false)
		}
	}, [prezillo.cloudillo.synced, prezillo.cloudillo.params, handleStartPresenting])

	// Auto-follow the first active presenter when launched with mode=follow
	const autoFollowedRef = React.useRef(false)
	React.useEffect(() => {
		if (autoFollowedRef.current) return

		const parsedParams = new URLSearchParams(prezillo.cloudillo.params || '')
		if (parsedParams.get('mode') !== 'follow') return

		const presenters = prezillo.activePresenters
		if (presenters.length > 0) {
			autoFollowedRef.current = true
			// Prefer the owner presenter, otherwise follow the first one
			const owner = presenters.find((p) => p.isOwner)
			prezillo.followPresenter((owner || presenters[0]).clientId)
		}
	}, [prezillo.cloudillo.params, prezillo.activePresenters, prezillo.followPresenter])

	// Handle PPTX import via smart upload (shell sends file data via message bus)
	// Registered unconditionally — import data may arrive at the same time as synced,
	// so we must have the listener ready before the shell delivers the message.
	// We store the ref to yDoc/doc so the async handler always uses current values.
	const importContextRef = React.useRef({
		yDoc: prezillo.yDoc,
		doc: prezillo.baseDoc,
		ownerTag: prezillo.cloudillo.ownerTag,
		token: prezillo.cloudillo.token,
		fileId: prezillo.cloudillo.fileId
	})
	importContextRef.current = {
		yDoc: prezillo.yDoc,
		doc: prezillo.baseDoc,
		ownerTag: prezillo.cloudillo.ownerTag,
		token: prezillo.cloudillo.token,
		fileId: prezillo.cloudillo.fileId
	}

	React.useEffect(() => {
		const bus = getAppBus()
		const cleanup = bus.onImportData(async (payload) => {
			console.log(
				'[Prezillo] Received import data:',
				payload.sourceMimeType,
				payload.fileName
			)
			const ctx = importContextRef.current
			try {
				const { importPptx } = await import('./import/import-pptx')
				// Decode base64 to ArrayBuffer (strip whitespace for encoders that insert line breaks)
				const binary = atob(payload.data.replace(/\s/g, ''))
				const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0))

				if (!ctx.ownerTag || !ctx.token || !ctx.fileId) {
					console.warn(
						'[Prezillo] Import: credentials not yet available, images will be placeholders'
					)
				}
				const result = await importPptx(
					ctx.yDoc,
					ctx.doc,
					bytes.buffer,
					// Not the hook's `access`, which lags until React re-renders
					() => bus.access === 'write' && !bus.embedded,
					ctx.ownerTag && ctx.token && ctx.fileId
						? {
								ownerTag: ctx.ownerTag,
								token: ctx.token,
								documentFileId: ctx.fileId
							}
						: undefined
				)
				console.log('[Prezillo] Import complete:', result)
				if (result.warnings.length > 0) {
					console.warn('[Prezillo] Import warnings:', result.warnings)
				}
				bus.notifyImportComplete(true)
			} catch (err) {
				console.error('[Prezillo] Import failed:', err)
				bus.notifyImportComplete(
					false,
					err instanceof Error ? err.message : 'Import failed'
				)
			}
		})

		return cleanup
	}, [])

	// Properties panel visibility (desktop)
	const [isPanelVisible, setIsPanelVisible] = React.useState(true)

	// Slides rail (desktop): viewer-local, persisted, open by default
	const railId = React.useId()
	const [railOpen, setRailOpen] = React.useState(() => {
		try {
			return localStorage.getItem('prezillo.railOpen') !== 'false'
		} catch {
			return true
		}
	})
	React.useEffect(() => {
		try {
			localStorage.setItem('prezillo.railOpen', String(railOpen))
		} catch {
			// Storage unavailable: the state just isn't persisted
		}
	}, [railOpen])
	const toggleRail = React.useCallback(() => setRailOpen((open) => !open), [])
	// Ctrl+Alt+1 toggles the rail. `key`, not `code`: AltGr is Ctrl+Alt on Windows, and
	// AltGr+1 types `~` on the Hungarian layout.
	React.useEffect(() => {
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.ctrlKey && e.altKey && e.key === '1') {
				e.preventDefault()
				toggleRail()
			}
		}
		window.addEventListener('keydown', onKeyDown)
		return () => window.removeEventListener('keydown', onKeyDown)
	}, [toggleRail])

	// Export state
	// PDF export progress: percent, plus embed renders while those run
	const pdfExport = useExportProgress()
	const runPdfExport = pdfExport.run
	const isExportingPDF = pdfExport.progress !== null
	const [isExportingPPTX, setIsExportingPPTX] = React.useState(false)

	// Named rather than inline in `cmds`, because the DocBar offers the same
	// three exports — and unlike the toolbar it is there in read-only too.
	const handleExportJSON = React.useCallback(() => {
		if (prezillo.yDoc && prezillo.baseDoc) {
			downloadYDocExport(
				prezillo.yDoc,
				(prezillo.baseDoc.m.get('name') as string | undefined) ?? 'untitled',
				{
					contentType: 'application/vnd.cloudillo.prezillo+json',
					appVersion: __APP_VERSION__,
					formatVersion: '3.0.0',
					extension: 'prezillo'
				}
			)
		}
	}, [prezillo.yDoc, prezillo.baseDoc])

	const handleExportPDF = React.useCallback(async () => {
		const doc = prezillo.baseDoc
		if (!doc || !presentedViews.length) return
		const fileId = prezillo.cloudillo.fileId
		try {
			await runPdfExport(({ signal, setProgress }) =>
				downloadPDF(
					doc,
					presentedViews,
					prezillo.cloudillo.ownerTag,
					prezillo.cloudillo.token,
					{
						signal,
						onProgress: (pct) => setProgress({ pct }),
						embeds: fileId
							? {
									bus: getAppBus(),
									sourceFileId: fileId,
									onProgress: (done, total) => setProgress({ done, total })
								}
							: undefined
					}
				)
			)
		} catch (error) {
			console.error('PDF export failed:', error)
		}
	}, [
		prezillo.baseDoc,
		presentedViews,
		prezillo.cloudillo.ownerTag,
		prezillo.cloudillo.token,
		prezillo.cloudillo.fileId,
		runPdfExport
	])

	const handleExportPPTX = React.useCallback(async () => {
		if (isExportingPPTX || !prezillo.baseDoc || !views.length) return
		setIsExportingPPTX(true)
		try {
			await downloadPPTX(
				prezillo.baseDoc,
				views,
				prezillo.cloudillo.ownerTag,
				prezillo.cloudillo.token
			)
		} catch (error) {
			console.error('PPTX export failed:', error)
		} finally {
			setIsExportingPPTX(false)
		}
	}, [
		isExportingPPTX,
		prezillo.baseDoc,
		views,
		prezillo.cloudillo.ownerTag,
		prezillo.cloudillo.token
	])

	// Symbol picker state
	const [selectedSymbolId, setSelectedSymbolId] = React.useState<string | null>(null)

	// Mobile bottom sheet state
	const [mobileSnapPoint, setMobileSnapPoint] = React.useState<BottomSheetSnapPoint>('closed')
	const userCollapsedRef = React.useRef(false)

	// Ref to track when handle bar drag is initiated (prevents blur from closing editor)
	const isDraggingFromHandleRef = React.useRef(false)
	// Same for using the properties panel or the property bar
	const isPanelClickRef = React.useRef(false)

	// Track if we just finished an interaction (resize/rotate/pivot) to prevent canvas click from clearing selection
	const justFinishedInteractionRef = React.useRef(false)
	// The click of a gesture may never get to the canvas, so a new press clears the flag. On `window`,
	// before `handleClickOutside` below, which sets it on the same press.
	React.useEffect(() => {
		const clearFlag = () => {
			justFinishedInteractionRef.current = false
		}
		window.addEventListener('pointerdown', clearFlag, true)
		return () => window.removeEventListener('pointerdown', clearFlag, true)
	}, [])

	// Marquee (canvas coords, `shiftKey` from the press = additive). The ref is written
	// eagerly so pointerup sees the last move even before React re-renders.
	const [marquee, setMarquee] = React.useState<ToolEvent | null>(null)
	const marqueeRef = React.useRef<ToolEvent | null>(null)

	// Text editing (extracted hook)
	const {
		editingTextId,
		setEditingTextId,
		editingText,
		editingHint,
		quillRef,
		startTextEdit,
		handleTextEditSave,
		undoWhileEditing
	} = useTextEditing({ prezillo })

	// Wrap handleTextEditSave to set justFinishedInteractionRef
	// This prevents canvas click from clearing selection after text edit blur
	const handleTextEditSaveWithFlag = React.useCallback(() => {
		if (editingTextId) {
			justFinishedInteractionRef.current = true
		}
		handleTextEditSave()
	}, [editingTextId, handleTextEditSave])

	// Close text editing on click outside editor
	// For middle-click: also prevents X11 paste on Linux
	// For left-click: ensures proper close before blur event
	React.useEffect(() => {
		if (!editingTextId) return
		const clearFlag = () => {
			isPanelClickRef.current = false
		}
		const handleClickOutside = (e: PointerEvent) => {
			const target = e.target as Element

			// Don't close when clicking on the text edit handle bar (for dragging)
			if (target.getAttribute?.('data-text-edit-handle') === 'true') return

			// Don't close when clicking inside the editor (Quill uses contenteditable div, not textarea)
			if (target.closest?.('[data-rich-text-editor]')) return

			// Don't close when clicking inside the properties panel or the property bar
			if (target.closest?.(KEEPS_TEXT_EDIT_SELECTOR)) {
				// Set flag so the Quill blur handler also ignores this blur
				isPanelClickRef.current = true
				// A tap moves the focus only after the finger lifts, just before its click
				if (e.pointerType === 'touch') {
					document.addEventListener('click', () => requestAnimationFrame(clearFlag), {
						capture: true,
						once: true
					})
				} else {
					requestAnimationFrame(clearFlag)
				}
				return
			}

			// Prevent middle-click paste on Linux
			if (e.button === 1) e.preventDefault()

			handleTextEditSaveWithFlag()
		}
		// Focus also moves there without a press: F6, or a popover that takes the focus as it opens
		const handleFocusOut = (e: FocusEvent) => {
			if (!(e.relatedTarget as Element | null)?.closest?.(KEEPS_TEXT_EDIT_SELECTOR)) return
			isPanelClickRef.current = true
			requestAnimationFrame(clearFlag)
		}
		// Use capture phase to catch the events before the editor's blur handler
		document.addEventListener('pointerdown', handleClickOutside, true)
		document.addEventListener('focusout', handleFocusOut, true)
		return () => {
			document.removeEventListener('pointerdown', handleClickOutside, true)
			document.removeEventListener('focusout', handleFocusOut, true)
		}
	}, [editingTextId, handleTextEditSaveWithFlag])

	// The bar can lock the object while its text is open, and Quill checks no locks
	const editingLocked = !!editingTextId && isLocked(prezillo.doc, editingTextId)
	React.useEffect(() => {
		if (editingLocked) setEditingTextId(null)
	}, [editingLocked, setEditingTextId])

	// For the shortcuts; the panel and the property bar have their own
	const { toggle: toggleTextFormat } = useTextFormat({
		edit: prezillo.edit,
		yDoc: prezillo.yDoc,
		doc: prezillo.doc,
		objectIds: prezillo.selectedIds,
		quillRef,
		editingTextId
	})

	// Hover state - which object is being hovered (only active when nothing selected)
	const [hoveredObjectId, setHoveredObjectId] = React.useState<ObjectId | null>(null)

	// Calculate stacked objects for hover or selection (for sticky movement visual feedback)
	React.useEffect(() => {
		const allStacked = new Set<ObjectId>()

		// If hovering (and nothing selected), show stacked for hovered object
		if (hoveredObjectId && prezillo.selectedIds.size === 0) {
			const stackedIds = getStackedObjects(prezillo.doc, hoveredObjectId)
			stackedIds.forEach((id) => {
				allStacked.add(id)
			})
		}

		// If objects are selected, show stacked for all selected objects
		if (prezillo.selectedIds.size > 0) {
			for (const selectedId of prezillo.selectedIds) {
				const stackedIds = getStackedObjects(prezillo.doc, selectedId)
				stackedIds.forEach((id) => {
					allStacked.add(id)
				})
			}
		}

		prezillo.setStackedHighlightIds(allStacked)
	}, [hoveredObjectId, prezillo.selectedIds, prezillo.doc])

	// Property preview state for live feedback during property scrubbing (doesn't persist)
	const [propertyPreview, setPropertyPreview] = React.useState<PropertyPreview | null>(null)

	// The layer new objects go into. Derived on each render: the chosen one can be removed or, when
	// none was chosen, the first one locked
	const [chosenContainerId, setChosenContainerId] = React.useState<ContainerId | null>(null)
	const selectedContainerId = resolveActiveContainer(prezillo.doc, chosenContainerId)

	// Temporary object state during drag/resize/rotate (local visual only, not persisted)
	const [tempObjectState, setTempObjectState] = React.useState<TempObjectState | null>(null)
	// The same for the corner radius, line endpoint, gradient and crop handles, in canvas coordinates
	const [handlePreview, setHandlePreview] = React.useState<{
		objectId: ObjectId
		changes?: Partial<RectObject> | Partial<LineObject>
		gradient?: GradientGeometry
		crop?: CropChange
	} | null>(null)

	const showPropertyBar = !isReadOnly && !isPresentationMode && !isFullscreenFollowing

	// A canvas mode edits one aspect of the selected object, as one undo step. It ends as Done when
	// its object is no longer the only one selected, is removed or gets locked, or when the step
	// changes: a peer can delete the selected one, and Cancel would restore into the slide.
	const [startedMode, setCanvasMode] = React.useState<CanvasMode | null>(null)
	const canvasMode =
		startedMode &&
		startedMode.stepId === prezillo.activeStepId &&
		canEnterMode(startedMode.id, startedMode.kind)
			? startedMode
			: null
	if (startedMode && !canvasMode) setCanvasMode(null)

	function canEnterMode(id: ObjectId, kind: BarMode) {
		return (
			showPropertyBar &&
			!isSlideOnly(kind) &&
			prezillo.selectedIds.size === 1 &&
			prezillo.selectedIds.has(id) &&
			prezillo.doc.o.has(id) &&
			!isLocked(prezillo.doc, id)
		)
	}

	/** Crop and pivot belong to the whole slide; a gradient is a colour, which a step records */
	function isSlideOnly(kind: BarMode) {
		return prezillo.activeStepId !== null && kind !== 'gradient'
	}

	/** For entries without a disabled state: double clicks on an image or the rotation handle */
	function refuseSlideOnly(kind: BarMode) {
		if (!showPropertyBar || !isSlideOnly(kind)) return false
		handlePanelNotice(t('Edit on Slide'))
		return true
	}

	function focusCanvas() {
		canvasContainerRef.current
			?.querySelector<SVGElement>(':scope > svg')
			?.focus({ preventScroll: true })
	}

	const handleOpenPanel = () => {
		if (isMobile) setMobileSnapPoint('half')
		else setIsPanelVisible(true)
	}

	/** `init` is the first write of the mode. All its writes have to pass `canvasMode.mergeKey`. */
	function onEnterMode(kind: BarMode, id: ObjectId, init?: () => void) {
		if (refuseSlideOnly(kind) || !canEnterMode(id, kind)) return
		// Already in it: capturing again would lose what Cancel restores
		if (canvasMode?.kind === kind) return
		const stored = prezillo.doc.o.get(id)
		if (!stored) return
		const mergeKey = Symbol(kind)
		setEditingTextId(null)
		// The stops of a gradient are edited in the panel, even if its mobile sheet covers a part of the
		// object. For the other modes the sheet they may be started from makes way.
		if (kind === 'gradient') handleOpenPanel()
		else setMobileSnapPoint((point) => (point === 'closed' ? point : 'peek'))
		setCanvasMode({
			kind,
			id,
			stepId: prezillo.activeStepId,
			mergeKey,
			captured: captureMode(kind, stored)
		})
		if (init) prezillo.edit(init, mergeKey)
	}
	const onEnterModeRef = React.useRef(onEnterMode)
	onEnterModeRef.current = onEnterMode

	/** An uncropped image starts with what its box shows, for which its proportions are needed */
	async function enterCropMode(id: ObjectId) {
		if (refuseSlideOnly('crop')) return
		const image = getObject(prezillo.doc, id)
		if (image?.type !== 'image') return
		if (image.crop) {
			onEnterMode('crop', id)
			return
		}
		const { ownerTag, token } = prezillo.cloudillo
		const size = await loadImageSize(ownerTag, image.fileId, token)
		if (!size) {
			toast({ variant: 'error', message: t('Failed to load') })
			return
		}
		// Read again, and enter with the current selection: both can change while it loads
		const current = getObject(prezillo.doc, id)
		if (current?.type !== 'image' || current.fileId !== image.fileId) return
		onEnterModeRef.current(
			'crop',
			id,
			current.crop
				? undefined
				: () =>
						updateObject(prezillo.yDoc, prezillo.doc, id, {
							crop: sliceCrop(size, current)
						})
		)
	}

	function handleModeDone() {
		setCanvasMode(null)
		focusCanvas()
	}

	function handleModeCancel() {
		setCanvasMode(null)
		focusCanvas()
		const stored = canvasMode && prezillo.doc.o.get(canvasMode.id)
		const restored = stored && restoreCaptured(stored, canvasMode.captured)
		if (!restored) return
		prezillo.edit(() => {
			prezillo.doc.o.set(canvasMode.id, restored)
		}, canvasMode.mergeKey)
	}

	function handleCropReset() {
		if (!canvasMode) return
		prezillo.edit(
			() => updateObject(prezillo.yDoc, prezillo.doc, canvasMode.id, { crop: undefined }),
			canvasMode.mergeKey
		)
	}

	const modeControls: CanvasModeControls | null = canvasMode && {
		kind: canvasMode.kind,
		id: canvasMode.id,
		onDone: handleModeDone,
		onCancel: handleModeCancel,
		onReset: canvasMode.kind === 'crop' ? handleCropReset : undefined
	}

	// The toast below can outlive the mode it was shown in
	const canvasModeRef = React.useRef(canvasMode)
	canvasModeRef.current = canvasMode

	// Explains why a drag on an instance does nothing. Only the last one stays: each has its button.
	const lockHintRef = React.useRef('')
	const handleTemplateLockBlocked = React.useCallback<TemplateLockBlockedFn>(
		(id, group) => {
			function handleUnlock() {
				dismissToast(lockHintRef.current)
				const mode = canvasModeRef.current
				prezillo.edit(
					() => unlockIfLocked(prezillo.yDoc, prezillo.doc, id, group),
					mode?.id === id ? mode.mergeKey : undefined
				)
			}
			const messages = {
				position: t('Position comes from the template'),
				size: t('Size comes from the template'),
				rotation: t('Rotation comes from the template')
			}
			dismissToast(lockHintRef.current)
			lockHintRef.current = toast({
				variant: 'warning',
				message: messages[group],
				actions: (
					<Button size="sm" onClick={handleUnlock}>
						{t('Unlock')}
					</Button>
				)
			})
		},
		[toast, dismissToast, t, prezillo.edit, prezillo.yDoc, prezillo.doc]
	)

	const modeKey = canvasMode?.mergeKey
	React.useEffect(() => {
		if (!modeKey) return
		// A frame later: the menu or popover it was started from returns the focus as it closes
		const frame = requestAnimationFrame(focusCanvas)
		// An undo or redo closes the undo step of the mode, and Cancel must not bring back what it undid
		const endMode = () => setCanvasMode(null)
		prezillo.undoManager.on('stack-item-popped', endMode)
		return () => {
			cancelAnimationFrame(frame)
			prezillo.undoManager.off('stack-item-popped', endMode)
		}
	}, [modeKey, prezillo.undoManager])

	// Track grab point for snap weighting
	const grabPointRef = React.useRef<{ x: number; y: number }>({ x: 0.5, y: 0.5 })

	// Store SvgCanvas context for coordinate transformations (zoom-aware)
	const canvasContextRef = React.useRef<SvgCanvasContext | null>(null)
	const canvasRef = React.useRef<SvgCanvasHandle | null>(null)
	// Container ref for viewport bounds calculation
	const canvasContainerRef = React.useRef<HTMLDivElement | null>(null)
	// Ref for context menu (to check if click is inside)
	const objectMenuRef = React.useRef<HTMLDivElement | null>(null)

	// Track if page zoom was triggered from ViewPicker (explicit navigation should always zoom)
	const forceZoomRef = React.useRef(false)

	// Track if template zoom was triggered from explicit selection
	const forceZoomTemplateRef = React.useRef(false)

	// View navigation (extracted hook)
	const {
		handlePrevView,
		handleNextView,
		handleAddView,
		handleAddViewAfter,
		handleDuplicate,
		handleReorderView,
		handleDuplicateView,
		handleDeleteView,
		handleToggleSkip
	} = useViewNavigation({
		prezillo,
		viewsLength: views.length,
		isReadOnly,
		forceZoomRef
	})

	// Explicit slide navigation (rail, bottom bar picker)
	const handleViewSelect = (id: ViewId) => {
		// When following and user clicks a view, stop following
		if (prezillo.followingClientId) {
			prezillo.unfollowPresenter()
		}
		// Explicit navigation should always zoom to the page
		forceZoomRef.current = true
		prezillo.setActiveViewId(id)
		// Clear template selection when selecting a page
		prezillo.clearTemplateSelection()
	}

	// Calculate template frame positions (right of the views)
	const templateLayoutResult = useTemplateLayout(views, templatesWithUsage)
	const {
		layouts: templateLayouts,
		dividerX,
		viewBounds: templateZoneBounds,
		emptyStatePosition
	} = templateLayoutResult

	// Canvas viewport: scale, bounds calculation, auto-centering effects
	const { canvasScale, viewportBounds, handleCanvasContextReady } = useCanvasViewport({
		prezillo,
		canvasContextRef,
		canvasRef,
		canvasContainerRef,
		templateLayouts,
		forceZoomRef,
		forceZoomTemplateRef
	})

	// Multi-page rendering: get all visible views and their objects
	const visibleViews = useVisibleViews(prezillo.doc, viewportBounds, prezillo.activeViewId)
	const visibleViewIds = React.useMemo(() => visibleViews.map((v) => v.id), [visibleViews])
	const visibleViewObjects = useVisibleViewObjects(prezillo.doc, visibleViewIds)

	// Compute which views are highlighted when a template is selected
	const highlightedViewIds = React.useMemo(() => {
		if (!prezillo.selectedTemplateId) return new Set<ViewId>()
		return new Set(getViewsUsingTemplate(prezillo.doc, prezillo.selectedTemplateId))
	}, [prezillo.selectedTemplateId, prezillo.doc])

	// Render view objects AND template prototype objects (offset to template positions)
	const canvasObjects: CanvasObject[] = React.useMemo(() => {
		// Start with view objects
		const objects: CanvasObject[] = [...visibleViewObjects]
		const seenIds = new Set(objects.map((o) => o.id))

		// Add prototype objects from each template, offset to template position
		for (const template of templatesWithUsage) {
			const layout = templateLayouts.get(template.id)
			if (!layout) continue

			const prototypeObjects = getTemplateObjects(template.id)
			for (const proto of prototypeObjects) {
				// Skip if already in canvasObjects (avoid duplicate keys)
				if (seenIds.has(proto.id)) continue
				seenIds.add(proto.id)

				objects.push({
					...proto,
					// Offset to template frame position on canvas
					x: proto.x + layout.x,
					y: proto.y + layout.y,
					// Track which template this belongs to for click handling and offset conversion
					_templateId: template.id,
					_isPrototype: true
				})
			}
		}

		return objects
	}, [visibleViewObjects, templatesWithUsage, templateLayouts, getTemplateObjects])

	// Image handler for inserting images via MediaPicker
	const imageHandlerRef = React.useRef<{ insertImage: (x: number, y: number) => void } | null>(
		null
	)
	const imageHandler = useImageHandler({
		yDoc: prezillo.yDoc,
		doc: prezillo.doc,
		baseDoc: prezillo.baseDoc,
		templateSelected: !!prezillo.selectedTemplateId,
		edit: prezillo.edit,
		followUp: prezillo.docEditor.followUp,
		enabled: prezillo.activeTool === 'image',
		documentFileId: prezillo.cloudillo.fileId,
		onObjectCreated: (id) => {
			// If we're on a template page, convert to template-relative coords and add to template
			if (prezillo.selectedTemplateId) {
				const layout = templateLayouts.get(prezillo.selectedTemplateId)
				if (layout) {
					// Get current object position and convert to template-relative
					const obj = prezillo.doc.o.get(id)
					if (obj?.xy) {
						const relX = obj.xy[0] - layout.x
						const relY = obj.xy[1] - layout.y
						updateObjectPosition(prezillo.yDoc, prezillo.doc, id, relX, relY)
					}
				}
				addObjectToTemplate(
					prezillo.yDoc,
					prezillo.baseDoc,
					prezillo.selectedTemplateId,
					id
				)
			}
			// selectObject automatically handles template/page selection
			prezillo.selectObject(id)
		},
		onInsertComplete: () => {
			prezillo.setActiveTool(null)
		},
		// Cancelling a crop of the old image would put it on the new one
		onImageReplaced: (id) => setCanvasMode((mode) => (mode?.id === id ? null : mode))
	})
	imageHandlerRef.current = imageHandler

	// Document handler for embedding documents via DocumentPicker
	const documentHandler = useDocumentHandler({
		yDoc: prezillo.yDoc,
		doc: prezillo.doc,
		baseDoc: prezillo.baseDoc,
		templateSelected: !!prezillo.selectedTemplateId,
		edit: prezillo.edit,
		followUp: prezillo.docEditor.followUp,
		enabled: prezillo.activeTool === 'document',
		documentFileId: prezillo.cloudillo.fileId,
		onObjectCreated: (id) => {
			if (prezillo.selectedTemplateId) {
				const layout = templateLayouts.get(prezillo.selectedTemplateId)
				if (layout) {
					const obj = prezillo.doc.o.get(id)
					if (obj?.xy) {
						const relX = obj.xy[0] - layout.x
						const relY = obj.xy[1] - layout.y
						updateObjectPosition(prezillo.yDoc, prezillo.doc, id, relX, relY)
					}
				}
				addObjectToTemplate(
					prezillo.yDoc,
					prezillo.baseDoc,
					prezillo.selectedTemplateId,
					id
				)
			}
			prezillo.selectObject(id)
		},
		onInsertComplete: () => {
			prezillo.setActiveTool(null)
		}
	})

	// Get active view
	const activeView = prezillo.activeViewId ? getView(prezillo.doc, prezillo.activeViewId) : null

	const stepEditing = useStepEditing({ prezillo, canvasObjects, isReadOnly, isPresentationMode })
	const { stepLabel, stepCamera, preview, playStep, endPreview } = stepEditing

	// The strip stays usable above the properties sheet; a full one leaves no room for it
	const sheetHeight = SHEET_HEIGHTS[mobileSnapPoint]
	// Phones: the step whose camera the sheet shows, although nothing is selected
	const [cameraSheetStep, setCameraSheetStep] = React.useState<string | null>(null)
	const cameraSheetOpen =
		isMobile &&
		!!stepCamera &&
		cameraSheetStep === prezillo.activeStepId &&
		prezillo.selectedIds.size === 0

	/** On phones in the sheet, else in the slide's panel, which has them while a step is selected */
	function openCameraOptions() {
		if (!isMobile) {
			if (prezillo.activeViewId) prezillo.selectView(prezillo.activeViewId)
			setIsPanelVisible(true)
			return
		}
		prezillo.clearSelection()
		setCameraSheetStep(prezillo.activeStepId)
		setMobileSnapPoint('half')
	}

	function handleSelectStep(id: string | null) {
		endPreview()
		// Cancel restores into the document of the step the mode was started at
		setCanvasMode(null)
		// No step can be selected along with a template
		prezillo.clearTemplateSelection()
		prezillo.setActiveStepId(id)
	}

	// Media lands at the template frame centre on a template page, else the active view centre
	const templateLayout = prezillo.selectedTemplateId
		? templateLayouts.get(prezillo.selectedTemplateId)
		: undefined
	const insertFrame = templateLayout ?? activeView
	const insertCenter: [number, number] | null = insertFrame
		? [insertFrame.x + insertFrame.width / 2, insertFrame.y + insertFrame.height / 2]
		: null

	// Trigger image insertion when image tool is activated
	React.useEffect(() => {
		if (prezillo.activeTool === 'image' && !imageHandler.isInserting && insertCenter) {
			imageHandler.insertImage(...insertCenter)
		}
	}, [prezillo.activeTool, insertCenter?.[0], insertCenter?.[1], imageHandler])

	// Trigger document insertion when document tool is activated
	React.useEffect(() => {
		if (prezillo.activeTool === 'document' && !documentHandler.isInserting && insertCenter) {
			documentHandler.insertDocument(...insertCenter)
		}
	}, [prezillo.activeTool, insertCenter?.[0], insertCenter?.[1], documentHandler])

	// Last canvas-space pointer position (from SvgCanvas onMove): where a paste lands
	const lastPointerRef = React.useRef<[number, number] | null>(null)
	const handleCanvasMove = React.useCallback((e: ToolEvent) => {
		lastPointerRef.current = [e.x, e.y]
	}, [])

	// Paste: our own payload → on the active slide at the pointer; an image file → upload +
	// image object; a `cl:` embed link → embedded at the insert centre (as quillo/notillo do).
	// Payload and image paste skip template pages (prototypes need template-relative coords).
	const pasteRef = React.useRef({ insertCenter, documentHandler, activeView, prezillo })
	pasteRef.current = { insertCenter, documentHandler, activeView, prezillo }
	React.useEffect(() => {
		const bus = getAppBus()
		const fileId = prezillo.cloudillo.fileId
		if (isReadOnly || bus.embedded || !fileId) return

		const pasteImage = async (file: File, cx: number, cy: number) => {
			// Read at paste time: the token renews while the effect stays mounted
			// The step selected now, even if another one is when the upload ends; if it is
			// deleted meanwhile, `doc` writes to the slide
			const { yDoc, doc, baseDoc, edit, cloudillo, selectObject } = pasteRef.current.prezillo
			try {
				const res = await uploadPastedImage(
					{ ownerTag: cloudillo.ownerTag, token: cloudillo.token, fileId },
					file,
					300
				)
				const { width, height } = res
				const image = {
					type: 'image',
					x: cx - width / 2,
					y: cy - height / 2,
					width,
					height,
					fileId: res.fileId,
					rotation: 0,
					pivotX: 0.5,
					pivotY: 0.5,
					opacity: 1,
					visible: true,
					locked: false,
					hidden: false
				} as PrezilloObject
				const id = edit(() => addObjectOnSlide(yDoc, doc, image))
				if (!id) return
				if (res.fileId.startsWith('@')) {
					registerPendingImageTempId(res.fileId, yDoc, baseDoc, id)
				}
				selectObject(id)
			} catch (err) {
				console.error('[prezillo] image paste failed:', err)
				toast({ variant: 'error', message: t('Could not paste the image') })
			}
		}

		const onPaste = (e: ClipboardEvent) => {
			if (isEditableTarget(e.target)) return
			const { activeView, prezillo: p } = pasteRef.current
			const onSlide = activeView && !p.selectedTemplateId
			// A pointer last seen off the slide (toolbar, another view) is stale for placement
			const inView = (pt: [number, number]) =>
				!!activeView &&
				pt[0] >= activeView.x &&
				pt[0] <= activeView.x + activeView.width &&
				pt[1] >= activeView.y &&
				pt[1] <= activeView.y + activeView.height
			const decoded = decodeCanvasClipboard<PrezilloClipboard>(
				e.clipboardData?.getData('text/plain') ?? '',
				CLIPBOARD_APP
			)
			if (decoded && onSlide) {
				e.preventDefault()
				// Untrusted clipboard text: a malformed source counts as missing (foreign)
				const payload = { ...decoded, source: clipboardSource(decoded.source) }
				// Pasted objects are page-relative; the pointer is in canvas space
				const pointer = lastPointerRef.current
				const at: [number, number] =
					pointer && inView(pointer)
						? [pointer[0] - activeView.x, pointer[1] - activeView.y]
						: [activeView.width / 2, activeView.height / 2]
				const [dx, dy] = canvasPasteOffset(
					isBounds(payload.bounds) ? payload.bounds : undefined,
					at
				)
				const viewId = activeView.id
				const paste = (pl: PrezilloClipboard) => {
					const ids = p.edit(() => pasteClipboard(p.yDoc, p.doc, pl, dx, dy, viewId))
					if (ids?.length) p.selectObjects(ids)
				}
				// From another presentation: its images and embeds must be linked to this one first.
				// One claiming this deck is trusted only for files it already references.
				const known = new Set<unknown>()
				for (const o of p.doc.o.values()) {
					if ('fid' in o && typeof o.fid === 'string') known.add(o.fid)
				}
				void resolveForeignPaste(
					payload,
					fileId,
					clipboardFileRef,
					(ref) => bus.linkDocument(ref, fileId),
					known,
					p.cloudillo.ownerTag
				).then(({ payload: pl, failed }) => {
					if (failed) {
						toast({
							variant: 'error',
							message: t('Some pasted items could not be linked')
						})
					}
					paste(pl)
				})
				return
			}
			const image = clipboardImageFile(e.clipboardData)
			if (image && onSlide) {
				e.preventDefault()
				const pointer = lastPointerRef.current
				const at = pointer && inView(pointer) ? pointer : pasteRef.current.insertCenter
				if (at) void pasteImage(image, ...at)
				return
			}
			const center = pasteRef.current.insertCenter
			if (!center) return
			bus.linkFromPaste(e, fileId)?.then((res) => {
				if (res) pasteRef.current.documentHandler.insertDocument(...center, res)
			})
		}
		document.addEventListener('paste', onPaste)
		return () => document.removeEventListener('paste', onPaste)
	}, [isReadOnly, prezillo.cloudillo.fileId])

	// Auto-expand/collapse mobile panel based on selection
	React.useEffect(() => {
		// Ended by a selection, another step or the removal: it must not come back by itself
		if (!cameraSheetOpen) setCameraSheetStep(null)
		if (!isMobile) return

		if (prezillo.selectedIds.size > 0) {
			// Object selected - expand to peek if not user-collapsed
			if (!userCollapsedRef.current && mobileSnapPoint === 'closed') {
				setMobileSnapPoint('peek')
			}
		} else if (!cameraSheetOpen) {
			// Deselected - collapse and reset user preference
			setMobileSnapPoint('closed')
			userCollapsedRef.current = false
		}
	}, [isMobile, prezillo.selectedIds.size, mobileSnapPoint, cameraSheetOpen])

	// Handle mobile snap point change (from user gesture)
	const handleMobileSnapChange = React.useCallback((snapPoint: BottomSheetSnapPoint) => {
		setMobileSnapPoint(snapPoint)
		// Track if user manually collapsed
		if (snapPoint === 'closed') {
			userCollapsedRef.current = true
			setCameraSheetStep(null)
		}
	}, [])

	const handleBringToFront = (ids: ObjectId[]) =>
		prezillo.edit(() => reorderObjects(prezillo.yDoc, prezillo.doc, ids, 'toFront'))
	const handleBringForward = (ids: ObjectId[]) =>
		prezillo.edit(() => reorderObjects(prezillo.yDoc, prezillo.doc, ids, 'forward'))
	const handleSendBackward = (ids: ObjectId[]) =>
		prezillo.edit(() => reorderObjects(prezillo.yDoc, prezillo.doc, ids, 'backward'))
	const handleSendToBack = (ids: ObjectId[]) =>
		prezillo.edit(() => reorderObjects(prezillo.yDoc, prezillo.doc, ids, 'toBack'))

	// Create spatial objects for snapping (active page only - cross-page snapping would be confusing)
	const snapObjects = React.useMemo<SnapSpatialObject[]>(() => {
		// Use activeViewObjects for snapping (only objects on the active page)
		return activeViewObjects.map((obj) => ({
			id: obj.id,
			bounds: {
				x: obj.x,
				y: obj.y,
				width: obj.width,
				height: obj.height
			},
			rotation: obj.rotation,
			pivotX: obj.pivotX,
			pivotY: obj.pivotY,
			parentId: obj.parentId
		}))
	}, [activeViewObjects])

	// View bounds for snapping
	const viewBounds = React.useMemo(() => {
		if (!activeView) {
			return { x: 0, y: 0, width: 1920, height: 1080 }
		}
		return {
			x: activeView.x,
			y: activeView.y,
			width: activeView.width,
			height: activeView.height
		}
	}, [activeView])

	// Filter table grid objects for snap target generation
	const tableGridObjects = React.useMemo<TableGridObject[]>(() => {
		return activeViewObjects.filter((obj): obj is TableGridObject => obj.type === 'tablegrid')
	}, [activeViewObjects])

	// Generate snap targets from table grid cells (edges + centers)
	const { targets: tableGridSnapTargets } = useTableGridSnaps(tableGridObjects)

	// Initialize snapping hook
	const { snapDrag, snapResize, activeSnaps, activeSnapEdges, allCandidates, clearSnaps } =
		useSnapping({
			objects: snapObjects,
			config: snapConfig,
			viewBounds,
			getParent,
			customTargets: tableGridSnapTargets
		})

	// Use refs to always get latest snap functions (avoids stale closure in drag/resize handlers)
	const snapDragRef = React.useRef(snapDrag)
	snapDragRef.current = snapDrag
	const snapResizeRef = React.useRef(snapResize)
	snapResizeRef.current = snapResize

	// Object drag hook
	const { dragState, setDragState, handleObjectPointerDown } = useObjectDrag({
		prezillo,
		isReadOnly,
		modeActive: !!canvasMode,
		onTemplateLockBlocked: handleTemplateLockBlocked,
		canvasObjects,
		canvasContextRef,
		templateLayouts,
		snapDragRef,
		clearSnaps,
		grabPointRef,
		justFinishedInteractionRef,
		setTempObjectState
	})

	// Reset handle bar drag flag when drag ends
	React.useEffect(() => {
		if (!dragState) {
			isDraggingFromHandleRef.current = false
		}
	}, [dragState])

	// Resize/rotate/pivot interaction hooks
	const {
		storedSelection,
		isResizing,
		handleResizeStart,
		rotationState,
		hookRotateStart,
		pivotState,
		hookPivotDragStart
	} = useInteractionHooks({
		prezillo,
		canvasObjects,
		canvasContextRef,
		canvasScale,
		templateLayouts,
		snapSettings,
		snapResizeRef,
		clearSnaps,
		isReadOnly,
		modeActive: !!canvasMode,
		modeMergeKey: canvasMode?.mergeKey,
		onTemplateLockBlocked: handleTemplateLockBlocked,
		setTempObjectState,
		justFinishedInteractionRef
	})

	// Tool handlers (shape creation via drawing tools)
	const { toolEvent, handleToolStart, handleToolMove, handleToolEnd } = useToolHandlers({
		prezillo,
		templateLayouts,
		isResizing,
		dragState,
		setDragState,
		selectedContainerId,
		selectedSymbolId,
		isReadOnly,
		startTextEdit,
		onLockedLayer: () => {
			toast({
				variant: 'warning',
				message: t('This layer is locked. Unlock it or select another one.')
			})
		}
	})

	// With no tool armed, a press on the svg is empty canvas (objects stopPropagation): mouse and
	// pen start a marquee, touch declines so one-finger pan keeps working
	function handleCanvasToolStart(evt: ToolEvent): undefined | false {
		if (prezillo.activeTool) return handleToolStart(evt)
		if (evt.pointerType === 'touch') return false
		marqueeRef.current = evt
		setMarquee(evt)
	}

	function handleCanvasToolMove(evt: ToolEvent) {
		if (prezillo.activeTool) {
			handleToolMove(evt)
			return
		}
		const band = marqueeRef.current
		if (!band) return
		marqueeRef.current = { ...evt, shiftKey: band.shiftKey }
		setMarquee(marqueeRef.current)
	}

	function handleCanvasToolEnd() {
		if (prezillo.activeTool) {
			handleToolEnd()
			return
		}
		const band = marqueeRef.current
		marqueeRef.current = null
		setMarquee(null)
		// No travel: a click, and handleCanvasClick clears the selection
		if (
			!band ||
			Math.hypot(band.x - band.startX, band.y - band.startY) * canvasScale <= MARQUEE_SLOP_PX
		)
			return
		const rect = boundsFromPoints({ x: band.startX, y: band.startY }, { x: band.x, y: band.y })
		// Active view only; drawn (rotated) bounds
		const hits = getObjectsIntersectingRect(
			activeViewObjects.map((obj) => {
				const p = getRotatedBoundsProjection(obj)
				return {
					id: obj.id,
					bounds: { x: p.left, y: p.top, width: p.width, height: p.height }
				}
			}),
			rect
		)
		prezillo.selectObjects(
			hits.map((hit) => hit.id),
			!!band.shiftKey
		)
		// The click that follows this pointerup must not clear the new selection
		justFinishedInteractionRef.current = true
	}

	// Canvas event handlers (click, keyboard, context menu, delete, document check)
	const {
		handleObjectClick,
		handleObjectDoubleClick,
		handleCanvasClick,
		handleDelete,
		handleCheckDocument,
		handleKeyDown,
		handleObjectContextMenu,
		objectMenu,
		setObjectMenu
	} = useCanvasEventHandlers({
		prezillo,
		canvasObjects,
		viewObjects: activeViewObjects,
		isReadOnly,
		mode: modeControls,
		dialog,
		handleDuplicate,
		toggleTextFormat,
		setEditingTextId,
		startTextEdit,
		onCropImage: enterCropMode,
		setActiveDocumentId,
		justFinishedInteractionRef,
		objectMenuRef,
		onPrevView: handlePrevView,
		onNextView: handleNextView
	})

	// Editor shortcuts on `window` (bubble phase), so they work after a click on an object
	// leaves focus outside the canvas. PresentationMode has its own window listener.
	const keyDownRef = React.useRef(handleKeyDown)
	keyDownRef.current = handleKeyDown
	React.useEffect(() => {
		if (isPresentationMode || isFullscreenFollowing) return
		const onKeyDown = (e: KeyboardEvent) => keyDownRef.current(e)
		window.addEventListener('keydown', onKeyDown)
		return () => window.removeEventListener('keydown', onKeyDown)
	}, [isPresentationMode, isFullscreenFollowing])

	const barCommands: BarCommands = {
		onBringToFront: handleBringToFront,
		onBringForward: handleBringForward,
		onSendBackward: handleSendBackward,
		onSendToBack: handleSendToBack,
		// These two change the selection, so they end a text edit the bar kept open
		onDuplicate: () => {
			setEditingTextId(null)
			handleDuplicate()
		},
		onDelete: () => {
			setEditingTextId(null)
			void handleDelete()
		},
		onOpenPanel: handleOpenPanel
	}

	// F6 moves the focus into the property bar and back to the open text editor or the canvas.
	// Capture phase: the text editor keeps its key events.
	React.useEffect(() => {
		if (!showPropertyBar) return
		const onKeyDown = (e: KeyboardEvent) => {
			if (e.key !== 'F6' || e.ctrlKey || e.metaKey || e.altKey) return
			const from = e.target as Element | null
			let target: HTMLElement | SVGElement | null | undefined
			if (from?.closest?.('.c-floating-bar')) {
				if (editingTextId && quillRef.current) {
					e.preventDefault()
					quillRef.current.focus()
					return
				}
				target = canvasContainerRef.current?.querySelector<SVGElement>(':scope > svg')
			} else if (!from?.closest?.('dialog, [popover], [role="dialog"]')) {
				target = document.querySelector<HTMLElement>(
					'[data-property-bar] > .c-floating-bar > button[tabindex="0"]'
				)
			}
			if (!target) return
			e.preventDefault()
			target.focus({ preventScroll: true })
		}
		window.addEventListener('keydown', onKeyDown, true)
		return () => window.removeEventListener('keydown', onKeyDown, true)
	}, [showPropertyBar, editingTextId, quillRef])

	// The selection, for screen readers (the sr-only status beside the canvas): Tab cycling
	// moves it without moving anything they can see
	const [announcement, setAnnouncement] = React.useState('')
	React.useEffect(() => {
		if (prezillo.selectedIds.size > 1) {
			setAnnouncement(t('{{count}} objects selected', { count: prezillo.selectedIds.size }))
			return
		}
		const [id] = prezillo.selectedIds
		const obj = id ? getObject(prezillo.doc, id) : undefined
		if (!obj) return
		setAnnouncement(
			t('{{name}}, {{w}}×{{h}}, selected', {
				name: objectLabel(t, prezillo.doc, obj),
				w: Math.round(obj.width),
				h: Math.round(obj.height)
			})
		)
	}, [prezillo.selectedIds, prezillo.doc, t])

	// After the effect above, which runs along with it: the new step matters more than the selection
	const hadStepRef = React.useRef(false)
	React.useEffect(() => {
		if (stepLabel || hadStepRef.current) setAnnouncement(stepLabel ?? t('Slide'))
		hadStepRef.current = !!stepLabel
	}, [prezillo.activeStepId, stepLabel, t])

	// Keyboard / screen-reader identity of the canvas svg. SvgCanvas takes no aria props, so they
	// go on its element - once per element, not on every pan frame. role=application lets a
	// screen reader pass Tab and the arrows through to useCanvasEventHandlers.
	const labelledSvgRef = React.useRef<Element | null>(null)
	const handleCanvasContextReadyA11y = React.useCallback(
		(context: Parameters<typeof handleCanvasContextReady>[0]) => {
			handleCanvasContextReady(context)
			const svg = context.svg
			if (svg && labelledSvgRef.current !== svg) {
				labelledSvgRef.current = svg
				svg.setAttribute('role', 'application')
				svg.setAttribute('aria-roledescription', t('canvas'))
				svg.setAttribute('aria-label', t('Slide canvas'))
			}
		},
		[handleCanvasContextReady, t]
	)

	// Ctrl+C / Ctrl+X put the selection on the system clipboard as a prezillo payload. Its own
	// effect, because copy must work read-only, where the paste effect bails. Cut deletes through
	// handleDelete, so prototypes get the same confirmation as the Delete key.
	const deleteRef = React.useRef(handleDelete)
	deleteRef.current = handleDelete
	React.useEffect(() => {
		const { doc, baseDoc, selectedIds } = prezillo
		if (!doc || !selectedIds.size || isPresentationMode) return
		const ids = Array.from(selectedIds)
		const onCopy = (e: ClipboardEvent) => {
			const cut = e.type === 'cut'
			if ((cut && (isReadOnly || modeKey)) || isEditableTarget(e.target) || !e.clipboardData)
				return
			// A real text selection elsewhere on the page copies as text, as usual
			const sel = document.getSelection()
			if (sel && !sel.isCollapsed) return
			const payload = collectClipboard(doc, ids, baseDoc)
			if (!payload) return
			const { fileId, ownerTag } = pasteRef.current.prezillo.cloudillo
			if (fileId) payload.source = { fileId, ownerTag }
			e.clipboardData.setData('text/plain', encodeCanvasClipboard(CLIPBOARD_APP, payload))
			e.preventDefault()
			if (cut) void deleteRef.current()
		}
		document.addEventListener('copy', onCopy)
		document.addEventListener('cut', onCopy)
		return () => {
			document.removeEventListener('copy', onCopy)
			document.removeEventListener('cut', onCopy)
		}
	}, [
		prezillo.doc,
		prezillo.baseDoc,
		prezillo.selectedIds,
		isReadOnly,
		modeKey,
		isPresentationMode
	])

	// Bigger handles with a 44px hit area on touch screens
	const [coarsePointer] = React.useState(
		() =>
			typeof window.matchMedia === 'function' &&
			window.matchMedia('(pointer: coarse)').matches
	)

	const textFitRev = useTextFitRev(prezillo.doc)

	// Get selection bounds (use tempObjectState for immediate visual feedback during drag/resize)
	const selectionBounds = React.useMemo(() => {
		if (prezillo.selectedIds.size === 0) return null

		let minX = Infinity,
			minY = Infinity
		let maxX = -Infinity,
			maxY = -Infinity

		prezillo.selectedIds.forEach((id) => {
			// Use temp state if available for this object
			if (tempObjectState && tempObjectState.objectId === id) {
				minX = Math.min(minX, tempObjectState.x)
				minY = Math.min(minY, tempObjectState.y)
				maxX = Math.max(maxX, tempObjectState.x + tempObjectState.width)
				maxY = Math.max(maxY, tempObjectState.y + tempObjectState.height)
			} else {
				const bounds = getAbsoluteBounds(prezillo.doc, id)
				if (bounds) {
					// Check if this is a prototype object on a template frame
					const canvasObj = canvasObjects.find((o) => o.id === id)
					let offsetX = 0
					let offsetY = 0
					if (canvasObj?._isPrototype && canvasObj._templateId) {
						const layout = templateLayouts.get(canvasObj._templateId)
						if (layout) {
							offsetX = layout.x
							offsetY = layout.y
						}
					}

					minX = Math.min(minX, bounds.x + offsetX)
					minY = Math.min(minY, bounds.y + offsetY)
					maxX = Math.max(maxX, bounds.x + bounds.width + offsetX)
					maxY = Math.max(maxY, bounds.y + bounds.height + offsetY)
				}
			}
		})

		if (minX === Infinity) return null

		return {
			x: minX,
			y: minY,
			width: maxX - minX,
			height: maxY - minY
		}
	}, [
		prezillo.selectedIds,
		prezillo.doc.o,
		canvasObjects,
		tempObjectState,
		templateLayouts,
		textFitRev
	])

	// Canvas rect in the window, read after each commit: the slides rail and the toolbar move it
	const [canvasRect, setCanvasRect] = React.useState({ x: 0, y: 0, width: 0, height: 0 })
	React.useLayoutEffect(() => {
		const rect = canvasContainerRef.current
			?.querySelector(':scope > svg')
			?.getBoundingClientRect()
		if (
			rect &&
			(rect.left !== canvasRect.x ||
				rect.top !== canvasRect.y ||
				rect.width !== canvasRect.width ||
				rect.height !== canvasRect.height)
		) {
			setCanvasRect({ x: rect.left, y: rect.top, width: rect.width, height: rect.height })
		}
	})

	const isInteracting =
		!!tempObjectState ||
		!!handlePreview ||
		!!dragState ||
		isResizing ||
		rotationState.isRotating ||
		pivotState.isDragging

	// `selectionBounds` in window pixels, for the property bar; null hides the bar
	const screenSelectionBounds = React.useMemo(() => {
		const ctx = canvasContextRef.current
		if (!ctx || !selectionBounds || isInteracting) return null
		const [x, y] = ctx.translateFrom(selectionBounds.x, selectionBounds.y)
		return {
			x: x + canvasRect.x,
			y: y + canvasRect.y,
			width: selectionBounds.width * ctx.scale,
			height: selectionBounds.height * ctx.scale
		}
		// viewportBounds is a dependency on purpose: it changes with the canvas transform
	}, [selectionBounds, isInteracting, canvasRect, viewportBounds])

	// Not memoised, nor are the two below: `doc.o` and `doc.c` keep their identity when the object,
	// its template or a lock changes
	const [selectedId] = prezillo.selectedIds
	const selectedObject =
		prezillo.selectedIds.size === 1 ? getObject(prezillo.doc, selectedId) : undefined
	// Rotation and pivot (for single selection only), with the ones inherited from the template
	const selectedObjectTransform = selectedObject
		? {
				id: selectedObject.id,
				rotation: tempObjectState?.rotation ?? selectedObject.rotation,
				pivotX: tempObjectState?.pivotX ?? selectedObject.pivotX,
				pivotY: tempObjectState?.pivotY ?? selectedObject.pivotY
			}
		: null
	const selectionLocked =
		selectedObjectTransform !== null && isLocked(prezillo.doc, selectedObjectTransform.id)
	// For the panels and the bar, which hide their entries to a mode without `onEnterMode`
	const canvasModeProps: CanvasModeProps = {
		// The mode that a step allows too; `stepActive` blocks the others
		onEnterMode:
			selectedObject && canEnterMode(selectedObject.id, 'gradient') ? onEnterMode : undefined,
		canvasMode,
		stepActive: prezillo.activeStepId !== null
	}

	// The object whose endpoint or corner radius handles show. The endpoints stand in for the
	// selection box, so they stay during a move; the corner radius is secondary.
	const handlesEnabled =
		!isReadOnly && !selectionLocked && !canvasMode && !!selectionBounds && !!storedSelection
	const lineWithHandles =
		handlesEnabled && selectedObject?.type === 'line' ? selectedObject : null
	const rectWithHandle =
		handlesEnabled &&
		selectedObject?.type === 'rect' &&
		(!isInteracting || !!handlePreview) &&
		Math.min(selectionBounds.width, selectionBounds.height) * canvasScale >=
			MIN_SECONDARY_HANDLE_SIZE
			? selectedObject
			: null
	// An endpoint changes all of these; the rotation only if there is one, as it gets 0
	const lineLockedGroup =
		lineWithHandles &&
		(['position', 'size', 'rotation'] as const).find(
			(group) =>
				(group !== 'rotation' || lineWithHandles.rotation !== 0) &&
				isPropertyGroupLocked(prezillo.doc, lineWithHandles.id, group)
		)

	function handleLineDragEnd(line: LineObject, geometry: LineGeometry | null) {
		setHandlePreview(null)
		// The click that ends the gesture must not clear the selection
		justFinishedInteractionRef.current = true
		// A peer can lock it during the drag
		if (!geometry || !storedSelection || isLocked(prezillo.doc, line.id)) return
		const updates: Partial<LineObject> = {
			...geometry,
			...toStoredPosition(geometry, storedSelection),
			// Only if needed: on an instance even 0 is stored, as an override
			...(line.rotation !== 0 && { rotation: 0 })
		}
		prezillo.edit(() => updateObject(prezillo.yDoc, prezillo.doc, line.id, updates))
	}

	function handleRadiusDragEnd(id: ObjectId, cornerRadius: number | null) {
		setHandlePreview(null)
		justFinishedInteractionRef.current = true
		if (cornerRadius === null || isLocked(prezillo.doc, id)) return
		prezillo.edit(() => {
			unlockIfLocked(prezillo.yDoc, prezillo.doc, id, 'cornerRadius')
			updateObject(prezillo.yDoc, prezillo.doc, id, { cornerRadius })
		})
	}

	/** A click on a handle clears no selection, but uses up the flag of its drag */
	function handleHandleClick(e: React.MouseEvent) {
		e.stopPropagation()
		justFinishedInteractionRef.current = false
	}

	const modeGradient =
		canvasMode?.kind === 'gradient' ? ownGradient(prezillo.doc, canvasMode.id) : undefined

	function handleGradientDragEnd(mode: CanvasMode, geometry: GradientGeometry | null) {
		setHandlePreview(null)
		justFinishedInteractionRef.current = true
		// The mode can end during the drag, e.g. with Esc
		if (!geometry || canvasModeRef.current?.mergeKey !== mode.mergeKey) return
		// Read again: the picker may have written since the press
		const gradient = ownGradient(prezillo.doc, mode.id)
		if (!gradient || isLocked(prezillo.doc, mode.id)) return
		prezillo.edit(
			() => writeGradient(prezillo.yDoc, prezillo.doc, mode.id, { ...gradient, ...geometry }),
			mode.mergeKey
		)
	}

	const modeImage =
		canvasMode?.kind === 'crop' && selectedObject?.type === 'image' ? selectedObject : null
	const cropLockedGroup =
		modeImage &&
		(['position', 'size'] as const).find((group) =>
			isPropertyGroupLocked(prezillo.doc, modeImage.id, group)
		)

	function handleCropDragEnd(mode: CanvasMode, change: CropChange | null) {
		setHandlePreview(null)
		justFinishedInteractionRef.current = true
		if (change) commitCrop(mode, change)
	}

	function commitCrop(mode: CanvasMode, change: CropChange) {
		// The mode can end during a drag, e.g. with Esc
		if (canvasModeRef.current?.mergeKey !== mode.mergeKey) return
		if (!storedSelection || isLocked(prezillo.doc, mode.id)) return
		const { crop, bounds } = change
		const updates: Partial<ImageObject> = {
			crop,
			// Only if an edge moved: on an instance they are stored as overrides
			...(bounds && {
				...toStoredPosition(bounds, storedSelection),
				width: bounds.width,
				height: bounds.height
			})
		}
		prezillo.edit(
			() => updateObject(prezillo.yDoc, prezillo.doc, mode.id, updates),
			mode.mergeKey
		)
	}

	// The wire `viewIndex` counts every slide; map the presenter's slide by id instead
	const followedIndex = followedPresenter
		? presentedViews.findIndex((v) => v.id === followedPresenter.viewId)
		: -1

	const { entries: presenceEntries } = useDocPresence(prezillo.awareness)
	const viewOccupants = React.useMemo(
		() => splitViewOccupants(presenceEntries),
		[presenceEntries]
	)

	// Render mode: usePrezilloDocument answers the host's render requests; nothing to show
	if (getAppBus().embedMode === 'render') return null

	// The show plays the steps itself, from the real document
	const presented = { ...prezillo, doc: prezillo.baseDoc }
	// Embedded view: show the referenced slide as presented, not the editor canvas.
	// Interact + write keeps the editor for in-place editing ("Allow editing").
	// Nothing to show when every slide is skipped (Present is disabled then;
	// only a launch-mode auto-start gets here)
	const presentation = isPresentationMode && presentedViews.length > 0 && (
		<PresentationMode
			prezillo={presented}
			views={presentedViews}
			initialViewId={prezillo.activeViewId}
			onExit={stopPresenting}
			fullscreen={presentationFullscreen}
			withNotes={presentationWithNotes}
			presenterWindow={presenterWindow}
			castSend={castSend}
			ownerTag={prezillo.cloudillo.ownerTag}
			token={prezillo.cloudillo.token}
			sourceFileId={prezillo.cloudillo.fileId}
			onViewChange={(_viewIndex, viewId, at, done) => {
				prezillo.setActiveViewId(viewId)
				prezillo.setPresentingStep(at, done)
			}}
		/>
	)

	// From useViews: getView lacks the template-inherited background
	const previewSlide =
		!isPresentationMode && !isFullscreenFollowing && preview
			? views.find((v) => v.id === prezillo.activeViewId)
			: undefined
	// In pixels of the canvas; a pan or zoom re-renders through `viewportBounds`
	const canvasContext = canvasContextRef.current
	const previewOrigin =
		previewSlide && canvasContext?.translateFrom(previewSlide.x, previewSlide.y)
	const previewRect = previewSlide &&
		canvasContext &&
		previewOrigin && {
			x: previewOrigin[0],
			y: previewOrigin[1],
			width: previewSlide.width * canvasContext.scale,
			height: previewSlide.height * canvasContext.scale
		}

	const bus = getAppBus()
	if (bus.embedded && !bus.pickView && !(embedLayout?.interactive && !isReadOnly)) {
		if (presentation) return presentation
		// From useViews: getView lacks the template-inherited background
		const slide = views.find((v) => v.id === prezillo.activeViewId)
		return (
			<div className="c-presentation-container windowed embed">
				{slide && (
					<PresentationSlide
						view={slide}
						doc={prezillo.baseDoc}
						isVisible
						ownerTag={prezillo.cloudillo.ownerTag}
						token={prezillo.cloudillo.token}
						sourceFileId={prezillo.cloudillo.fileId}
						canWrite={!isReadOnly}
					/>
				)}
				{slide && embedLayout?.interactive && presentedViews.length > 0 && (
					<div className="c-embed-present">
						<Button icon={<IcPlay />} onClick={() => startPresenting(false)}>
							{t('Present')}
						</Button>
						{document.fullscreenEnabled && (
							<Button
								icon={<IcFullscreen />}
								aria-label={t('Present fullscreen')}
								// requestFullscreen needs the click's user activation
								immediate
								onClick={() => startPresenting(true)}
							/>
						)}
					</div>
				)}
			</div>
		)
	}

	const loadError = prezillo.cloudillo.error
	if (loadError) {
		return <CloseCodeError code={loadError.code} />
	}
	if (!prezillo.cloudillo.synced) return <LoadingSpinner />

	return (
		<EditProvider value={prezillo.edit}>
			{/* Outside the read-only guard below: a viewer still needs the
			    document's name, the roster, and export. */}
			<AppDocBar awareness={prezillo.awareness} provider={prezillo.provider}>
				<DocBarMenu>
					<MenuItem
						icon={<IcExport />}
						label={t('Export to JSON')}
						onClick={handleExportJSON}
					/>
					<MenuItem
						icon={<IcPdf />}
						label={t('Export to PDF')}
						disabled={isExportingPDF}
						onClick={handleExportPDF}
					/>
					<MenuItem
						icon={<IcPptx />}
						label={t('Export to PowerPoint')}
						disabled={isExportingPPTX}
						onClick={handleExportPPTX}
					/>
					<MenuDivider />
					<MenuItem
						icon={<IcShare />}
						label={t('Share for presenting')}
						onClick={handleSharePresent}
					/>
					<MenuItem
						icon={<IcAudience />}
						label={t('Share for following')}
						onClick={handleShareFollow}
					/>
					<MenuItem
						icon={<IcCopyLink />}
						label={t('Copy embed link to this slide')}
						disabled={!prezillo.activeViewId}
						onClick={() => {
							const resId = getAppBus().resId
							if (resId && prezillo.activeViewId) {
								copyEmbedLink(docRef('prezillo', resId, prezillo.activeViewId))
							}
						}}
					/>
					{/* Editor-only tools. The toolbar that would otherwise gate them is
					    unmounted for viewers, so they are gated here. */}
					{!isReadOnly && (
						<>
							<MenuDivider />
							<MenuItem
								icon={<IcDebug />}
								label={t('Snap Debug Mode')}
								shortcut={snapSettings.settings.snapDebug ? '✓' : undefined}
								onClick={snapSettings.toggleSnapDebug}
							/>
							<MenuItem
								icon={<IcRepair />}
								label={t('Check Document...')}
								onClick={handleCheckDocument}
							/>
						</>
					)}
					<MenuDivider />
					<MenuHeader>Prezillo v{__APP_VERSION__}</MenuHeader>
				</DocBarMenu>
			</AppDocBar>

			{!isReadOnly && (
				<Toolbar
					doc={prezillo.doc}
					yDoc={prezillo.yDoc}
					tool={prezillo.activeTool}
					setTool={(tool) => {
						prezillo.clearSelection()
						prezillo.setActiveTool(tool)
					}}
					canUndo={prezillo.canUndo}
					canRedo={prezillo.canRedo}
					cmds={{
						onUndo: prezillo.undo,
						onRedo: prezillo.redo
					}}
					snap={snapSettings}
					isPanelVisible={isPanelVisible}
					onTogglePanel={() => setIsPanelVisible((v) => !v)}
					selectedSymbolId={selectedSymbolId}
					onSelectSymbol={setSelectedSymbolId}
				/>
			)}

			<div className="c-hbox flex-fill" style={{ overflow: 'hidden' }}>
				{!isMobile && railOpen && (
					<SlidesRail
						id={railId}
						doc={prezillo.baseDoc}
						views={views}
						activeViewId={prezillo.selectedTemplateId ? null : prezillo.activeViewId}
						templates={templatesWithUsage}
						ownerTag={prezillo.cloudillo.ownerTag}
						token={prezillo.cloudillo.token}
						onSelect={handleViewSelect}
						readOnly={isReadOnly}
						onMoveView={handleReorderView}
						onAddAfter={handleAddViewAfter}
						onDuplicate={handleDuplicateView}
						onDelete={handleDeleteView}
						onToggleSkip={handleToggleSkip}
						viewOccupants={viewOccupants}
					/>
				)}
				<div className="sr-only" role="status" aria-live="polite">
					{announcement}
				</div>
				<div
					ref={canvasContainerRef}
					className="c-panel flex-fill prezillo-canvas"
					onPointerDownCapture={() => {
						// A press moves no focus: Delete would still delete the step or slide
						const focused = document.activeElement
						if (
							focused instanceof HTMLElement &&
							focused.closest('.c-step-strip, .c-step-timeline, .c-slides-rail')
						)
							focused.blur()
					}}
					onClick={handleCanvasClick}
					onContextMenu={handleObjectContextMenu}
					style={{ minWidth: 0 }}
				>
					<SvgCanvas
						ref={canvasRef}
						className="w-100 h-100"
						tabIndex={0}
						spacePan={!isPresentationMode && !isFullscreenFollowing}
						onToolStart={handleCanvasToolStart}
						onToolMove={handleCanvasToolMove}
						onToolEnd={handleCanvasToolEnd}
						onMove={handleCanvasMove}
						onContextReady={handleCanvasContextReadyA11y}
						fixed={
							<>
								<FixedSnapGuides
									activeSnaps={activeSnaps}
									activeSnapEdges={activeSnapEdges}
									allCandidates={
										snapConfig.debug.enabled ? allCandidates : undefined
									}
									config={snapConfig.guides}
									debugConfig={snapConfig.debug}
									viewBounds={viewBounds}
									draggedBounds={
										tempObjectState
											? {
													x: tempObjectState.x,
													y: tempObjectState.y,
													width: tempObjectState.width,
													height: tempObjectState.height,
													rotation: 0
												}
											: undefined
									}
								/>
								{marquee && <FixedMarquee band={marquee} />}
								{/* Below the handles of the selection, which win where they overlap */}
								<StepCanvasLayer
									prezillo={prezillo}
									view={activeView}
									stepEditing={stepEditing}
									temp={tempObjectState}
									selected={selectedObjectTransform}
									selectionBounds={selectionBounds}
									selectedIds={prezillo.selectedIds}
									badgesInteractive={!canvasMode && !prezillo.activeTool}
									cameraEditable={
										!isReadOnly && !canvasMode && !prezillo.activeTool
									}
									motionEnabled={
										// Bent with a mouse only, like the bars of the timing
										!isMobile &&
										handlesEnabled &&
										!handlePreview &&
										!prezillo.activeTool
									}
									coarsePointer={coarsePointer}
									onHandleDragEnd={() => {
										justFinishedInteractionRef.current = true
									}}
									onHandleClick={handleHandleClick}
									onSelectObject={handleObjectClick}
								/>
								{/* Selection box - fixed layer for constant screen size */}
								{selectionBounds && !lineWithHandles && !modeImage && (
									<FixedSelectionBox
										canvasBounds={selectionBounds}
										rotation={selectedObjectTransform?.rotation ?? 0}
										pivotX={selectedObjectTransform?.pivotX ?? 0.5}
										pivotY={selectedObjectTransform?.pivotY ?? 0.5}
										onResizeStart={handleResizeStart}
										showHandles={
											!selectionLocked &&
											!canvasMode &&
											selectedObject?.type !== 'line'
										}
										handleSize={coarsePointer ? 12 : 8}
										handleHitSize={coarsePointer ? 44 : undefined}
									/>
								)}
								{/* Rotation handle and pivot marker - fixed layer for constant screen size */}
								{!isReadOnly &&
									!selectionLocked &&
									!canvasMode &&
									selectionBounds &&
									selectedObjectTransform && (
										<>
											{selectedObject?.type !== 'line' && (
												<FixedRotationHandle
													canvasBounds={selectionBounds}
													rotation={selectedObjectTransform.rotation}
													pivotX={selectedObjectTransform.pivotX}
													pivotY={selectedObjectTransform.pivotY}
													onRotateStart={hookRotateStart}
													onDoubleClick={() =>
														onEnterMode(
															'pivot',
															selectedObjectTransform.id
														)
													}
													onSnapClick={(angle) => {
														prezillo.edit(() =>
															updateObjectRotation(
																prezillo.yDoc,
																prezillo.doc,
																selectedObjectTransform.id,
																angle
															)
														)
													}}
													isRotating={rotationState.isRotating}
													isSnapActive={rotationState.isInSnapZone}
												/>
											)}
											{!handlePreview && (
												<FixedPivotMarker
													canvasBounds={selectionBounds}
													pivotX={selectedObjectTransform.pivotX}
													pivotY={selectedObjectTransform.pivotY}
												/>
											)}
										</>
									)}
								<g onClick={handleHandleClick}>
									{lineWithHandles && selectionBounds && (
										<LineEndpointHandles
											key={lineWithHandles.id}
											line={lineWithHandles}
											canvasBounds={selectionBounds}
											coarsePointer={coarsePointer}
											onBlockedDrag={
												lineLockedGroup
													? () => {
															justFinishedInteractionRef.current = true
															handleTemplateLockBlocked(
																lineWithHandles.id,
																lineLockedGroup
															)
														}
													: undefined
											}
											onDrag={(geometry) =>
												setHandlePreview({
													objectId: lineWithHandles.id,
													changes: { ...geometry, rotation: 0 }
												})
											}
											onDragEnd={(geometry) =>
												handleLineDragEnd(lineWithHandles, geometry)
											}
										/>
									)}
									{rectWithHandle &&
										selectionBounds &&
										selectedObjectTransform && (
											<CornerRadiusHandle
												key={rectWithHandle.id}
												canvasBounds={selectionBounds}
												rotation={selectedObjectTransform.rotation}
												pivotX={selectedObjectTransform.pivotX}
												pivotY={selectedObjectTransform.pivotY}
												radius={
													(Array.isArray(rectWithHandle.cornerRadius)
														? rectWithHandle.cornerRadius[0]
														: rectWithHandle.cornerRadius) ?? 0
												}
												coarsePointer={coarsePointer}
												onDrag={(cornerRadius) =>
													setHandlePreview({
														objectId: rectWithHandle.id,
														changes: { cornerRadius }
													})
												}
												onDragEnd={(cornerRadius) =>
													handleRadiusDragEnd(
														rectWithHandle.id,
														cornerRadius
													)
												}
											/>
										)}
									{canvasMode &&
										modeGradient &&
										selectionBounds &&
										selectedObjectTransform && (
											<GradientHandle
												key={canvasMode.id}
												canvasBounds={selectionBounds}
												rotation={selectedObjectTransform.rotation}
												pivotX={selectedObjectTransform.pivotX}
												pivotY={selectedObjectTransform.pivotY}
												gradient={modeGradient}
												coarsePointer={coarsePointer}
												onDrag={(gradient) =>
													setHandlePreview({
														objectId: canvasMode.id,
														gradient
													})
												}
												onDragEnd={(gradient) =>
													handleGradientDragEnd(canvasMode, gradient)
												}
											/>
										)}
									{canvasMode &&
										modeImage &&
										selectionBounds &&
										selectedObjectTransform && (
											<CropHandles
												key={canvasMode.id}
												canvasBounds={selectionBounds}
												rotation={selectedObjectTransform.rotation}
												pivotX={selectedObjectTransform.pivotX}
												pivotY={selectedObjectTransform.pivotY}
												image={modeImage}
												ownerTag={prezillo.cloudillo.ownerTag}
												token={prezillo.cloudillo.token}
												coarsePointer={coarsePointer}
												onBlockedResize={
													cropLockedGroup
														? () => {
																justFinishedInteractionRef.current = true
																handleTemplateLockBlocked(
																	modeImage.id,
																	cropLockedGroup
																)
															}
														: undefined
												}
												onDrag={(crop) =>
													setHandlePreview({
														objectId: canvasMode.id,
														crop
													})
												}
												onDragEnd={(change) =>
													handleCropDragEnd(canvasMode, change)
												}
												onKeyChange={(change) =>
													commitCrop(canvasMode, change)
												}
											/>
										)}
								</g>
								{/* The pivot can only be dragged in its mode */}
								{canvasMode?.kind === 'pivot' &&
									selectionBounds &&
									selectedObjectTransform && (
										<FixedPivotHandle
											canvasBounds={selectionBounds}
											canvasOriginalBounds={
												storedSelection?.bounds ?? undefined
											}
											initialPivot={
												storedSelection
													? {
															x: storedSelection.pivotX,
															y: storedSelection.pivotY
														}
													: undefined
											}
											rotation={selectedObjectTransform.rotation}
											pivotX={selectedObjectTransform.pivotX}
											pivotY={selectedObjectTransform.pivotY}
											onPivotDragStart={(e) => {
												// Not a marquee too: that would change the selection
												// and so end the mode
												e.stopPropagation()
												e.preventDefault()
												// Set flag immediately to prevent canvas click from clearing selection
												justFinishedInteractionRef.current = true
												hookPivotDragStart(e)
											}}
											isDragging={pivotState.isDragging}
											snapEnabled={snapSettings.settings.snapToObjects}
											snappedPoint={pivotState.snappedPoint}
										/>
									)}
								{/* Text edit handle - fixed layer for constant screen size during drag */}
								{editingTextId &&
									(() => {
										const editingObject = canvasObjects.find(
											(o) => o.id === editingTextId
										)
										if (editingObject?.type !== 'text') return null
										// Use temp bounds during drag for visual feedback
										const editTempBounds =
											tempObjectState?.objectId === editingTextId
												? tempObjectState
												: undefined
										return (
											<FixedTextEditHandle
												canvasBounds={{
													x: editTempBounds?.x ?? editingObject.x,
													y: editTempBounds?.y ?? editingObject.y,
													width:
														editTempBounds?.width ??
														editingObject.width,
													height:
														editTempBounds?.height ??
														editingObject.height
												}}
												rotation={editingObject.rotation}
												onDragStart={(e, grabPoint) => {
													// Set flag to prevent blur from closing editor
													isDraggingFromHandleRef.current = true
													handleObjectPointerDown(e, editingTextId, {
														grabPointOverride: grabPoint,
														forceStartDrag: true
													})
												}}
											/>
										)
									})()}
							</>
						}
					>
						{/* Template zone: either empty state or template frames + divider */}
						{templatesWithUsage.length === 0 ? (
							/* Empty state when no templates */
							emptyStatePosition && (
								<TemplateZoneEmptyState
									x={emptyStatePosition.x}
									y={emptyStatePosition.y}
									width={emptyStatePosition.width}
									readOnly={isReadOnly}
									onCreateTemplate={() => {
										// Create a default template
										if (!isReadOnly) {
											const templateId = prezillo.edit(() =>
												createTemplate(prezillo.yDoc, prezillo.baseDoc, {
													name: `${t('Template')} 1`,
													width: 1920,
													height: 1080,
													backgroundColor: '#ffffff'
												})
											)
											if (templateId) prezillo.selectTemplate(templateId)
										}
									}}
								/>
							)
						) : (
							/* Template frames (full-size, above views) */
							<>
								{templatesWithUsage.map((template) => {
									const layout = templateLayouts.get(template.id)
									if (!layout) return null
									return (
										<TemplateFrame
											key={template.id}
											template={template}
											layout={layout}
											isSelected={prezillo.selectedTemplateId === template.id}
											isEditing={false}
											onClick={(e) => {
												e.stopPropagation()
												prezillo.selectTemplate(template.id)
											}}
											onDoubleClick={(e) => {
												// Double-click just selects the template
												e.stopPropagation()
												prezillo.selectTemplate(template.id)
											}}
											readOnly={isReadOnly}
										/>
									)
								})}

								{/* Zone divider between templates and views */}
								{dividerX !== null && templateZoneBounds && (
									<ZoneDivider
										x={dividerX}
										topY={templateZoneBounds.top}
										bottomY={templateZoneBounds.bottom}
									/>
								)}
							</>
						)}

						{/* Render all views as frames */}
						{views.map((view) => (
							<ViewFrame
								key={view.id}
								view={view}
								isActive={view.id === prezillo.activeViewId}
								isSelected={
									prezillo.isViewFocused && view.id === prezillo.activeViewId
								}
								isHighlightedByTemplate={highlightedViewIds.has(view.id)}
								atStep={!!stepLabel && view.id === prezillo.activeViewId}
								onClick={() => prezillo.selectView(view.id)}
							/>
						))}

						{/* Template guides for current view */}
						{activeView && templateGuides.hasTemplateGuides && (
							<TemplateGuideRenderer
								view={activeView}
								guides={templateGuides.guides}
								visible={templateGuides.visible}
							/>
						)}

						{/* Render objects (view objects or template prototypes) */}
						{canvasObjects.map((object) => {
							const storedObj = prezillo.doc.o.get(object.id)
							const style = storedObj
								? resolveShapeStyle(prezillo.doc, storedObj)
								: {
										fill: '#cccccc',
										stroke: '#999999',
										strokeWidth: 1,
										fillOpacity: 1,
										strokeOpacity: 1,
										strokeDasharray: '',
										strokeLinecap: 'butt' as const,
										strokeLinejoin: 'miter' as const
									}
							const textStyle = storedObj
								? resolveTextStyle(prezillo.doc, storedObj)
								: {
										fontFamily: 'system-ui, sans-serif',
										fontSize: 16,
										fontWeight: 'normal' as const,
										fontItalic: false,
										textDecoration: 'none' as const,
										fill: '#333333',
										textAlign: 'left' as const,
										verticalAlign: 'top' as const,
										lineHeight: 1.2,
										letterSpacing: 0
									}

							// Pass temp bounds if this object is being dragged/resized
							// Also check if this object is a stacked object being dragged with the primary
							const objectTempBounds =
								tempObjectState?.objectId === object.id
									? tempObjectState
									: tempObjectState?.stackedObjects?.find(
											(so) => so.objectId === object.id
										)

							// If this object is being text-edited, render the overlay instead
							if (editingTextId === object.id) {
								if (!editingText) {
									// Its entry is gone, e.g. a peer deleted the object
									setEditingTextId(null)
									return null
								}

								// Apply temp bounds during drag for visual feedback
								const editObject = objectTempBounds
									? {
											...object,
											x: objectTempBounds.x,
											y: objectTempBounds.y,
											width: objectTempBounds.width,
											height: objectTempBounds.height
										}
									: object

								// Build rotation transform for the editor
								const editRotation = editObject.rotation ?? 0
								const editPivotX = editObject.pivotX ?? 0.5
								const editPivotY = editObject.pivotY ?? 0.5
								const editCX = editObject.x + editObject.width * editPivotX
								const editCY = editObject.y + editObject.height * editPivotY
								const editRotationTransform =
									editRotation !== 0
										? `rotate(${editRotation}, ${editCX}, ${editCY})`
										: undefined

								// Build bullet icon URL for custom list markers
								const editBulletIconUrl = buildBulletIconUrl(textStyle.listBullet)

								return (
									<RichTextEditor
										key={object.id}
										x={editObject.x}
										y={editObject.y}
										width={editObject.width}
										height={editObject.height}
										yText={editingText}
										placeholder={editingHint}
										baseStyle={textStyle}
										bulletIconUrl={editBulletIconUrl}
										onSave={handleTextEditSaveWithFlag}
										onUndo={() => undoWhileEditing('undo')}
										onRedo={() => undoWhileEditing('redo')}
										quillRef={quillRef}
										onDragStart={(
											e: React.PointerEvent,
											options?: {
												grabPointOverride?: { x: number; y: number }
												forceStartDrag?: boolean
											}
										) => handleObjectPointerDown(e, object.id, options)}
										shouldIgnoreBlur={() =>
											isDraggingFromHandleRef.current ||
											isPanelClickRef.current
										}
										onSetDragFlag={() => {
											isDraggingFromHandleRef.current = true
										}}
										rotationTransform={editRotationTransform}
									/>
								)
							}

							// The gradient handle previews in the style. Not after the end of its mode,
							// which a drag can outlast.
							const displayStyle =
								modeGradient &&
								handlePreview?.gradient &&
								handlePreview.objectId === object.id
									? {
											...style,
											fillGradient: {
												...modeGradient,
												...handlePreview.gradient
											}
										}
									: style

							// Like the gradient, not after the end of the mode
							const cropPreview =
								modeImage && handlePreview?.objectId === object.id
									? handlePreview.crop
									: undefined

							// Apply the preview of its corner radius, endpoint or crop handle
							const displayObject =
								handlePreview?.objectId === object.id
									? ({
											...object,
											...handlePreview.changes,
											...(cropPreview && {
												...cropPreview.bounds,
												crop: cropPreview.crop
											})
										} as typeof object)
									: object

							// Apply text style preview (lineHeight) if this object is being scrubbed
							const displayTextStyle =
								propertyPreview?.objectId === object.id &&
								propertyPreview.lineHeight !== undefined
									? {
											...textStyle,
											lineHeight: propertyPreview.lineHeight
										}
									: textStyle

							// Only show hover when nothing is selected
							const hasSelection = prezillo.selectedIds.size > 0
							const isThisHovered = hoveredObjectId === object.id

							return (
								<ObjectShape
									key={object.id}
									object={displayObject}
									doc={prezillo.doc}
									style={displayStyle}
									textStyle={displayTextStyle}
									isSelected={prezillo.isSelected(object.id)}
									isHovered={!hasSelection && isThisHovered}
									isStackedHighlight={prezillo.stackedHighlightIds.has(
										object.id as ObjectId
									)}
									onClick={(e) => handleObjectClick(e, object.id)}
									onDoubleClick={(e) => handleObjectDoubleClick(e, object.id)}
									onContextMenu={(e) => handleObjectContextMenu(e, object.id)}
									onPointerDown={(e) => handleObjectPointerDown(e, object.id)}
									onPointerEnter={() => setHoveredObjectId(object.id as ObjectId)}
									onPointerLeave={() => setHoveredObjectId(null)}
									tempBounds={objectTempBounds}
									ownerTag={prezillo.cloudillo.ownerTag}
									token={prezillo.cloudillo.token}
									sourceFileId={prezillo.cloudillo.fileId}
									scale={canvasScale}
									activeDocument={
										object.type === 'document' && activeDocumentId === object.id
									}
									onDocumentActivate={setActiveDocumentId}
									onDocumentReport={
										!isReadOnly ? handleDocumentReport : undefined
									}
									onDocumentUseView={
										!isReadOnly ? handleDocumentUseView : undefined
									}
									onDocumentEditable={
										!isReadOnly ? handleDocumentEditable : undefined
									}
								/>
							)
						})}

						{/* Ghost overlays for remote users' edits */}
						<RemotePresenceOverlay
							remotePresence={prezillo.remotePresence}
							canvasObjects={canvasObjects}
						/>

						{/* Tool preview */}
						{toolEvent && prezillo.activeTool && (
							<ToolPreview
								tool={prezillo.activeTool}
								toolEvent={toolEvent}
								selectedSymbolId={selectedSymbolId}
							/>
						)}
					</SvgCanvas>
					{stepLabel && (
						// In view at any zoom; the live region above announces it
						<div className="c-step-chip" aria-hidden="true">
							{stepLabel}
						</div>
					)}
				</div>

				{/* Desktop: Sidebar panel */}
				{!isMobile && isPanelVisible && !isReadOnly && (
					<PrezilloPropertiesPanel
						prezillo={prezillo}
						onPreview={setPropertyPreview}
						selectedContainerId={selectedContainerId}
						onSelectContainer={setChosenContainerId}
						quillRef={quillRef}
						editingTextId={editingTextId}
						onSelectTemplate={(id) => {
							forceZoomTemplateRef.current = true
							prezillo.selectTemplate(id)
						}}
						onNotice={handlePanelNotice}
						onReplaceImage={imageHandler.replaceImage}
						onCropImage={enterCropMode}
						onSelectStep={handleSelectStep}
						onPlayStep={playStep}
						{...canvasModeProps}
					/>
				)}
			</div>

			{previewSlide && previewRect && preview && (
				<StepPreview
					key={preview.run}
					doc={prezillo.baseDoc}
					view={previewSlide}
					stepId={preview.stepId}
					toEnd={preview.toEnd}
					canvas={canvasRect}
					rect={previewRect}
					onEnd={endPreview}
					ownerTag={prezillo.cloudillo.ownerTag}
					token={prezillo.cloudillo.token}
					sourceFileId={prezillo.cloudillo.fileId}
				/>
			)}

			{/* Outside the canvas div: clicks bubble there from the bar's portaled popovers too, and a
			    click on the canvas clears the selection */}
			{showPropertyBar && (
				<PrezilloPropertyBar
					doc={prezillo.doc}
					yDoc={prezillo.yDoc}
					selectedIds={prezillo.selectedIds}
					// Not over the slide while it plays
					screenBounds={previewSlide ? null : screenSelectionBounds}
					rotation={selectedObjectTransform?.rotation}
					topReserved={canvasRect.y + VIEWPORT_PADDING}
					commands={barCommands}
					onCropImage={enterCropMode}
					mode={modeControls}
					quillRef={quillRef}
					editingTextId={editingTextId}
					onNotice={handlePanelNotice}
					{...canvasModeProps}
				/>
			)}

			{/* Mobile: Bottom sheet panel */}
			{isMobile && !isReadOnly && (
				<MobilePropertyPanel
					prezillo={prezillo}
					snapPoint={mobileSnapPoint}
					showCamera={cameraSheetOpen}
					onSnapChange={handleMobileSnapChange}
					onPreview={setPropertyPreview}
					quillRef={quillRef}
					editingTextId={editingTextId}
					onNotice={handlePanelNotice}
					onReplaceImage={imageHandler.replaceImage}
					onCropImage={enterCropMode}
					onSelectStep={handleSelectStep}
					onPlayStep={playStep}
					{...canvasModeProps}
				/>
			)}

			<StepBar
				prezillo={prezillo}
				view={activeView}
				objects={activeViewObjects}
				stepEditing={stepEditing}
				isReadOnly={isReadOnly}
				isMobile={isMobile}
				sheetHeight={sheetHeight}
				onOpenCameraOptions={openCameraOptions}
				onSelectStep={handleSelectStep}
			/>

			<div className="c-nav-container c-hbox">
				<ViewPicker
					prezillo={prezillo}
					views={views}
					cmds={{
						onViewSelect: handleViewSelect,
						onAddView: handleAddView,
						onPrevView: handlePrevView,
						onNextView: handleNextView
					}}
					presentCmds={{
						onPresent: startPresenting,
						onPresentOn: handlePresentOn
							? () => {
									presentFromRef.current = prezillo.activeViewId
									handlePresentOn()
								}
							: undefined,
						onStopPresenting: stopPresenting,
						onFollow: prezillo.followPresenter,
						onUnfollow: prezillo.unfollowPresenter,
						onSharePresent: handleSharePresent,
						onShareFollow: handleShareFollow
					}}
					readOnly={isReadOnly}
					isMobile={isMobile}
					railOpen={railOpen}
					onToggleRail={toggleRail}
					railId={railId}
					canPresent={presentedViews.length > 0}
					templates={templatesWithUsage}
					viewOccupants={viewOccupants}
					onMoveView={handleReorderView}
					onAddAfter={handleAddViewAfter}
					onDuplicate={handleDuplicateView}
					onDelete={handleDeleteView}
					onToggleSkip={handleToggleSkip}
				/>
			</div>

			{/* Presentation mode - local presenting */}
			{presentation}

			{/* Fullscreen following mode */}
			{isFullscreenFollowing && followedPresenter && presentedViews.length > 0 && (
				<PresentationMode
					prezillo={presented}
					views={presentedViews}
					initialViewId={followedPresenter.viewId}
					onExit={handleExitFullscreenFollowing}
					ownerTag={prezillo.cloudillo.ownerTag}
					token={prezillo.cloudillo.token}
					sourceFileId={prezillo.cloudillo.fileId}
					isFollowing={true}
					followingViewIndex={followedIndex >= 0 ? followedIndex : undefined}
					followingStep={followedPresenter.step}
					followingStepId={followedPresenter.stepId}
					followingParagraph={followedPresenter.para}
					followingDone={followedPresenter.done}
					followingPresenterClientId={followedPresenter.clientId}
				/>
			)}

			{/* Object context menu */}
			{objectMenu && (
				<ContextMenu
					prezillo={prezillo}
					menuRef={objectMenuRef}
					position={objectMenu}
					onClose={() => setObjectMenu(null)}
					onDuplicate={handleDuplicate}
					onDelete={handleDelete}
				/>
			)}

			{/* Toast renderer for notifications, incl. a refused rename */}
			<Toasts position="top-right" />
			{/* Dialog container for confirmation dialogs */}
			<DialogContainer />
			<ExportProgressDialog
				title={t('Export to PDF')}
				busyLabel={t('Exporting slides…')}
				progress={pdfExport.progress}
				cancelable={pdfExport.cancelable}
				onCancel={pdfExport.abort}
			/>
		</EditProvider>
	)
}

// vim: ts=4
