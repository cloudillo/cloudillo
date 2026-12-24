// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Touch gestures for pointerType 'touch' that do not start on a handle: tap, double tap and
// long press. Pan is native (the scroll host's `touch-action: pan-x pan-y`): a finger that moves
// past the slop drops the gesture, and the browser's pointercancel follows. Handle drags are
// started by pointer.ts itself (hit-test zones `sel-start`, `sel-end`, `fill-handle`), and so is the
// two-finger pinch, which cancels the gesture here: lifting its fingers is never a tap.

/** Long press opening the context menu, ms */
export const LONG_PRESS_MS = 500
/** Movement past this, px, makes the touch a pan (no tap, no long press) */
export const TAP_SLOP = 10
/** Second tap within this, ms, and this close, px, to the first is a double tap */
export const DOUBLE_TAP_MS = 300
export const DOUBLE_TAP_SLOP = 24
/** Native contextmenu / dblclick within this of a touch are the browser's echo of it, ms */
export const ECHO_MS = 800

/** Coarse pointer (finger-first device): grow hit targets even for synthetic mouse input */
export const coarseQuery = (): MediaQueryList | undefined =>
	typeof matchMedia === 'function' ? matchMedia('(pointer: coarse)') : undefined

export interface TouchHandlers {
	/** host px; `double` = second tap of a double tap */
	tap(x: number, y: number, double: boolean): void
	/** viewport px (the context menu's position) */
	longPress(clientX: number, clientY: number): void
}

export class TouchGestures {
	private down: {
		id: number
		x: number
		y: number
		cx: number
		cy: number
		timer: ReturnType<typeof setTimeout>
	} | null = null
	private lastTap: { t: number; x: number; y: number } | null = null
	private lastTouch = Number.NEGATIVE_INFINITY

	constructor(private readonly h: TouchHandlers) {}

	start(e: PointerEvent, x: number, y: number): void {
		this.cancel()
		this.lastTouch = performance.now()
		const timer = setTimeout(() => {
			this.down = null
			this.lastTap = null
			this.h.longPress(e.clientX, e.clientY)
		}, LONG_PRESS_MS)
		this.down = { id: e.pointerId, x, y, cx: e.clientX, cy: e.clientY, timer }
	}

	move(e: PointerEvent): void {
		const d = this.down
		if (!d || d.id !== e.pointerId) return
		if (Math.hypot(e.clientX - d.cx, e.clientY - d.cy) > TAP_SLOP) this.cancel()
	}

	end(e: PointerEvent): void {
		this.lastTouch = performance.now()
		const d = this.down
		if (!d || d.id !== e.pointerId) return
		this.cancel()
		if (e.type === 'pointercancel') return
		const now = performance.now()
		const prev = this.lastTap
		const double =
			!!prev &&
			now - prev.t <= DOUBLE_TAP_MS &&
			Math.hypot(d.x - prev.x, d.y - prev.y) <= DOUBLE_TAP_SLOP
		this.lastTap = double ? null : { t: now, x: d.x, y: d.y }
		this.h.tap(d.x, d.y, double)
	}

	cancel(): void {
		if (this.down) clearTimeout(this.down.timer)
		this.down = null
	}

	/** Whether a native contextmenu / dblclick now is the browser's echo of a touch */
	echo(): boolean {
		return this.down !== null || performance.now() - this.lastTouch < ECHO_MS
	}
}

// vim: ts=4
