// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Canvas painter: headers, frozen quadrants (each clipped), gridlines, fills, text, borders.
// Coordinates are CSS px; the caller has applied the devicePixelRatio transform.

import type { CfIcon } from '../format/condfmt'
import {
	borderStroke,
	boxRuns,
	type CellBox,
	fontPx,
	iconShape,
	layoutViewport,
	rotatedBlock,
	rotationOf,
	type SheetGeometry,
	textBlock,
	textRoom
} from '../layout/cells'
import { layoutLines } from '../layout/runs'
import { colToLetters } from '../model/a1'
import type { SheetId } from '../model/ids'
import type { Border, Style } from '../model/style'
import type { SheetSession } from '../session/session'
import { fontFamilyOf } from './fonts'
import { paintSelection } from './overlay'
import type { Selection } from './selection'
import { type AxisBand, type GridView, HEADER_H, HEADER_W } from './viewport'

/** Resolved OpalUI colours, read once per theme change */
export interface GridTheme {
	bg: string
	fg: string
	grid: string
	headerBg: string
	headerFg: string
	frozen: string
	/** Selection tint and outline */
	sel: string
	/** UI font, for the headers; cells use the bundled families (`fontOf`) */
	font: string
}

export function readTheme(el: HTMLElement): GridTheme {
	const css = getComputedStyle(el)
	const v = (name: string, fallback: string) => css.getPropertyValue(name).trim() || fallback
	return {
		bg: v('--col-bg', '#fff'),
		fg: v('--col-on', '#000'),
		grid: v('--col-outline', '#e0e0e0'),
		headerBg: v('--col-container', '#f0f0f0'),
		headerFg: v('--col-on-container', '#444'),
		frozen: v('--col-primary', '#888'),
		sel: v('--col-primary', '#1a73e8'),
		font: css.fontFamily || 'sans-serif'
	}
}

type Ctx = CanvasRenderingContext2D

/** Canvas / CSS font of a cell style; `sans-serif` shows until the bundled face is loaded */
export function fontOf(style: Style): string {
	const family = fontFamilyOf(style)
	return `${style.italic ? 'italic ' : ''}${style.bold ? 'bold ' : ''}${fontPx(style)}px "${family}", sans-serif`
}

/** Text width measured on `ctx` in the cell's font */
export const canvasMeasure =
	(ctx: CanvasRenderingContext2D) =>
	(text: string, style: Style): number => {
		ctx.font = fontOf(style)
		return ctx.measureText(text).width
	}

function side(ctx: Ctx, b: Border | undefined, x1: number, y1: number, x2: number, y2: number) {
	if (!b) return
	const { width, dash, lines } = borderStroke(b, x1, y1, x2, y2)
	ctx.strokeStyle = b.color ?? '#000'
	ctx.lineWidth = width
	ctx.setLineDash(dash)
	ctx.beginPath()
	for (const [ax, ay, bx, by] of lines) {
		ctx.moveTo(ax, ay)
		ctx.lineTo(bx, by)
	}
	ctx.stroke()
}

function icon(ctx: Ctx, box: CellBox, name: CfIcon) {
	const shape = iconShape(box, name)
	if (!shape) return
	ctx.fillStyle = shape.fill
	ctx.beginPath()
	if (shape.points) for (const [x, y] of shape.points) ctx.lineTo(x, y)
	else ctx.arc(shape.cx, shape.cy, shape.r, 0, 2 * Math.PI)
	ctx.fill()
}

function text(ctx: Ctx, box: CellBox, theme: GridTheme) {
	const { style } = box
	const px = fontPx(style)
	ctx.save()
	ctx.beginPath()
	ctx.rect(box.clip.x, box.clip.y, box.clip.w - 1, box.clip.h - 1)
	ctx.clip()
	const deg = rotationOf(style)
	const ls = layoutLines(boxRuns(box), textRoom(box), !deg && style.wrap, (s, st) => {
		ctx.font = fontOf(st)
		return ctx.measureText(s).width
	})
	let { x, top, lineHeight: lh, height } = textBlock(box, ls.length)
	if (deg) {
		// from here on the block is drawn around the origin
		const w = ls.reduce((m, l) => Math.max(m, l.w), 0)
		const { cx, cy } = rotatedBlock(box, w, height, deg)
		ctx.translate(cx, cy)
		ctx.rotate((-deg * Math.PI) / 180) // canvas angles are clockwise
		x = box.align === 'left' ? -w / 2 : box.align === 'right' ? w / 2 : 0
		top = -height / 2
	}
	// the line is aligned as a whole, its runs follow each other from the left
	ctx.textAlign = 'left'
	ctx.textBaseline = 'middle'
	ls.forEach((line, i) => {
		const y = top + i * lh + lh / 2
		let rx = box.align === 'left' ? x : box.align === 'right' ? x - line.w : x - line.w / 2
		for (const run of line.runs) {
			ctx.font = fontOf(run.style)
			// an invalid (peer) colour is ignored by the canvas: do not keep the previous run's
			ctx.fillStyle = theme.fg
			if (run.style.color) ctx.fillStyle = run.style.color
			ctx.fillText(run.text, rx, y)
			if (run.style.underline) ctx.fillRect(rx, Math.round(y + px * 0.45), run.w, 1)
			if (run.style.strike) ctx.fillRect(rx, Math.round(y), run.w, 1)
			rx += run.w
		}
	})
	ctx.restore()
}

/** One quadrant, translated to sheet px */
function cells(
	ctx: Ctx,
	boxes: CellBox[],
	geom: SheetGeometry,
	rb: AxisBand,
	cb: AxisBand,
	theme: GridTheme
) {
	const { rows, cols } = geom
	const x0 = cols.offsetOf(cb.from)
	const x1 = cols.offsetOf(cb.to + 1)
	const y0 = rows.offsetOf(rb.from)
	const y1 = rows.offsetOf(rb.to + 1)

	// gridlines on the far edge of every visible rank
	ctx.fillStyle = theme.grid
	for (let c = cb.from; c <= cb.to; c++) {
		if (cols.sizeOf(c)) ctx.fillRect(cols.offsetOf(c + 1) - 1, y0, 1, y1 - y0)
	}
	for (let r = rb.from; r <= rb.to; r++) {
		if (rows.sizeOf(r)) ctx.fillRect(x0, rows.offsetOf(r + 1) - 1, x1 - x0, 1)
	}

	// overflowing text and merges hide the gridlines they cover; fills then win over that
	ctx.fillStyle = theme.bg
	for (const b of boxes) {
		if (b.overflowLeft || b.overflowRight) ctx.fillRect(b.clip.x, b.y, b.clip.w - 1, b.h - 1)
		else if (geom.merges.mergeAt(b.r, b.c)) ctx.fillRect(b.x, b.y, b.w - 1, b.h - 1)
	}
	for (const b of boxes) {
		if (!b.style.fill) continue
		ctx.fillStyle = b.style.fill
		ctx.fillRect(b.x, b.y, b.w - 1, b.h - 1)
	}

	// conditional-formatting data bars sit on the fill, under the text
	for (const b of boxes) {
		const bar = b.cf?.bar
		if (!bar) continue
		ctx.globalAlpha = 0.6
		ctx.fillStyle = bar.color
		ctx.fillRect(b.x + 1, b.y + 2, Math.max(1, (b.w - 3) * bar.ratio), b.h - 5)
		ctx.globalAlpha = 1
	}

	for (const b of boxes) if (b.cf?.icon) icon(ctx, b, b.cf.icon)
	for (const b of boxes) if (b.text) text(ctx, b, theme)

	// borders sit on the gridlines: left/top on the previous rank's, right/bottom on this one's
	for (const b of boxes) {
		const bd = b.style.borders
		if (!bd) continue
		const l = b.x - 0.5
		const t = b.y - 0.5
		const r = b.x + b.w - 0.5
		const btm = b.y + b.h - 0.5
		side(ctx, bd.t, l, t, r, t)
		side(ctx, bd.b, l, btm, r, btm)
		side(ctx, bd.l, l, t, l, btm)
		side(ctx, bd.r, r, t, r, btm)
	}
	ctx.setLineDash([])
}

function clipTo(ctx: Ctx, x: number, y: number, w: number, h: number) {
	ctx.beginPath()
	ctx.rect(x, y, w, h)
	ctx.clip()
}

function headers(ctx: Ctx, view: GridView, theme: GridTheme) {
	const { rows, cols } = view.geom
	ctx.fillStyle = theme.headerBg
	ctx.fillRect(0, 0, view.width, HEADER_H)
	ctx.fillRect(0, 0, HEADER_W, view.height)
	ctx.font = `${fontPx({})}px ${theme.font}`
	ctx.textAlign = 'center'
	ctx.textBaseline = 'middle'

	for (const cb of view.cols) {
		ctx.save()
		clipTo(ctx, cb.start, 0, cb.end - cb.start, HEADER_H)
		for (let c = cb.from; c <= cb.to; c++) {
			const w = cols.sizeOf(c)
			if (!w) continue
			const x = cols.offsetOf(c) + cb.shift
			ctx.fillStyle = theme.grid
			ctx.fillRect(x + w - 1, 0, 1, HEADER_H)
			ctx.fillStyle = theme.headerFg
			ctx.fillText(colToLetters(c), x + w / 2, HEADER_H / 2)
		}
		ctx.restore()
	}
	for (const rb of view.rows) {
		ctx.save()
		clipTo(ctx, 0, rb.start, HEADER_W, rb.end - rb.start)
		for (let r = rb.from; r <= rb.to; r++) {
			const h = rows.sizeOf(r)
			if (!h) continue
			const y = rows.offsetOf(r) + rb.shift
			ctx.fillStyle = theme.grid
			ctx.fillRect(0, y + h - 1, HEADER_W, 1)
			ctx.fillStyle = theme.headerFg
			ctx.fillText(String(r + 1), HEADER_W / 2, y + h / 2)
		}
		ctx.restore()
	}
	ctx.fillStyle = theme.grid
	ctx.fillRect(0, HEADER_H - 1, view.width, 1)
	ctx.fillRect(HEADER_W - 1, 0, 1, view.height)
}

export function paintGrid(
	ctx: Ctx,
	session: SheetSession,
	sheetId: SheetId,
	view: GridView,
	theme: GridTheme,
	sel?: Selection
): void {
	const { geom } = view
	ctx.fillStyle = theme.bg
	ctx.fillRect(0, 0, view.width, view.height)

	for (const rb of view.rows) {
		for (const cb of view.cols) {
			if (rb.from > rb.to || cb.from > cb.to) continue
			const range = { r0: rb.from, c0: cb.from, r1: rb.to, c1: cb.to }
			ctx.save()
			clipTo(ctx, cb.start, rb.start, cb.end - cb.start, rb.end - rb.start)
			ctx.translate(cb.shift, rb.shift)
			cells(ctx, layoutViewport(session, sheetId, { range, geom }), geom, rb, cb, theme)
			if (sel?.sheet === sheetId) paintSelection(ctx, sel, geom, rb, cb, theme.sel)
			ctx.restore()
		}
	}

	headers(ctx, view, theme)

	// frozen-pane dividers
	ctx.fillStyle = theme.frozen
	const fr = view.rows.length > 1 ? view.rows[0] : undefined
	const fc = view.cols.length > 1 ? view.cols[0] : undefined
	if (fr) ctx.fillRect(0, fr.end - 1, view.width, 1)
	if (fc) ctx.fillRect(fc.end - 1, 0, 1, view.height)
}

// vim: ts=4
