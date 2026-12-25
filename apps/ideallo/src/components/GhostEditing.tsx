// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

/**
 * Renders ghosts of the objects remote users are dragging, resizing or rotating.
 * The awareness editing state says where each object is going; the committed layer stays put.
 */

import { isPresenceBox, MAX_PRESENCE_BOXES, type PresenceBox } from '@cloudillo/canvas-tools'
import { presenceColor } from '@cloudillo/core'
import { useDarkMode } from '@cloudillo/react'

import { isBoundConnector, resolveConnectorRoutes } from '../connectors/index.js'
import { findIncidentArrows } from '../connectors/lifecycle.js'
import type { IdealloObject, StoredObject, YIdealloDocument } from '../crdt/index.js'
import { toObjectId, tryExpandObject } from '../crdt/index.js'
import type { IdealloPresence } from '../hooks/index.js'
import { getObjectBounds } from '../utils/bounds.js'
import { applyBoundsOverride } from '../utils/bounds-override.js'
import { ObjectRenderer } from './ObjectRenderer.js'

const GHOST_OPACITY = 0.5

type Editing = NonNullable<IdealloPresence['editing']>

export interface GhostEditingProps {
	doc: YIdealloDocument
	remotePresence: Map<number, IdealloPresence>
	objects: Record<string, StoredObject> | null
	/**
	 * The document already expanded, WITHOUT any override applied - Canvas has built exactly this
	 * array for its own render. Optional: without it `objects` is expanded here, so the component
	 * still works standalone.
	 */
	expandedObjects?: IdealloObject[]
	/** Owner of the document, for image URLs */
	ownerTag?: string
	/** Access token for iframe-sandboxed image fetches */
	token?: string
}

/**
 * Awareness is peer-controlled and never runtime-validated. The targets reach the routers, where a
 * non-finite number comes out as NaN in the emitted path `d` - so drop the whole ghost instead.
 * Messages of older clients fail here too, see `fromOlderClient`. Only the part of the list that
 * gets drawn is checked. Sibling of isRenderableShape in GhostShapes.tsx.
 */
export function isRenderableEditing(editing: IdealloPresence['editing']): editing is Editing {
	if (!editing) return false
	if (!['drag', 'resize', 'rotate'].includes(editing.action)) return false
	if (!Array.isArray(editing.objects)) return false
	return editing.objects.slice(0, MAX_PRESENCE_BOXES).every(isPresenceBox)
}

/**
 * A drag from a client up to 0.8.23, which sends an offset instead of targets. Its other actions
 * carry too little to draw. Anything else is returned as it is.
 */
function fromOlderClient(
	editing: IdealloPresence['editing'],
	expandedObjects: IdealloObject[]
): IdealloPresence['editing'] {
	if (!editing || editing.objects !== undefined || editing.action !== 'drag') return editing
	const { objectIds, dx, dy } = editing
	if (!Array.isArray(objectIds) || !Number.isFinite(dx) || !Number.isFinite(dy)) return undefined
	const ids = new Set<string>(objectIds.slice(0, MAX_PRESENCE_BOXES))
	const objects = expandedObjects
		.filter((obj) => ids.has(obj.id))
		.map((obj) => {
			const { x, y, width, height } = getObjectBounds(obj)
			return { id: obj.id, x: x + dx!, y: y + dy!, width, height }
		})
	return { action: 'drag', objects }
}

export function GhostEditing({
	doc,
	remotePresence,
	objects,
	expandedObjects,
	ownerTag,
	token
}: GhostEditingProps) {
	// The fallback for a standalone caller that did not pass the expanded array
	const expanded = React.useMemo(() => {
		if (expandedObjects) return expandedObjects
		return (
			Object.entries(objects ?? {})
				// Null when this build cannot read the record's type - skipped, not fatal
				.map(([id, stored]) => tryExpandObject(toObjectId(id), stored, doc))
				.filter((obj): obj is IdealloObject => obj !== null)
		)
	}, [expandedObjects, objects, doc])

	if (!objects) return null

	return (
		<g className="ghost-editing" pointerEvents="none" opacity={GHOST_OPACITY}>
			{Array.from(remotePresence.entries()).map(([clientId, presence]) => {
				const editing = fromOlderClient(presence.editing, expanded)
				return isRenderableEditing(editing) ? (
					<PeerGhosts
						key={`ghost-editing-${clientId}`}
						doc={doc}
						clientId={clientId}
						user={presence.user}
						editing={editing}
						expandedObjects={expanded}
						ownerTag={ownerTag}
						token={token}
					/>
				) : null
			})}
		</g>
	)
}

/** Ghosts of one remote user's edit, along with the connectors bound to what is being edited */
function PeerGhosts({
	doc,
	clientId,
	user,
	editing,
	expandedObjects,
	ownerTag,
	token
}: {
	doc: YIdealloDocument
	clientId: number
	user?: IdealloPresence['user']
	editing: Editing
	expandedObjects: IdealloObject[]
	ownerTag?: string
	token?: string
}) {
	// Subscribed rather than threaded down: this sits inside `CanvasScene`'s `React.memo`
	// boundary, which `darkMode` is not a prop of.
	const dark = useDarkMode()

	const { action } = editing
	const targets = editing.objects.slice(0, MAX_PRESENCE_BOXES)

	// Awareness hands back freshly decoded objects on every message of any peer, so the memos
	// below depend on the CONTENT: the ids (fixed during a gesture) and the boxes (every frame).
	const idsKey = JSON.stringify(targets.map((target) => target.id))
	const targetsKey = JSON.stringify(targets)

	const shownIds = React.useMemo(() => {
		const ids = targets.map((target) => toObjectId(target.id))
		return new Set<string>([
			...ids,
			...findIncidentArrows(doc, ids).map((incidence) => incidence.arrowId)
		])
	}, [doc, expandedObjects, idsKey])

	// The routes a resize starts from. Apart from the ghosts, as they stay the same during a gesture
	const routes = React.useMemo(() => {
		if (action === 'drag') return undefined
		const ids = new Set(targets.map((target) => target.id))
		const isTarget = (obj: IdealloObject) =>
			ids.has(obj.id) && obj.type === 'connector' && isBoundConnector(obj)
		if (!expandedObjects.some(isTarget)) return undefined
		return new Map<string, IdealloObject>(
			resolveConnectorRoutes(expandedObjects).map((obj) => [obj.id, obj])
		)
	}, [expandedObjects, action, idsKey])

	const ghosts = React.useMemo(() => {
		const byId = new Map(targets.map((target) => [target.id, target]))
		const moved = expandedObjects.map((obj) => {
			const target = byId.get(obj.id)
			if (!target) return obj
			return action === 'drag'
				? shiftTo(obj, target)
				: applyBoundsOverride(
						obj,
						target,
						target.rotation,
						undefined,
						routedBounds(obj, routes)
					)
		})
		const isShown = (obj: IdealloObject) => shownIds.has(obj.id)
		// No override map: `moved` already carries the new geometry, see resolveConnectorRoutes'
		// call in Canvas.tsx
		const routed = moved.some((obj) => obj.type === 'connector' && isShown(obj))
			? resolveConnectorRoutes(moved)
			: moved
		return routed.filter(isShown)
	}, [expandedObjects, routes, shownIds, action, targetsKey])

	if (!ghosts.length) return null

	return (
		<g>
			{ghosts.map((obj) => (
				<g key={obj.id} style={{ filter: 'drop-shadow(0 0 2px rgba(0,0,0,0.3))' }}>
					{/*
						`doc` feeds the text label - without it a peer dragging a captioned shape
						shows everyone else an unlabelled box. `ownerTag`/`token` feed the image
						URL: ideallo is sandboxed on the app origin, which does not serve
						/api/files, so the fallback URL renders the "failed to load" box instead.
					*/}
					<ObjectRenderer object={obj} doc={doc} ownerTag={ownerTag} token={token} />
				</g>
			))}
			{user && (
				<text
					x={targets[0].x + 12}
					y={targets[0].y - 8}
					fill={presenceColor(user.idTag, clientId, dark)}
					fontSize={11}
					fontFamily="system-ui, sans-serif"
					fontWeight={500}
				>
					{user.name}
				</text>
			)}
		</g>
	)
}

/**
 * The box a resize of `obj` starts from. The sender measures a bound connector on its route, which
 * `expandedObjects` does not carry; undefined lets applyBoundsOverride measure everything else.
 */
function routedBounds(obj: IdealloObject, routes: Map<string, IdealloObject> | undefined) {
	if (obj.type !== 'connector' || !isBoundConnector(obj)) return undefined
	const routed = routes?.get(obj.id)
	return routed && getObjectBounds(routed)
}

/** Move an object to its drag target; a no-op once the commit has put it there */
function shiftTo(obj: IdealloObject, target: PresenceBox): IdealloObject {
	const from = getObjectBounds(obj)
	const dx = target.x - from.x
	const dy = target.y - from.y
	if (!dx && !dy) return obj

	const shifted = { x: obj.x + dx, y: obj.y + dy }
	switch (obj.type) {
		case 'connector':
			// A BOUND terminal is derived from its shape; only free ends move, as in translateObject
			return {
				...obj,
				...shifted,
				...(obj.startObjectId ? {} : { startX: obj.startX + dx, startY: obj.startY + dy }),
				...(obj.endObjectId ? {} : { endX: obj.endX + dx, endY: obj.endY + dy })
			}
		// A polygon's vertices are ABSOLUTE, so shifting x/y alone would leave the ghost's outline
		// standing still while its bounding box moved
		case 'polygon':
			return {
				...obj,
				...shifted,
				vertices: obj.vertices.map((v) => [v[0] + dx, v[1] + dy] as [number, number])
			}
		default:
			return { ...obj, ...shifted }
	}
}

// vim: ts=4
