// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { getAppVisuals, subscribeAppVisuals } from '@cloudillo/core'
import type { VisualShape } from '@cloudillo/types'
import * as React from 'react'

/** Manifest glyphs and placeholders, re-rendering when the shell's init delivers them */
export function useAppVisuals() {
	return React.useSyncExternalStore(subscribeAppVisuals, getAppVisuals)
}

/** Record lookup that ignores inherited keys (`constructor`, `__proto__`): ids and content
 *  types may come from federated metadata */
export function own<T>(rec: Record<string, T>, key: string | undefined): T | undefined {
	return key != null && Object.hasOwn(rec, key) ? rec[key] : undefined
}

/** Draws a manifest shape list. Shapes may come from untrusted apps: only fixed elements and
 *  explicit attributes are rendered, never the shape object spread. */
export function renderShapes(shapes: VisualShape[]) {
	return shapes.map((s, i) => {
		const common = {
			className: s.cls + (s.edge ? ` e-${s.edge}` : ''),
			style: s.sw != null ? { strokeWidth: s.sw } : undefined,
			transform: s.rot != null ? `rotate(${s.rot} 60 45)` : undefined
		}
		switch (s.el) {
			case 'path':
				return <path key={i} {...common} d={s.d} />
			case 'rect':
				return (
					<rect
						key={i}
						{...common}
						x={s.x}
						y={s.y}
						width={s.width}
						height={s.height}
						rx={s.rx}
					/>
				)
			case 'circle':
				return <circle key={i} {...common} cx={s.cx} cy={s.cy} r={s.r} />
			default:
				return null
		}
	})
}

// vim: ts=4
