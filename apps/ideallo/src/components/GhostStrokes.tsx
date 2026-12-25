// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import * as React from 'react'

/**
 * Renders ghost strokes from remote users via awareness
 * Shown as dashed lines with user label
 */

import { presenceColor } from '@cloudillo/core'
import { useDarkMode } from '@cloudillo/react'

import type { IdealloPresence } from '../hooks/index.js'
import { pointsToSvgPath } from '../utils/index.js'
import { colorToCss } from '../utils/palette.js'

const GHOST_OPACITY = 0.6
const GHOST_DASH_ARRAY = '4,4'

type Drawing = NonNullable<IdealloPresence['drawing']>

/**
 * Awareness is peer-controlled and never runtime-validated, and a throw here would take the whole
 * board down. Sibling of isRenderableShape in GhostShapes.tsx.
 */
function isRenderableStroke(drawing: IdealloPresence['drawing']): drawing is Drawing {
	if (!drawing || typeof drawing.strokeId !== 'string') return false
	if (typeof drawing.style?.color !== 'string') return false
	if (!Number.isFinite(drawing.style.width)) return false
	return (
		Array.isArray(drawing.points) &&
		drawing.points.length >= 2 &&
		drawing.points.every(
			(p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1])
		)
	)
}

export interface GhostStrokesProps {
	remotePresence: Map<number, IdealloPresence>
}

export function GhostStrokes({ remotePresence }: GhostStrokesProps) {
	// Subscribed, not threaded down: this sits inside `CanvasScene`'s `React.memo`
	// boundary, which `darkMode` is not a prop of.
	const dark = useDarkMode()

	return (
		<g className="ghost-strokes" pointerEvents="none">
			{Array.from(remotePresence.entries()).map(([clientId, presence]) => {
				if (!isRenderableStroke(presence.drawing)) return null

				const { strokeId, points, style } = presence.drawing
				const user = presence.user

				const pathData = pointsToSvgPath(points)

				return (
					<g key={`ghost-${clientId}-${strokeId}`} opacity={GHOST_OPACITY}>
						<path
							d={pathData}
							fill="none"
							stroke={colorToCss(style.color)}
							strokeWidth={style.width}
							strokeDasharray={GHOST_DASH_ARRAY}
							strokeLinecap="round"
							strokeLinejoin="round"
						/>
						{/* User label follows current position */}
						{user && (
							<text
								x={points[points.length - 1][0] + 12}
								y={points[points.length - 1][1] - 8}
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
			})}
		</g>
	)
}

// vim: ts=4
