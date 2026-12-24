// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Mouse, touch, pinch and wheel on the grid, and its context menu. What a drag holds and what it
// writes at its end is in drag.ts; taps and long presses are told apart in touch.ts.

import { isKeyboardContextMenu } from '@cloudillo/react'

import { moveCells } from '../io/clipboard'
import { linkAt, linkTip, safeLinkUrl } from '../layout/cells'
import type { Commands } from './commands'
import { dragOver, endDrag, resizeTo } from './drag'
import type { Draw } from './draw'
import { applyFill, fillDownEnd } from './fill'
import { type HitZone, hitTest } from './hit-test'
import { onBorder } from './move'
import { type Axis, applySize, autoFitRanks, resizeRanks } from './resize'
import {
	addRange,
	type CellPos,
	currentRange,
	extendTo,
	type Mode,
	makeCurrent,
	moveTo,
	type Selection,
	selectAll,
	selectCol,
	selectRow
} from './selection'
import { canDragRange, dropCell, type GridState, showHandles } from './state'
import { coarseQuery, TouchGestures } from './touch'
import { pointOf, type View, viewOf } from './view'
import { HEADER_H, HEADER_W } from './viewport'

/** Open a hyperlink in a new tab; only http/https/mailto (checked here), never with an opener */
export function openLink(url: string): boolean {
	const href = safeLinkUrl(url)
	if (!href) return false
	window.open(href, '_blank', 'noopener,noreferrer')
	return true
}

const CURSOR: Partial<Record<HitZone, string>> = {
	'col-resize': 'col-resize',
	'row-resize': 'row-resize',
	'fill-handle': 'crosshair',
	dropdown: 'pointer'
}

/** Ctrl+wheel: zoom factor exp(-delta × K), so a trackpad pinch is smooth; one event is capped */
const WHEEL_ZOOM_K = 0.01
const WHEEL_ZOOM_CAP = 1.25

/** Two fingers in host CSS px: midpoint and distance */
interface FingerPair {
	x: number
	y: number
	dist: number
}

export function createPointer(st: GridState, view: View, paint: Draw, commands: Commands) {
	const { host, slot, session, sheetId } = st
	const { scrollAnchored, askZoom, announce, revealBelow, setSel, selectWritten } = view
	const { schedule } = paint
	const { openDropdown, takeMenuKey } = commands
	const coarse = coarseQuery()
	/** Two-finger pinch: the fingers, zoom and scroll (CSS px) it started from */
	let pinch: (FingerPair & { zoom: number; left: number; top: number }) | null = null
	/** A handle drag started by a touch: its touchstart is cancelled so the host does not pan */
	let touchDrag = false
	/** The press began on the list arrow; its click opens the list */
	let dropPress = false
	const pointTo = (from: CellPos, r: number, c: number) =>
		st.props().onPoint?.({
			r0: Math.min(from.r, r),
			c0: Math.min(from.c, c),
			r1: Math.max(from.r, r),
			c1: Math.max(from.c, c)
		})

	/**
	 * Opens the list on the click, not the press: the menu closes on any outside click, so one
	 * opened earlier would be closed by the click of the same press
	 */
	const onClick = (e: MouseEvent) => {
		if (!dropPress || !st.layout) return
		dropPress = false
		const [x, y] = pointOf(st, e)
		const hit = hitTest(viewOf(st, st.layout), x, y, undefined, hitOpts(st.touchMode))
		if (hit.zone === 'dropdown') openDropdown()
	}
	const hitOpts = (touch: boolean) => ({
		coarse: touch || (coarse?.matches ?? false),
		handles: touch && showHandles(st),
		dropdown: dropCell(st),
		scale: 1 / st.zoom
	})
	/** Touch tap at host CSS px: select what was tapped (pointing mode: point it); a double tap
	 * edits */
	const onTap = (hx: number, hy: number, double: boolean) => {
		const p = st.props()
		if (!st.layout) return
		const opts = { coarse: true, scale: 1 / st.zoom }
		const hit = hitTest(viewOf(st, st.layout), hx / st.zoom, hy / st.zoom, undefined, opts)
		if (p.editing && p.pointing) {
			if (hit.zone !== 'cell') return
			return pointTo({ r: hit.r, c: hit.c }, hit.r, hit.c)
		}
		if (p.editing && p.onLeaveEdit && !p.onLeaveEdit()) return
		host.focus({ preventScroll: true })
		const { nav } = st.layout
		const sel = st.selRef.current
		switch (hit.zone) {
			case 'corner':
				return setSel(selectAll(sel, nav), null)
			case 'col-header':
			case 'col-resize':
				return setSel(selectCol(sel, nav, hit.c), null)
			case 'row-header':
			case 'row-resize':
				return setSel(selectRow(sel, nav, hit.r), null)
			case 'cell': {
				const next = moveTo(sel, nav, hit.r, hit.c)
				setSel(next, { r: hit.r, c: hit.c })
				if (double && !p.readOnly && !dropPress) p.onEdit?.(next.active)
			}
		}
	}
	const gestures = new TouchGestures({
		tap: onTap,
		longPress: (cx, cy) => {
			openMenu(cx, cy)
		}
	})
	/** Touch pointerdown: a handle starts a drag, anything else is a gesture (or a native pan) */
	const onTouchDown = (e: PointerEvent, x: number, y: number) => {
		// a further finger only ever makes a pinch (onTouchStart)
		if (!st.layout || !e.isPrimary) return
		touchDrag = false
		if (!st.touchMode) {
			st.touchMode = true
			schedule()
		}
		const p = st.props()
		const sel = st.selRef.current
		const cur = currentRange(sel)
		const hit = p.editing ? null : hitTest(viewOf(st, st.layout), x, y, cur, hitOpts(true))
		dropPress = hit?.zone === 'dropdown'
		if (hit?.zone === 'sel-start' || hit?.zone === 'sel-end') {
			// keep the opposite corner, drag this one (the 'cell' drag extends from the anchor)
			const fixed =
				hit.zone === 'sel-start' ? { r: cur.r1, c: cur.c1 } : { r: cur.r0, c: cur.c0 }
			setSel({ ...sel, active: fixed, anchor: fixed }, null, false)
			st.drag = { kind: 'cell' }
		} else if (hit?.zone === 'fill-handle' && canDragRange(st, sel)) {
			st.drag = { kind: 'fill', from: cur, to: cur }
		} else return gestures.start(e, x * st.zoom, y * st.zoom) // CSS px: its slop is on screen
		gestures.cancel()
		touchDrag = true
		host.setPointerCapture(e.pointerId)
	}
	/** The first two fingers on the grid; null with fewer */
	const fingers = (e: TouchEvent): FingerPair | null => {
		const [a, b] = Array.from(e.touches).filter((f) => host.contains(f.target as Node))
		if (!a || !b) return null
		const box = host.getBoundingClientRect()
		return {
			x: (a.clientX + b.clientX) / 2 - box.left,
			y: (a.clientY + b.clientY) / 2 - box.top,
			dist: Math.max(1, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY))
		}
	}
	/** (Re)start the pinch from the fingers now down, or end it: they changed */
	const setPinch = (e: TouchEvent) => {
		const f = fingers(e)
		pinch = f && { ...f, zoom: st.zoom, left: host.scrollLeft, top: host.scrollTop }
	}
	const onTouchStart = (e: TouchEvent) => {
		setPinch(e)
		// pointerdown runs first; cancelling the touch stops the native pan under a handle drag
		if ((touchDrag || pinch) && e.cancelable) e.preventDefault()
		if (!pinch) return
		// drop the first finger's gesture or handle drag without applying it
		gestures.cancel()
		if (st.drag?.kind === 'cell') announce()
		st.drag = null
		touchDrag = dropPress = false
		schedule()
	}
	const onTouchMove = (e: TouchEvent) => {
		const at = pinch && fingers(e)
		if (!pinch || !at) return
		askZoom((pinch.zoom * at.dist) / pinch.dist, at)
		// not cancelable: a native pan already runs and follows the fingers by itself
		if (!e.cancelable) return
		e.preventDefault()
		// from the start state, so that rounded scroll offsets do not add up
		scrollAnchored(pinch, at)
	}
	const onWheel = (e: WheelEvent) => {
		if (!e.ctrlKey && !e.metaKey) return
		e.preventDefault()
		if (st.drag) return // a drag holds logical px of the zoom it started at
		// line/page deltas come from a wheel notch: a full step
		const delta = e.deltaMode ? Math.sign(e.deltaY) * 100 : e.deltaY
		const factor = Math.exp(-delta * WHEEL_ZOOM_K)
		const step = Math.min(WHEEL_ZOOM_CAP, Math.max(1 / WHEEL_ZOOM_CAP, factor))
		const b = host.getBoundingClientRect()
		askZoom(st.zoom * step, { x: e.clientX - b.left, y: e.clientY - b.top })
	}
	const onDown = (e: PointerEvent) => {
		dropPress = false
		takeMenuKey()
		if (e.button !== 0 || !st.layout) return
		const [x, y] = pointOf(st, e)
		if (x * st.zoom >= host.clientWidth || y * st.zoom >= host.clientHeight) return // native scrollbar
		if (slot.contains(e.target as Node)) return // the editor
		if (e.pointerType === 'touch') return onTouchDown(e, x, y)
		if (st.touchMode) {
			st.touchMode = false
			schedule()
		}
		const { nav } = st.layout
		const sel = st.selRef.current
		const mode: Mode = e.shiftKey ? 'extend' : e.ctrlKey || e.metaKey ? 'add' : 'replace'
		const v = viewOf(st, st.layout)
		const hit = hitTest(v, x, y, currentRange(sel), hitOpts(false))
		const p = st.props()
		if (p.editing && p.pointing) {
			// reference pointing: the editor keeps focus and the selection stays on the edit cell
			e.preventDefault()
			if (hit.zone !== 'cell') return
			const from = { r: hit.r, c: hit.c }
			pointTo(from, hit.r, hit.c)
			st.drag = { kind: 'point', from }
			host.setPointerCapture(e.pointerId)
			return
		}
		if (p.editing && p.onLeaveEdit && !p.onLeaveEdit()) return
		host.focus({ preventScroll: true })
		switch (hit.zone) {
			case 'corner':
				return setSel(selectAll(sel, nav), null)
			case 'col-header':
				setSel(selectCol(sel, nav, hit.c, mode), null)
				st.drag = { kind: 'col' }
				break
			case 'row-header':
				setSel(selectRow(sel, nav, hit.r, mode), null)
				st.drag = { kind: 'row' }
				break
			case 'cell': {
				// Ctrl/Cmd+click on a link opens it instead of adding a range
				const href = mode === 'add' ? linkAt(st.layout.geom, hit.r, hit.c) : null
				if (href) {
					e.preventDefault()
					openLink(href)
					return
				}
				const cur = currentRange(sel)
				if (
					mode === 'replace' &&
					canDragRange(st, sel) &&
					onBorder(v, x, y, cur, 1 / st.zoom)
				) {
					const grab = {
						r: Math.min(Math.max(hit.r, cur.r0), cur.r1) - cur.r0,
						c: Math.min(Math.max(hit.c, cur.c0), cur.c1) - cur.c0
					}
					st.drag = { kind: 'move', from: cur, grab, to: { r: cur.r0, c: cur.c0 } }
					break
				}
				const next =
					mode === 'extend'
						? extendTo(sel, nav, hit.r, hit.c)
						: mode === 'add'
							? addRange(sel, nav, hit.r, hit.c)
							: moveTo(sel, nav, hit.r, hit.c)
				setSel(next, { r: hit.r, c: hit.c })
				st.drag = { kind: 'cell' }
				break
			}
			case 'col-resize':
			case 'row-resize': {
				if (p.readOnly) return
				const axis: Axis = hit.zone === 'col-resize' ? 'col' : 'row'
				const rank = axis === 'col' ? hit.c : hit.r
				const start = (axis === 'col' ? st.layout.geom.cols : st.layout.geom.rows).sizeOf(
					rank
				)
				const from = axis === 'col' ? x : y
				st.drag = { kind: 'resize', axis, rank, from, start, size: start }
				break
			}
			case 'fill-handle': {
				if (!canDragRange(st, sel)) return
				const from = currentRange(sel)
				st.drag = { kind: 'fill', from, to: from }
				break
			}
			case 'dropdown':
				dropPress = true
				e.preventDefault()
				return
			default:
				return
		}
		host.setPointerCapture(e.pointerId)
		e.preventDefault()
	}
	const onMove = (e: PointerEvent) => {
		if (!st.layout) return
		const [x, y] = pointOf(st, e)
		const v = viewOf(st, st.layout)
		const { drag } = st
		if (!drag) {
			if (e.pointerType === 'touch') return gestures.move(e)
			const cur = currentRange(st.selRef.current)
			const hit = hitTest(v, x, y, cur, hitOpts(false))
			const { zone } = hit
			const grabbable =
				zone === 'cell' &&
				canDragRange(st, st.selRef.current) &&
				onBorder(v, x, y, cur, 1 / st.zoom)
			host.style.cursor = grabbable ? 'move' : (CURSOR[zone] ?? '')
			host.title = zone === 'cell' ? linkTip(st.layout.geom, hit.r, hit.c) : ''
			return
		}
		if (drag.kind === 'resize') {
			st.drag = resizeTo(drag, x, y)
			return schedule()
		}
		// no timer autoscroll; the view follows only while the pointer moves
		const hit = hitTest(v, Math.max(x, HEADER_W), Math.max(y, HEADER_H))
		if (hit.zone !== 'cell') return
		if (drag.kind === 'point') return pointTo(drag.from, hit.r, hit.c)
		if (drag.kind === 'fill' || drag.kind === 'move') {
			st.drag = dragOver(drag, hit.r, hit.c)
			return schedule()
		}
		const { nav } = st.layout
		const sel = st.selRef.current
		if (drag.kind === 'cell')
			setSel(extendTo(sel, nav, hit.r, hit.c), { r: hit.r, c: hit.c }, false)
		else if (drag.kind === 'col') setSel(selectCol(sel, nav, hit.c, 'extend'), null, false)
		else setSel(selectRow(sel, nav, hit.r, 'extend'), null, false)
	}
	const onUp = (e: PointerEvent) => {
		if (e.pointerType === 'touch') {
			touchDrag = false
			if (!st.drag) return gestures.end(e)
		}
		const { drag } = st
		if (!drag) return
		st.drag = null
		if (host.hasPointerCapture(e.pointerId)) host.releasePointerCapture(e.pointerId)
		const end = endDrag(drag, e.type === 'pointercancel')
		if (drag.kind === 'resize' || drag.kind === 'fill' || drag.kind === 'move') schedule()
		else announce()
		if (!end || !st.layout) return
		const sel = st.selRef.current
		switch (end.kind) {
			case 'resize': {
				const ranks = resizeRanks(sel, end.axis, end.rank, st.layout.nav)
				return applySize(session, sheetId, sel, end.axis, ranks, end.size)
			}
			case 'fill':
				applyFill(session, sheetId, sel, end.from, end.to)
				return selectWritten(end.to)
			case 'move':
				return selectWritten(moveCells(session, sheetId, sel, end.from, end.to))
		}
	}
	const onDbl = (e: MouseEvent) => {
		const p = st.props()
		if (!st.layout || p.readOnly || p.editing || slot.contains(e.target as Node)) return
		if (gestures.echo()) return // touch double tap is handled by onTap
		const [x, y] = pointOf(st, e)
		const sel = st.selRef.current
		const cur = currentRange(sel)
		const hit = hitTest(viewOf(st, st.layout), x, y, cur, hitOpts(false))
		if (hit.zone === 'cell') p.onEdit?.(sel.active)
		if (hit.zone === 'fill-handle' && canDragRange(st, sel)) {
			// fill down to the end of the adjacent data column
			const { nav } = st.layout
			const end = fillDownEnd(cur, nav.isEmpty, nav.rows)
			if (end === null) return
			const to = { ...cur, r1: end }
			applyFill(session, sheetId, sel, cur, to)
			selectWritten(to)
		}
		if (hit.zone === 'col-resize' || hit.zone === 'row-resize') {
			// double-click an edge: fit the content
			const axis: Axis = hit.zone === 'col-resize' ? 'col' : 'row'
			const ranks = resizeRanks(sel, axis, axis === 'col' ? hit.c : hit.r, st.layout.nav)
			autoFitRanks(session, sheetId, sel, st.layout.geom, axis, ranks)
		}
	}
	const onCtx = (e: MouseEvent) => {
		if (slot.contains(e.target as Node)) return
		if (gestures.echo()) {
			// the browser's own long-press menu; the touch long press opens ours
			e.preventDefault()
			return
		}
		const byKey = takeMenuKey() || isKeyboardContextMenu(e)
		if (byKey ? openMenuAtActive() : openMenu(e.clientX, e.clientY)) e.preventDefault()
	}
	/** Keyboard context menu: under the active cell, on the selection as it is */
	const openMenuAtActive = (): boolean => {
		const p = st.props()
		if (!st.layout || !p.onContextMenu || p.editing) return false
		const { nav } = st.layout
		const sel = st.selRef.current
		const { r, c } = sel.active
		const at = revealBelow(nav.mergeAt(r, c) ?? { r0: r, c0: c, r1: r, c1: c })
		if (!at) return false
		const g = currentRange(sel)
		const zone =
			g.c0 === 0 && g.c1 === nav.cols - 1
				? 'row'
				: g.r0 === 0 && g.r1 === nav.rows - 1
					? 'col'
					: 'cell'
		p.onContextMenu(zone, at, sel)
		return true
	}
	/** Context menu at viewport px; false when nothing there has one */
	const openMenu = (clientX: number, clientY: number): boolean => {
		const p = st.props()
		if (!st.layout || !p.onContextMenu || p.editing) return false
		const [x, y] = pointOf(st, { clientX, clientY })
		const hit = hitTest(viewOf(st, st.layout), x, y, undefined, hitOpts(false))
		const { nav } = st.layout
		let sel = st.selRef.current
		/** The clicked range as the current one, which most menu items act on; `other` outside all */
		const pick = (r: number, c: number, other: () => Selection, full?: 'row' | 'col') => {
			const i = sel.ranges
				.map(
					(g) =>
						(full !== 'row' || (g.c0 === 0 && g.c1 === nav.cols - 1)) &&
						(full !== 'col' || (g.r0 === 0 && g.r1 === nav.rows - 1)) &&
						(r < 0 || (r >= g.r0 && r <= g.r1)) &&
						(c < 0 || (c >= g.c0 && c <= g.c1))
				)
				.lastIndexOf(true)
			return i < 0 ? other() : makeCurrent(sel, i)
		}
		let zone: 'cell' | 'row' | 'col'
		switch (hit.zone) {
			case 'row-header':
			case 'row-resize':
				zone = 'row'
				sel = pick(hit.r, -1, () => selectRow(sel, nav, hit.r), 'row')
				break
			case 'col-header':
			case 'col-resize':
				zone = 'col'
				sel = pick(-1, hit.c, () => selectCol(sel, nav, hit.c), 'col')
				break
			case 'cell':
			case 'fill-handle':
			case 'dropdown':
				zone = 'cell'
				sel = pick(hit.r, hit.c, () => moveTo(sel, nav, hit.r, hit.c))
				break
			default:
				return false
		}
		host.focus({ preventScroll: true })
		if (sel !== st.selRef.current) setSel(sel, null)
		dropPress = false
		p.onContextMenu(zone, { x: clientX, y: clientY }, sel)
		return true
	}

	return {
		onDown,
		onMove,
		onUp,
		onClick,
		onDbl,
		onCtx,
		onTouchStart,
		onTouchMove,
		/** For `touchend` and `touchcancel` */
		setPinch,
		onWheel,
		stop: () => gestures.cancel()
	}
}

// vim: ts=4
