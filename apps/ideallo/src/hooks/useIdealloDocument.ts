// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Main hook for Ideallo document state
 * Simpler than prezillo - no views/containers, just a flat object list
 */

import { useTextMeasureRev } from '@cloudillo/canvas-text'
import type { PresenceBox } from '@cloudillo/canvas-tools'
import { getAppBus, readPresenceUser } from '@cloudillo/core'
import { type Editor, initPresence, type LivePresence } from '@cloudillo/crdt'
import {
	useCloudilloEditor,
	useDocEditor,
	useDocSchemaGate,
	useMigrateMode
} from '@cloudillo/react'
import * as React from 'react'
import { useY } from 'react-yjs'
import type { Awareness } from 'y-protocols/awareness'
import { QuillBinding } from 'y-quill'
import * as Y from 'yjs'

import type {
	ArrowStyle,
	ObjectId,
	Routing,
	StoredObject,
	TextAlign,
	VerticalAlign,
	YIdealloDocument
} from '../crdt/index.js'
import {
	DEFAULT_END_ARROW,
	DEFAULT_ROUTING,
	DEFAULT_START_ARROW,
	getOrCreateDocument
} from '../crdt/index.js'
import { IDEALLO_MIN_SCHEMA, IDEALLO_SCHEMA } from '../schema.js'
import { canKeepActive } from '../tools/index.js'
import type { ShapePreview, ToolType } from '../tools/types.js'

export interface IdealloPresence {
	/**
	 * What goes ON THE WIRE. No colour: the viewer derives it from `idTag` via
	 * `presenceColor`, so a peer cannot assert someone else's identity.
	 */
	user: {
		name: string
		/** Absent for anonymous guests. */
		idTag?: string
	}
	cursor?: {
		x: number
		y: number
	}
	drawing?: {
		strokeId: string
		points: [number, number][]
		style: {
			color: string
			width: number
		}
	}
	shape?: ShapePreview
	editing?: {
		action: 'drag' | 'resize' | 'rotate'
		/** Where each object is going: its box there, as `getObjectBounds` measures it */
		objects: PresenceBox[]
		/** The same drag as clients up to 0.8.23 send and read it; they draw no other action */
		objectIds?: string[]
		dx?: number
		dy?: number
	}
}

/**
 * Defaults applied to newly drawn objects.
 *
 * The connector and text fields ride along with the colours so the last-used routing mode,
 * arrowhead shapes, font, size and alignment persist across draws, exactly as the last-used
 * stroke colour does.
 *
 * The text fields start undefined rather than at a value: each creation site falls back to its
 * own per-type default (a sticky is 18px, a text label 16px), and only a deliberate pick in the
 * property bar overrides that.
 */
export interface CurrentStyle {
	strokeColor: string
	fillColor: string
	strokeWidth: number
	routing?: Routing
	startArrow?: ArrowStyle
	endArrow?: ArrowStyle
	fontFamily?: string
	fontSize?: number
	textAlign?: TextAlign
	verticalAlign?: VerticalAlign
}

export interface UseIdealloDocumentResult {
	// Cloudillo context
	cloudillo: ReturnType<typeof useCloudilloEditor>

	// CRDT document
	yDoc: Y.Doc
	doc: YIdealloDocument

	// Reactive data (re-renders on change)
	objects: Record<string, StoredObject> | null
	order: string[] | null // z-order array (backmost first), each id once
	geometryRev: number // Bumped when geometry or a text changes, or texts must be measured again

	// Canvas navigation
	canvasOffset: { x: number; y: number }
	setCanvasOffset: React.Dispatch<React.SetStateAction<{ x: number; y: number }>>
	canvasZoom: number
	setCanvasZoom: React.Dispatch<React.SetStateAction<number>>

	// Tool state
	activeTool: ToolType
	setActiveTool: React.Dispatch<React.SetStateAction<ToolType>>
	/** Keep the active tool armed after a placement instead of reverting to Select */
	toolLocked: boolean
	setToolLocked: React.Dispatch<React.SetStateAction<boolean>>

	// Current style for new objects
	currentStyle: CurrentStyle
	setCurrentStyle: React.Dispatch<React.SetStateAction<CurrentStyle>>

	// Undo/redo
	canUndo: boolean
	canRedo: boolean
	/** Run a user action as one undo step remembering the given object ids; refused when read-only */
	edit: Editor<ObjectId[]>['edit']
	/** Finish an earlier edit within its undo step, see `Editor.followUp` */
	followUp: Editor<ObjectId[]>['followUp']
	/** Undo/redo one step; returns the object ids to select (null: none stored). Stable. */
	undo: () => ObjectId[] | null
	redo: () => ObjectId[] | null

	/** The CRDT provider, for the document bar's sync indicator */
	provider: ReturnType<typeof useCloudilloEditor>['provider']

	// Awareness/presence
	awareness: Awareness | null
	/** Throttled publishing of our own cursor and previews; null while there is no provider */
	live: LivePresence | null
	remotePresence: Map<number, IdealloPresence>
}

const APP_NAME = 'ideallo'

/** Gesture previews in `IdealloPresence` */
const LIVE_FIELDS = ['cursor', 'drawing', 'shape', 'erasing', 'editing'] as const

/** The other clients' states. `user` is made safe to render: a peer can publish anything there */
export function readRemotePresence(
	states: Map<number, Record<string, unknown>>,
	localClientId: number
): Map<number, IdealloPresence> {
	const presence = new Map<number, IdealloPresence>()
	states.forEach((state, clientId) => {
		if (clientId === localClientId || !state) return
		presence.set(clientId, { ...state, user: readPresenceUser(state) ?? { name: '' } })
	})
	return presence
}

export function useIdealloDocument(): UseIdealloDocumentResult {
	const editor = useCloudilloEditor(APP_NAME)

	// Get document structure (without initializing defaults)
	const doc = React.useMemo(() => getOrCreateDocument(editor.yDoc, false), [editor.yDoc])

	// Read-only until synced, and for good when the doc's schema is out of range
	const cloudillo = useDocSchemaGate(editor, doc.m, IDEALLO_SCHEMA, IDEALLO_MIN_SCHEMA)

	// Initialize document with defaults (and stamp the schema if writable) only after sync completes
	const [docInitialized, setDocInitialized] = React.useState(false)
	React.useEffect(() => {
		if (cloudillo.synced) {
			const canWrite = cloudillo.access === 'write'
			getOrCreateDocument(cloudillo.yDoc, true, canWrite)
			if (canWrite) setDocInitialized(true)
		}
	}, [cloudillo.yDoc, cloudillo.synced, cloudillo.access])
	useMigrateMode(cloudillo, docInitialized, doc.m)

	// Observe reactive CRDT data
	// useY uses observeDeep, so it should trigger on nested Y.Text changes too
	const objects = useY(doc.o)
	const rawOrder = useY(doc.r)
	// Concurrent reorders can store an id twice; first copy wins, as in getAllObjects
	const order = React.useMemo(() => rawOrder && [...new Set(rawOrder)], [rawOrder])

	// A counter rather than useY: useY would serialise every path string of the board on each
	// change just to say that something changed. The texts are here as well: a change of their
	// content or formatting can change the height of the box
	const [geometryRev, setGeometryRev] = React.useState(0)
	React.useEffect(() => {
		const bump = () => setGeometryRev((rev) => rev + 1)
		doc.geo.observeDeep(bump)
		doc.paths.observeDeep(bump)
		doc.txt.observeDeep(bump)
		return () => {
			doc.geo.unobserveDeep(bump)
			doc.paths.unobserveDeep(bump)
			doc.txt.unobserveDeep(bump)
		}
	}, [doc])
	const textMeasureRev = useTextMeasureRev()

	// Canvas navigation state
	const [canvasOffset, setCanvasOffset] = React.useState({ x: 0, y: 0 })
	const [canvasZoom, setCanvasZoom] = React.useState(1)

	// Tool state - default to select
	const [activeTool, setActiveTool] = React.useState<ToolType>('select')
	const [toolLocked, setToolLocked] = React.useState(false)

	/*
	 * The lock decays when it stops applying, so it can never sit on invisibly with no tool wearing
	 * its badge. Keyed on activeTool ALONE, deliberately: toggling the lock on while Select is armed
	 * is the "arm the mode, then pick a tool" flow and must survive - only a tool CHANGE clears it.
	 */
	React.useEffect(() => {
		if (!canKeepActive(activeTool)) setToolLocked(false)
	}, [activeTool])

	// Current style for new objects (using palette keys for theme support)
	const [currentStyle, setCurrentStyle] = React.useState<CurrentStyle>({
		strokeColor: 'n0', // Black/dark neutral
		fillColor: 'transparent',
		strokeWidth: 2,
		routing: DEFAULT_ROUTING,
		startArrow: { ...DEFAULT_START_ARROW },
		endArrow: { ...DEFAULT_END_ARROW }
	})

	/*
	 * Undo manager - tracks objects, order, text content, geometry, and paths.
	 *
	 * QuillBinding is in there as a CLASS: y-quill commits with the binding instance as the
	 * transaction origin, and UndoManager matches `trackedOrigins.has(origin.constructor)` as well
	 * as the origin itself. Without it, typing inside a sticky or a text label is invisible to
	 * Ctrl+Z - which, since Escape now commits rather than discards, would leave typed text with no
	 * way back at all. Remote edits are unaffected: they arrive with the network provider as
	 * origin, never a local binding.
	 *
	 * The default 500ms captureTimeout is what gives undo its word-sized granularity here.
	 */
	const undoManager = React.useMemo(() => {
		return new Y.UndoManager([doc.o, doc.r, doc.txt, doc.geo, doc.paths], {
			trackedOrigins: new Set<unknown>([cloudillo.yDoc.clientID, QuillBinding])
		})
	}, [cloudillo.yDoc, doc])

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

	// Remote presence state
	const [remotePresence, setRemotePresence] = React.useState<Map<number, IdealloPresence>>(
		new Map()
	)

	// Publish who we are. `initPresence` writes the same shape every Cloudillo
	// app uses, under the same `user` field.
	const { headless } = getAppBus()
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

	// Listen for awareness changes from remote clients
	// IMPORTANT: Only update state when content actually changes to avoid
	// triggering re-renders during resize/rotate (which broadcast local awareness)
	// Note: We use JSON comparison because awareness.getStates() returns new object
	// references on every call, even when the content hasn't changed.
	const remotePresenceRef = React.useRef<string>('')

	React.useEffect(() => {
		if (!awareness) return

		const handler = () => {
			const newPresence = readRemotePresence(awareness.getStates(), awareness.clientID)

			// Serialize for comparison (awareness states are new objects each time)
			const serialized = JSON.stringify(Array.from(newPresence.entries()))
			if (serialized !== remotePresenceRef.current) {
				remotePresenceRef.current = serialized
				setRemotePresence(newPresence)
			}
		}

		// Initial state
		handler()

		awareness.on('change', handler)
		return () => awareness.off('change', handler)
	}, [awareness])

	return {
		cloudillo,
		yDoc: cloudillo.yDoc,
		doc,

		// Reactive data
		objects,
		order,
		geometryRev: geometryRev + textMeasureRev,

		// Canvas navigation
		canvasOffset,
		setCanvasOffset,
		canvasZoom,
		setCanvasZoom,

		// Tools
		activeTool,
		setActiveTool,
		toolLocked,
		setToolLocked,

		// Current style
		currentStyle,
		setCurrentStyle,

		// Undo/redo
		canUndo,
		canRedo,
		edit: docEditor.edit,
		followUp: docEditor.followUp,
		undo: docEditor.undo,
		redo: docEditor.redo,

		provider: cloudillo.provider,

		// Awareness/presence
		awareness,
		live,
		remotePresence
	}
}

// vim: ts=4
