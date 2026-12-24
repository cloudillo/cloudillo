// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Grid zoom levels and scroll anchoring. The grid itself works in logical px = CSS px / zoom;
// view.ts, draw.ts and pointer.ts convert at the boundary.

export const ZOOM_STEPS: readonly number[] = [0.25, 0.5, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 2, 3, 4]
export const MIN_ZOOM = 0.25
export const MAX_ZOOM = 4

export const clampZoom = (z: number): number => Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z))

/** The next step above or below `z`, which may lie between steps (wheel, pinch) */
export function nextZoom(z: number, dir: 1 | -1): number {
	const beyond = ZOOM_STEPS.filter((s) => (s - z) * dir > 1e-6)
	return (dir > 0 ? beyond[0] : beyond[beyond.length - 1]) ?? clampZoom(z)
}

/**
 * New scroll offset (CSS px) on one axis after zooming `from` → `to`, keeping the sheet point under
 * `at` (host CSS px) still. `header` and `frozenPx` are logical px. With `at` in the header or a
 * frozen pane the logical scroll is kept: the first scrolled row or column stays the first.
 */
export function zoomScroll(
	scroll: number,
	at: number,
	header: number,
	frozenPx: number,
	from: number,
	to: number
): number {
	const ratio = to / from
	if (at < (header + frozenPx) * from) return scroll * ratio
	return Math.max(0, (scroll + at) * ratio - at)
}

// vim: ts=4
