// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Main hook for Prezillo document state
 */

import {
	type EmbedViewReportPayload,
	getAppBus,
	nestedEmbedCtx,
	RENDER_ANSWER_MARGIN_MS
} from '@cloudillo/core'
import { type EditFn, type Editor, initPresence, type LivePresence } from '@cloudillo/crdt'
import {
	useCloudilloEditor,
	useDocEditor,
	useDocSchemaGate,
	useMigrateMode,
	useSelectionEdit,
	useViewReport
} from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useY } from 'react-yjs'
import type { Awareness } from 'y-protocols/awareness'
import type * as Y from 'yjs'

import type { PresenterInfo, PrezilloPresence } from '../awareness'
import {
	clearFollowing,
	clearPresenting,
	getActivePresenters,
	getRemotePresenceStates,
	isLocalPresenting,
	setFollowing,
	setPresenting,
	setViewPresence,
	updatePresentingView
} from '../awareness'
import type {
	ContainerId,
	ObjectId,
	PositionAnchor,
	TemplateId,
	ViewId,
	YPrezilloDocument
} from '../crdt'
import {
	createCanvasUndo,
	createStepDoc,
	getOrCreateDocument,
	getTemplateIdForPrototype,
	getView,
	isStep,
	toViewId
} from '../crdt'
import { renderViewSvg } from '../export/pdf-export'
import { PREZILLO_MIN_SCHEMA, PREZILLO_SCHEMA } from '../schema'

export interface UsePrezilloDocumentResult {
	// Cloudillo context
	cloudillo: ReturnType<typeof useCloudilloEditor>

	// CRDT document
	yDoc: Y.Doc
	/** Shows the slide after the selected step and records edits in it; `baseDoc` when none is */
	doc: YPrezilloDocument
	/** Always the real document: for anything about the whole slide or deck */
	baseDoc: YPrezilloDocument

	// Reactive data (re-renders on change)
	// Note: useY returns plain objects, not Map instances
	objects: Record<string, unknown> | null
	containers: Record<string, unknown> | null
	rootChildren: unknown[] | null
	views: Record<string, unknown> | null
	viewOrder: string[] | null
	styles: Record<string, unknown> | null

	// UI state
	activeViewId: ViewId | null
	setActiveViewId: (id: ViewId | null) => void
	/** The step being edited, null = *Slide*. Local: neither stored nor sent to peers */
	activeStepId: string | null
	/** Only takes a step of the active slide, and none while a template is selected */
	setActiveStepId: (id: string | null) => void
	isViewFocused: boolean // True when view background is clicked (show view properties)
	selectView: (id: ViewId) => void // Select a view (also sets activeViewId, clears object selection)
	selectedIds: Set<ObjectId>
	setSelectedIds: React.Dispatch<React.SetStateAction<Set<ObjectId>>>
	activeContainerId: ContainerId | null
	setActiveContainerId: (id: ContainerId | null) => void

	// Canvas navigation
	canvasOffset: { x: number; y: number }
	setCanvasOffset: React.Dispatch<React.SetStateAction<{ x: number; y: number }>>
	canvasZoom: number
	setCanvasZoom: React.Dispatch<React.SetStateAction<number>>

	// Tools
	activeTool: string | null
	setActiveTool: (tool: string | null) => void

	// Editing
	/**
	 * A user action: one undo step that remembers the selection of the moment. Returns undefined,
	 * without running `fn`, once write access is gone. Stable, so async code may hold it.
	 */
	edit: EditFn
	/** Merge key of an arrow key press: the repeats of a held key share its undo step */
	nudgeKey: (repeat: boolean) => symbol
	/** The guarded editor itself: its `undo`/`redo` leave the selection alone */
	docEditor: Editor<ObjectId[]>
	undoManager: Y.UndoManager

	// Undo/redo
	canUndo: boolean
	canRedo: boolean
	/** Undo one step and select what was selected when it was made */
	undo: () => void
	redo: () => void

	// Selection helpers
	selectObject: (id: ObjectId, addToSelection?: boolean) => void
	selectObjects: (ids: ObjectId[], addToSelection?: boolean) => void
	deselectObject: (id: ObjectId) => void
	clearSelection: () => void
	isSelected: (id: ObjectId) => boolean
	autoSwitchToObjectPage: (id: ObjectId) => void

	// Template selection (for properties panel)
	selectedTemplateId: TemplateId | null
	selectTemplate: (templateId: TemplateId | null) => void
	clearTemplateSelection: () => void
	isTemplateFocused: boolean // True when template frame background is clicked (show template properties)

	// Stacked object highlighting (for sticky movement visual feedback)
	stackedHighlightIds: Set<ObjectId>
	setStackedHighlightIds: React.Dispatch<React.SetStateAction<Set<ObjectId>>>

	/** The CRDT provider, for the document bar's sync indicator */
	provider: ReturnType<typeof useCloudilloEditor>['provider']

	// Awareness/presence
	awareness: Awareness | null
	/** Throttled publishing of our own `editing` preview; null while there is no provider */
	live: LivePresence | null
	remotePresence: Map<number, PrezilloPresence>

	// Remote presentation
	isPresenting: boolean
	followingClientId: number | null
	activePresenters: PresenterInfo[]
	startPresenting: () => void
	stopPresenting: () => void
	/** Broadcast the position on the slide while presenting; call it along with `setActiveViewId` */
	setPresentingStep: (at: PositionAnchor, done: boolean) => void
	followPresenter: (clientId: number) => void
	unfollowPresenter: () => void
}

const APP_NAME = 'Prezillo'

/** Gesture previews in `PrezilloPresence` */
const LIVE_FIELDS = ['editing'] as const

export function usePrezilloDocument(): UsePrezilloDocumentResult {
	const editor = useCloudilloEditor(APP_NAME)
	const { t } = useTranslation()

	// Get document structure (without initializing defaults)
	const baseDoc = React.useMemo(() => getOrCreateDocument(editor.yDoc, false), [editor.yDoc])

	// Read-only until synced, and for good when the doc's schema is out of range
	const cloudillo = useDocSchemaGate(editor, baseDoc.m, PREZILLO_SCHEMA, PREZILLO_MIN_SCHEMA)

	// Initialize document with defaults only after sync completes
	// This ensures we don't overwrite server data
	const [docInitialized, setDocInitialized] = React.useState(false)
	React.useEffect(() => {
		if (cloudillo.synced) {
			const canWrite = cloudillo.access === 'write'
			getOrCreateDocument(cloudillo.yDoc, true, canWrite)
			if (canWrite) setDocInitialized(true)
		}
	}, [cloudillo.yDoc, cloudillo.synced, cloudillo.access])
	useMigrateMode(cloudillo, docInitialized, baseDoc.m)

	// Selected slide, step and template: they decide which document is edited
	const [activeViewId, setActiveViewIdInternal] = React.useState<ViewId | null>(null)
	const [selectedTemplateId, setSelectedTemplateId] = React.useState<TemplateId | null>(null)
	const [selectedStepId, setActiveStepId] = React.useState<string | null>(null)

	// Re-render when steps change: a peer can delete the selected one
	useY(baseDoc.sp)
	useY(baseDoc.se)

	// Leaving the slide, selecting a template or losing the step returns to *Slide*, for good
	const selectedStep = selectedStepId ? baseDoc.sp.get(selectedStepId) : undefined
	const activeStepId =
		isStep(selectedStep) && selectedStep.v === activeViewId && !selectedTemplateId
			? selectedStepId
			: null
	if (selectedStepId && !activeStepId) setActiveStepId(null)

	const doc = React.useMemo(
		() =>
			activeViewId && activeStepId
				? createStepDoc(baseDoc, activeViewId, activeStepId)
				: baseDoc,
		[baseDoc, activeViewId, activeStepId]
	)

	// Observe reactive CRDT data
	const objects = useY(doc.o)
	const containers = useY(doc.c)
	const rootChildren = useY(doc.r)
	const views = useY(doc.v)
	const viewOrder = useY(doc.vo)
	const styles = useY(doc.st)

	// UI state
	const [isViewFocused, setIsViewFocused] = React.useState(false)

	// Wrapper that clears isViewFocused when switching pages via navigation
	const setActiveViewId = React.useCallback((id: ViewId | null) => {
		setActiveViewIdInternal(id)
		setIsViewFocused(false)
	}, [])
	const [selectedIds, setSelectedIds] = React.useState<Set<ObjectId>>(new Set())
	const [activeContainerId, setActiveContainerId] = React.useState<ContainerId | null>(null)

	// Canvas navigation state
	const [canvasOffset, setCanvasOffset] = React.useState({ x: 0, y: 0 })
	const [canvasZoom, setCanvasZoom] = React.useState(1)

	// Tool state
	const [activeTool, setActiveTool] = React.useState<string | null>(null)

	// Initialize active view (use internal setter to avoid clearing isViewFocused on init)
	React.useEffect(() => {
		if (viewOrder && viewOrder.length > 0 && !activeViewId) {
			setActiveViewIdInternal(toViewId(viewOrder[0]))
		}
	}, [viewOrder, activeViewId])

	// Embed support: the view the host asked for (initial navState, then embed:view.set)
	const [embedNav, setEmbedNav] = React.useState<string>()
	// Bumped on every view:set so "Reset view" re-applies an unchanged nav
	const [embedResetTick, setEmbedResetTick] = React.useState(0)
	React.useEffect(() => {
		const bus = getAppBus()
		if (!bus.embedded) return
		return bus.onViewSet((nav) => {
			setEmbedNav(nav)
			setEmbedResetTick((t) => t + 1)
		})
	}, [])

	const initialNavAppliedRef = React.useRef(false)
	React.useEffect(() => {
		const bus = getAppBus()
		if (!bus.embedded || initialNavAppliedRef.current || !viewOrder?.length) return
		initialNavAppliedRef.current = true
		const initialNav = bus.getState().navState
		if (initialNav) setEmbedNav(initialNav)
	}, [viewOrder])

	// No nav ⇒ first slide; unknown nav ⇒ keep the current slide and report it missing
	const embedMissing = !!embedNav && !!viewOrder && !viewOrder.includes(embedNav)
	// Only the target slide, not the whole order: a remote reorder must not move the embed
	const embedTarget = embedNav ?? viewOrder?.[0]
	// Pick-view (the shell's view picker): navigation is free, so the nav only positions the
	// first slide once, and the report is always the current slide, never missing
	const pickView = getAppBus().pickView
	const pickPositionedRef = React.useRef(false)
	React.useEffect(() => {
		if (!getAppBus().embedded || !embedTarget || embedMissing) return
		if (pickView) {
			if (pickPositionedRef.current || !embedNav) return
			pickPositionedRef.current = true
		}
		setActiveViewIdInternal(toViewId(embedTarget))
	}, [embedTarget, embedResetTick, embedMissing])

	// Render mode (a host's headless render): answer render requests once synced, nothing
	// else. Nav = view id, none = first slide. The bus buffers requests that arrive earlier.
	const renderMode = getAppBus().embedMode === 'render'
	React.useEffect(() => {
		if (!renderMode || !cloudillo.synced) return
		const bus = getAppBus()
		return bus.onRenderRequest(async (req) => {
			const viewId = req.nav || baseDoc.vo.get(0)
			const view = viewId ? getView(baseDoc, toViewId(viewId)) : undefined
			if (!view) throw new Error(`View not found: ${req.nav || '(default)'}`)
			const svg = await renderViewSvg(baseDoc, view, {
				ownerTag: cloudillo.ownerTag,
				token: cloudillo.token,
				embeds: nestedEmbedCtx(bus, cloudillo.fileId, req.deadline),
				deadline: req.deadline - RENDER_ANSWER_MARGIN_MS
			})
			return { pages: [svg], natural: { w: view.width, h: view.height } }
		})
	}, [
		renderMode,
		cloudillo.synced,
		baseDoc,
		cloudillo.ownerTag,
		cloudillo.token,
		cloudillo.fileId
	])

	// Embed support: report the active slide as a fixed view
	let embedReport: EmbedViewReportPayload | null = null
	const embedView =
		getAppBus().embedded && !renderMode && activeViewId ? views?.[activeViewId] : undefined
	const reportMissing = embedMissing && !pickView
	if (embedView && activeViewId) {
		embedReport = {
			kind: 'fixed',
			nav: reportMissing ? embedNav : activeViewId,
			viewId: activeViewId,
			named: true,
			natural: { w: embedView.width, h: embedView.height },
			title: embedView.name,
			a11yLabel: t('Slide "{{name}}"', { name: embedView.name }),
			...(reportMissing ? { missing: true } : {})
		}
	}
	useViewReport(embedReport)

	// Undo manager
	const undoManager = React.useMemo(
		() => createCanvasUndo(cloudillo.yDoc, baseDoc),
		[cloudillo.yDoc, baseDoc]
	)

	const awareness = cloudillo.provider?.awareness ?? null
	const {
		editor: docEditor,
		live,
		canUndo,
		canRedo
	} = useDocEditor<ObjectId[]>({
		yDoc: cloudillo.yDoc,
		synced: cloudillo.synced,
		access: cloudillo.access,
		awareness,
		undoManager,
		liveFields: LIVE_FIELDS
	})

	const selection = useSelectionEdit<ObjectId>({
		editor: docEditor,
		selectedIds,
		exists: (id) => baseDoc.o.has(id)
	})

	const restoreSelection = React.useCallback((ids: ObjectId[]) => {
		setSelectedIds(new Set(ids))
		if (ids.length === 0) return
		// A focused slide or template would hide the objects in the properties panel
		setIsViewFocused(false)
		setIsTemplateFocused(false)
	}, [])

	const undo = React.useCallback(() => {
		restoreSelection(selection.undo())
	}, [restoreSelection, selection])

	const redo = React.useCallback(() => {
		restoreSelection(selection.redo())
	}, [restoreSelection, selection])

	// Selection helpers
	// Automatically selects the appropriate context (template or page) based on the object
	const selectObject = React.useCallback(
		(id: ObjectId, addToSelection: boolean = false) => {
			setIsViewFocused(false) // Clear view focus when selecting objects

			// Determine if this object is a template prototype
			const templateId = getTemplateIdForPrototype(doc, id)
			if (templateId) {
				// Object is a template prototype - select its template
				setSelectedTemplateId(templateId)
				setIsTemplateFocused(false)
			} else {
				// Object is on a regular page - clear template selection
				setSelectedTemplateId(null)
				setIsTemplateFocused(false)
				// Auto-switch to object's page if it has one
				const obj = doc.o.get(id)
				if (obj?.vi && obj.vi !== activeViewId) {
					setActiveViewId(obj.vi as ViewId)
				}
			}

			setSelectedIds((prev) => {
				if (addToSelection) {
					const next = new Set(prev)
					next.add(id)
					return next
				}
				return new Set([id])
			})
		},
		[doc, activeViewId, setActiveViewId]
	)

	const selectObjects = React.useCallback((ids: ObjectId[], addToSelection: boolean = false) => {
		setIsViewFocused(false) // Clear view focus when selecting objects
		setIsTemplateFocused(false) // Clear template focus when selecting objects
		setSelectedTemplateId(null) // Clear template selection when selecting objects
		setSelectedIds((prev) => {
			if (addToSelection) {
				const next = new Set(prev)
				ids.forEach((id) => {
					next.add(id)
				})
				return next
			}
			return new Set(ids)
		})
	}, [])

	const deselectObject = React.useCallback((id: ObjectId) => {
		setSelectedIds((prev) => {
			const next = new Set(prev)
			next.delete(id)
			return next
		})
	}, [])

	const clearSelection = React.useCallback(() => {
		setSelectedIds(new Set())
	}, [])

	// Select a view (for showing view properties in sidebar)
	const selectView = React.useCallback((viewId: ViewId) => {
		setActiveViewIdInternal(viewId)
		setSelectedIds(new Set()) // Clear object selection
		setSelectedTemplateId(null) // Clear template selection
		setIsTemplateFocused(false) // Clear template focus
		setIsViewFocused(true) // Mark view as focused for properties panel
	}, [])

	// Auto-switch to object's page if clicking on an object from a different page
	const autoSwitchToObjectPage = React.useCallback(
		(objectId: ObjectId) => {
			const obj = doc.o.get(objectId)
			if (obj?.vi && obj.vi !== activeViewId) {
				setActiveViewId(obj.vi as ViewId)
			}
		},
		[doc, activeViewId, setActiveViewId]
	)

	const isSelected = React.useCallback(
		(id: ObjectId) => {
			return selectedIds.has(id)
		},
		[selectedIds]
	)

	// Template selection (for properties panel)
	const [isTemplateFocused, setIsTemplateFocused] = React.useState(false)

	// Stacked object highlighting (for sticky movement visual feedback)
	const [stackedHighlightIds, setStackedHighlightIds] = React.useState<Set<ObjectId>>(new Set())

	const selectTemplate = React.useCallback((templateId: TemplateId | null) => {
		setSelectedTemplateId(templateId)
		setIsTemplateFocused(templateId !== null) // Set template focus when selecting
		setSelectedIds(new Set()) // Clear object selection
		setIsViewFocused(false) // Clear view focus
	}, [])

	const clearTemplateSelection = React.useCallback(() => {
		setSelectedTemplateId(null)
		setIsTemplateFocused(false)
	}, [])

	// Remote presence state
	const [remotePresence, setRemotePresence] = React.useState<Map<number, PrezilloPresence>>(
		new Map()
	)

	const { headless } = getAppBus()

	// Publish who we are. `initPresence` writes the same shape every Cloudillo
	// app uses, under the same `user` field.
	React.useEffect(() => {
		if (!awareness || headless) return
		initPresence(awareness, {
			idTag: cloudillo.idTag,
			displayName: cloudillo.displayName,
			// Without this a share-link guest publishes the owner's idTag —
			// `cloudillo.idTag` falls back to it.
			authenticated: cloudillo.authenticated
		})
	}, [awareness, headless, cloudillo.idTag, cloudillo.displayName, cloudillo.authenticated])

	// Publish the slide we are on (following a presenter updates it too); none while editing a template
	React.useEffect(() => {
		if (!awareness || headless) return
		setViewPresence(awareness, selectedTemplateId ? null : activeViewId)
	}, [awareness, headless, activeViewId, selectedTemplateId])

	// Listen for awareness changes from remote clients
	React.useEffect(() => {
		if (!awareness) return

		const handler = () => {
			setRemotePresence(getRemotePresenceStates(awareness))
		}

		// Initial state
		handler()

		awareness.on('change', handler)
		return () => awareness.off('change', handler)
	}, [awareness])

	// Presenting state - track if local user is presenting
	const [isPresenting, setIsPresenting] = React.useState(false)
	const [presentingStep, setPresentingStepState] = React.useState<{
		at: PositionAnchor
		done: boolean
	}>({ at: { position: 0 }, done: false })
	const setPresentingStep = React.useCallback(
		(at: PositionAnchor, done: boolean) => setPresentingStepState({ at, done }),
		[]
	)

	// Following state - track which client we're following
	const [followingClientId, setFollowingClientId] = React.useState<number | null>(null)

	// Active presenters - computed from remote presence
	const [activePresenters, setActivePresenters] = React.useState<PresenterInfo[]>([])

	// Update active presenters when awareness changes
	React.useEffect(() => {
		if (!awareness) return

		const handler = () => {
			setActivePresenters(getActivePresenters(awareness))
			// Also update local presenting state
			setIsPresenting(isLocalPresenting(awareness))
		}

		// Initial state
		handler()

		awareness.on('change', handler)
		return () => awareness.off('change', handler)
	}, [awareness])

	// Start presenting - broadcast current view to other clients
	const startPresenting = React.useCallback(() => {
		// First: without awareness the show starts too
		setActiveStepId(null)
		if (!awareness || !activeViewId || !viewOrder) return

		const viewIndex = viewOrder.indexOf(activeViewId)
		// Check if user is the owner by comparing idTag with ownerTag
		const isOwner = cloudillo.idTag === cloudillo.ownerTag

		setPresentingStep({ position: 0 }, false)
		setPresenting(awareness, activeViewId, viewIndex, isOwner)
		setIsPresenting(true)
	}, [awareness, activeViewId, viewOrder, cloudillo.idTag, cloudillo.ownerTag, setPresentingStep])

	// Stop presenting
	const stopPresenting = React.useCallback(() => {
		if (!awareness) return

		clearPresenting(awareness)
		setIsPresenting(false)
	}, [awareness])

	React.useEffect(() => {
		if (!awareness || !isPresenting || !activeViewId || !viewOrder) return

		const viewIndex = viewOrder.indexOf(activeViewId)
		updatePresentingView(
			awareness,
			activeViewId,
			viewIndex,
			presentingStep.at,
			presentingStep.done
		)
	}, [awareness, isPresenting, activeViewId, viewOrder, presentingStep])

	// Periodic awareness broadcast while presenting (every 2 seconds)
	// This ensures followers stay synchronized even without navigation events
	React.useEffect(() => {
		if (!awareness || !isPresenting || !activeViewId || !viewOrder) return

		const intervalId = setInterval(() => {
			const viewIndex = viewOrder.indexOf(activeViewId)
			updatePresentingView(
				awareness,
				activeViewId,
				viewIndex,
				presentingStep.at,
				presentingStep.done
			)
		}, 2000)

		return () => clearInterval(intervalId)
	}, [awareness, isPresenting, activeViewId, viewOrder, presentingStep])

	// Follow a presenter - sync view with their current slide
	const followPresenter = React.useCallback(
		(clientId: number) => {
			setFollowingClientId(clientId)
			// The presenter may be on this very slide
			setActiveStepId(null)

			// Broadcast following state via awareness
			if (awareness) {
				setFollowing(awareness, clientId)
			}

			// Find the presenter and navigate to their current view
			const presenter = activePresenters.find((p) => p.clientId === clientId)
			if (presenter) {
				setActiveViewId(presenter.viewId)
			}
		},
		[awareness, activePresenters, setActiveViewId]
	)

	// Unfollow presenter
	const unfollowPresenter = React.useCallback(() => {
		setFollowingClientId(null)

		// Clear following state in awareness
		if (awareness) {
			clearFollowing(awareness)
		}
	}, [awareness])

	// Sync view with followed presenter when they navigate
	React.useEffect(() => {
		if (!followingClientId) return

		const presenter = activePresenters.find((p) => p.clientId === followingClientId)
		if (!presenter) {
			// Presenter left - unfollow
			setFollowingClientId(null)
			return
		}

		// Navigate to presenter's current view
		if (presenter.viewId !== activeViewId) {
			setActiveViewId(presenter.viewId)
		}
	}, [followingClientId, activePresenters, activeViewId, setActiveViewId])

	return {
		cloudillo,
		yDoc: cloudillo.yDoc,
		doc,
		baseDoc,

		// Reactive data
		objects,
		containers,
		rootChildren,
		views,
		viewOrder,
		styles,

		// UI state
		activeViewId,
		setActiveViewId,
		activeStepId,
		setActiveStepId,
		isViewFocused,
		selectView,
		selectedIds,
		setSelectedIds,
		activeContainerId,
		setActiveContainerId,

		// Canvas navigation
		canvasOffset,
		setCanvasOffset,
		canvasZoom,
		setCanvasZoom,

		// Tools
		activeTool,
		setActiveTool,

		// Editing
		edit: selection.edit,
		nudgeKey: selection.nudgeKey,
		docEditor,
		undoManager,

		// Undo/redo
		canUndo,
		canRedo,
		undo,
		redo,

		// Selection helpers
		selectObject,
		selectObjects,
		deselectObject,
		clearSelection,
		isSelected,
		autoSwitchToObjectPage,

		// Template selection (for properties panel)
		selectedTemplateId,
		selectTemplate,
		clearTemplateSelection,
		isTemplateFocused,

		// Stacked object highlighting (for sticky movement visual feedback)
		stackedHighlightIds,
		setStackedHighlightIds,

		provider: cloudillo.provider,

		// Awareness/presence
		awareness,
		live,
		remotePresence,

		// Remote presentation
		isPresenting,
		followingClientId,
		activePresenters,
		startPresenting,
		stopPresenting,
		setPresentingStep,
		followPresenter,
		unfollowPresenter
	}
}

// vim: ts=4
