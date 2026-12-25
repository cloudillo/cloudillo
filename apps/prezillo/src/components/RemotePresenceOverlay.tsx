// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/**
 * Component for rendering ghost overlays showing remote users' edits
 */

import { MAX_PRESENCE_BOXES } from '@cloudillo/canvas-tools'
import { presenceColor } from '@cloudillo/core'
import { useDarkMode } from '@cloudillo/react'
import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { isRenderableEditing, type PrezilloPresence } from '../awareness'
import type { PrezilloObject } from '../crdt'
import { calculateRotationTransform } from '../utils/transforms'

export interface RemotePresenceOverlayProps {
	remotePresence: Map<number, PrezilloPresence>
	canvasObjects: (PrezilloObject & { _templateId?: string; _isPrototype?: boolean })[]
}

interface GhostTarget {
	x: number
	y: number
	width?: number
	height?: number
	rotation?: number
}

/** One object drawn where a remote user is moving it */
function Ghost({
	obj,
	target,
	color
}: {
	obj: PrezilloObject
	target: GhostTarget
	color: string
}) {
	const { x, y } = target
	const width = target.width ?? obj.width
	const height = target.height ?? obj.height

	let shape: React.ReactNode
	switch (obj.type) {
		case 'ellipse':
			shape = (
				<ellipse
					cx={x + width / 2}
					cy={y + height / 2}
					rx={width / 2}
					ry={height / 2}
					fill={color}
					stroke={color}
					strokeWidth={2}
					strokeDasharray="4,4"
				/>
			)
			break
		case 'line': {
			const points = obj.points || [
				[0, height / 2],
				[width, height / 2]
			]
			shape = (
				<line
					x1={x + points[0][0]}
					y1={y + points[0][1]}
					x2={x + points[1][0]}
					y2={y + points[1][1]}
					stroke={color}
					strokeWidth={3}
					strokeDasharray="4,4"
				/>
			)
			break
		}
		case 'text':
			shape = (
				<text x={x} y={y + height * 0.8} fill={color} fontSize={Math.min(height, 64)}>
					{obj.text}
				</text>
			)
			break
		default: // rect and fallback
			shape = (
				<rect
					x={x}
					y={y}
					width={width}
					height={height}
					rx={
						'cornerRadius' in obj && typeof obj.cornerRadius === 'number'
							? obj.cornerRadius
							: undefined
					}
					fill={color}
					stroke={color}
					strokeWidth={2}
					strokeDasharray="4,4"
				/>
			)
	}

	const transform = calculateRotationTransform({
		x,
		y,
		width,
		height,
		// Only a rotate carries an angle; a drag or resize keeps the object's own
		rotation: target.rotation ?? obj.rotation,
		pivotX: obj.pivotX,
		pivotY: obj.pivotY
	})
	return <g transform={transform}>{shape}</g>
}

/**
 * Renders ghost shapes showing what remote users are editing
 */
export function RemotePresenceOverlay({
	remotePresence,
	canvasObjects
}: RemotePresenceOverlayProps) {
	const { t } = useTranslation()
	// Subscribed here so a theme flip recolours the ghosts regardless of any memo
	// boundary above this component.
	const dark = useDarkMode()

	const peers = Array.from(remotePresence.entries())
	if (!peers.some(([, { editing }]) => editing)) return null

	const objectsById = new Map<string, PrezilloObject>(canvasObjects.map((o) => [o.id, o]))

	return (
		<>
			{peers.map(([clientId, { editing, user }]) => {
				if (!isRenderableEditing(editing)) return null

				const obj = objectsById.get(editing.objectId)
				if (!obj) return null

				const color = presenceColor(user?.idTag, clientId, dark)

				return (
					<g key={`ghost-${clientId}`} opacity={0.4} pointerEvents="none">
						<Ghost obj={obj} target={editing} color={color} />
						{editing.stacked?.slice(0, MAX_PRESENCE_BOXES).map((target, i) => {
							const stackedObj = objectsById.get(target.id)
							return (
								stackedObj && (
									// By index: a peer may repeat an id
									<Ghost key={i} obj={stackedObj} target={target} color={color} />
								)
							)
						})}
						<text x={editing.x} y={editing.y - 5} fill={color} fontSize={10}>
							{(typeof user?.name === 'string' && user.name) || t('Unknown')}
						</text>
					</g>
				)
			})}
		</>
	)
}

// vim: ts=4
