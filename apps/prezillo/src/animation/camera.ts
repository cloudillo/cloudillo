// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** The camera of a slide: what it shows, and its way from one place to another */

import type { Bounds, CurveCode, StoredCamera } from '../crdt'
import { ease, lerp, type View } from './keyframes'

/** Center, visible width and rotation, in canvas units and degrees */
export interface Camera {
	x: number
	y: number
	w: number
	r: number
}

/** No stored camera = the whole slide */
export function cameraOf(view: View, stored: StoredCamera | undefined): Camera {
	if (!stored) {
		return { x: view.x + view.width / 2, y: view.y + view.height / 2, w: view.width, r: 0 }
	}
	return {
		x: view.x + stored.c[0],
		y: view.y + stored.c[1],
		w: view.width / stored.z,
		r: stored.r ?? 0
	}
}

/** Where a stored camera looks, without its rotation and timing */
export type CameraPlace = Pick<StoredCamera, 'c' | 'z'>

/** Below 1 the frame is bigger than the slide */
export const MIN_ZOOM = 0.1
export const MAX_ZOOM = 20

export const clampZoom = (z: number): number => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z))

/** An upright camera that shows all of `bounds` (canvas units), with `margin` times its size around */
export function fitCamera(view: View, bounds: Bounds, margin: number): CameraPlace {
	const { x, y, width, height } = bounds
	const w = Math.max(width, (height * view.width) / view.height) * (1 + 2 * margin)
	return {
		c: [x + width / 2 - view.x, y + height / 2 - view.y],
		z: clampZoom(view.width / w)
	}
}

/**
 * Drags a corner of the frame by `dx`, `dy` canvas units: the opposite one stays, and so do the
 * proportions. `corner` is the side of the centre it is on, along both axes of the frame.
 */
export function resizeCamera(
	view: View,
	camera: StoredCamera,
	[sx, sy]: [-1 | 1, -1 | 1],
	dx: number,
	dy: number
): CameraPlace {
	const angle = ((camera.r ?? 0) * Math.PI) / 180
	const cos = Math.cos(angle)
	const sin = Math.sin(angle)
	const w = view.width / camera.z
	const h = view.height / camera.z
	// Along the diagonal of the frame
	const along = (dx * cos + dy * sin) * sx * w + (dy * cos - dx * sin) * sy * h
	const factor = Math.max(1e-6, 1 + along / (w * w + h * h))
	const z = clampZoom(camera.z / factor)
	const grown = camera.z / z - 1
	const cx = (sx * w * grown) / 2
	const cy = (sy * h * grown) / 2
	return {
		c: [camera.c[0] + cx * cos - cy * sin, camera.c[1] + cx * sin + cy * cos],
		z
	}
}

/**
 * Smooth zoom and pan (van Wijk & Nuij 2003): pulls back on the way between distant places.
 * The result takes 0..1 and does not ease.
 */
export function flight(a: Camera, b: Camera, rho = 1.3): (s: number) => Camera {
	const dx = b.x - a.x
	const dy = b.y - a.y
	const d2 = dx * dx + dy * dy
	const d = Math.sqrt(d2)
	const r2 = rho * rho
	const r4 = r2 * r2
	const r = (s: number) => lerp(a.r, b.r, s)
	if (d < 1e-6) {
		return (s) => ({
			x: lerp(a.x, b.x, s),
			y: lerp(a.y, b.y, s),
			w: a.w * (b.w / a.w) ** s,
			r: r(s)
		})
	}
	const zoom = b.w * b.w - a.w * a.w
	// asinh instead of the paper's log(sqrt(b² + 1) - b), which is log(0) when the way is short
	const r0 = -Math.asinh((zoom + r4 * d2) / (2 * a.w * r2 * d))
	const r1 = -Math.asinh((zoom - r4 * d2) / (2 * b.w * r2 * d))
	const cosh0 = Math.cosh(r0)
	const sinh0 = Math.sinh(r0)
	return (s) => {
		const at = r0 + (r1 - r0) * s
		const u = (a.w / (r2 * d)) * (cosh0 * Math.tanh(at) - sinh0)
		return { x: a.x + u * dx, y: a.y + u * dy, w: (a.w * cosh0) / Math.cosh(at), r: r(s) }
	}
}

/** The CSS `transform` (not the SVG attribute) of the group that holds what the camera sees */
export function cameraTransform(view: View, cam: Camera): string {
	const cx = view.x + view.width / 2
	const cy = view.y + view.height / 2
	return `translate(${cx}px, ${cy}px) rotate(${-cam.r}deg) scale(${view.width / cam.w}) translate(${-cam.x}px, ${-cam.y}px)`
}

const SAMPLES = 60

/** Already eased: play it at constant speed. The end points are exact */
export function cameraKeyframes(view: View, a: Camera, b: Camera, curve?: CurveCode): Keyframe[] {
	const fly = flight(a, b)
	return Array.from({ length: SAMPLES + 1 }, (_, i) => {
		const cam = i === 0 ? a : i === SAMPLES ? b : fly(ease(curve, i / SAMPLES))
		return { transform: cameraTransform(view, cam) }
	})
}

// vim: ts=4
