// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Static SVG of a range, for `embed:render.req` and the PDF export. Consumes `layout/` like the
// canvas painter (`grid/paint.ts`): gridlines, fills, CF bars/icons, text, borders. Fixed light
// colours (no DOM theme), text as `<text>`, fonts by `@cloudillo/fonts` family name, every
// string escaped. Read-only against the document. Not drawn: images.

import { escapeHtml, stripXmlControl } from '@cloudillo/core'

import type { CfIcon } from '../format/condfmt'
import { fontFamilyOf } from '../grid/fonts'
import {
	borderStroke,
	boxRuns,
	type CellBox,
	estimateWidth,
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
import { sheetGeometry } from '../layout/sheet-geometry'
import type { SheetId } from '../model/ids'
import type { IdRange } from '../model/range'
import { type Border, type Style, safeColor } from '../model/style'
import type { SheetSession } from '../session/session'
import { rankOf } from './view'

export interface RenderPage {
	/** Page size in CSS px (96 dpi) */
	w: number
	h: number
	/** Repeat the range's first row at the top of every page */
	repeatHead?: boolean
	/** Scale the whole range down to the page width; then only rows paginate */
	fitWidth?: boolean
}

/** A visible row or column: rank, sheet px offset, size (incl. its 1px gridline) */
interface Band {
	idx: number
	off: number
	size: number
}

interface Ctx {
	session: SheetSession
	sheetId: SheetId
	geom: SheetGeometry
	/** Per-render id prefix: renders get nested into one host SVG, so ids must not collide */
	uid: string
	nextId: number
}

const GRID_COLOR = '#e0e0e0'
const BG = '#ffffff'
const FG = '#000000'

// Caps the render work (cells walked and drawn), not the reported natural size
export const MAX_RENDER_CELLS = 256_000

export class RangeTooLargeError extends Error {
	constructor() {
		super('Range too large')
	}
}

const n = (x: number) => Math.round(x * 100) / 100

const attr = (c: unknown, d: string) => escapeHtml(safeColor(c, d))

function rect(x: number, y: number, w: number, h: number, fill: string, extra = ''): string {
	return `<rect x="${n(x)}" y="${n(y)}" width="${n(w)}" height="${n(h)}" fill="${fill}"${extra}/>`
}

function bands(
	ax: SheetGeometry['rows'] | SheetGeometry['cols'],
	from: number,
	to: number
): Band[] {
	const out: Band[] = []
	for (let i = from; i <= to; i++) {
		const size = ax.sizeOf(i)
		if (size) out.push({ idx: i, off: ax.offsetOf(i), size })
	}
	return out
}

function extent(b: Band[]): number {
	return b.length ? b[b.length - 1].off + b[b.length - 1].size - b[0].off : 0
}

/**
 * Greedy runs `[from, to)` of bands, each fitting `first` (the first run) or `next` (the rest).
 * A band larger than the room gets a run of its own; the page scales it down.
 */
function runs(b: Band[], first: number, next = first): Array<[number, number]> {
	const out: Array<[number, number]> = []
	let i = 0
	while (i < b.length) {
		const limit = b[i].off + (out.length ? next : first) + 0.01
		let j = i + 1
		while (j < b.length && b[j].off + b[j].size <= limit) j++
		out.push([i, j])
		i = j
	}
	return out.length ? out : [[0, 0]]
}

function side(b: Border | undefined, x1: number, y1: number, x2: number, y2: number): string {
	if (!b) return ''
	const { width, dash, lines } = borderStroke(b, x1, y1, x2, y2)
	const stroke =
		` stroke="${attr(b.color, FG)}" stroke-width="${width}"` +
		(dash.length ? ` stroke-dasharray="${dash.join(' ')}"` : '')
	return lines
		.map(
			([ax, ay, bx, by]) =>
				`<line x1="${n(ax)}" y1="${n(ay)}" x2="${n(bx)}" y2="${n(by)}"${stroke}/>`
		)
		.join('')
}

function icon(box: CellBox, name: CfIcon): string {
	const shape = iconShape(box, name)
	if (!shape) return ''
	const { fill } = shape
	if (shape.points) {
		return `<polygon points="${shape.points.flat().map(n).join(' ')}" fill="${fill}"/>`
	}
	return `<circle cx="${n(shape.cx)}" cy="${n(shape.cy)}" r="${n(shape.r)}" fill="${fill}"/>`
}

function fontAttrs(style: Style): string {
	const deco = [style.underline ? 'underline' : '', style.strike ? 'line-through' : '']
		.filter(Boolean)
		.join(' ')
	return (
		` font-family="${escapeHtml(fontFamilyOf(style))}"` +
		` font-size="${n(fontPx(style))}" fill="${attr(style.color, FG)}"` +
		(style.bold ? ' font-weight="bold"' : '') +
		(style.italic ? ' font-style="italic"' : '') +
		(deco ? ` text-decoration="${deco}"` : '')
	)
}

function text(ctx: Ctx, box: CellBox): string {
	const { style } = box
	const px = fontPx(style)
	const parts = boxRuns(box).map((r) => ({ ...r, text: stripXmlControl(r.text) }))
	const anchor = box.align === 'left' ? 'start' : box.align === 'right' ? 'end' : 'middle'
	const room = textRoom(box)
	const deg = rotationOf(style)
	const ls = layoutLines(parts, room, !deg && style.wrap, ctx.geom.measure ?? estimateWidth)
	let { x, top, lineHeight: lh, height } = textBlock(box, ls.length)
	// A clip costs 3 extra elements (sanitizeSvg caps the count): only for text that may not fit
	const fits =
		!deg &&
		!box.overflowLeft &&
		!box.overflowRight &&
		height <= box.h &&
		ls.every((l) => l.w <= room)
	let clip = ''
	let out = ''
	if (!fits) {
		const id = `${ctx.uid}c${ctx.nextId++}`
		const c = box.clip
		out += `<defs><clipPath id="${id}">${rect(c.x, c.y, c.w - 1, c.h - 1, BG)}</clipPath></defs>`
		clip = ` clip-path="url(#${id})"`
	}
	if (deg) {
		const w = ls.reduce((m, l) => Math.max(m, l.w), 0)
		const { cx, cy } = rotatedBlock(box, w, height, deg)
		x = box.align === 'left' ? cx - w / 2 : box.align === 'right' ? cx + w / 2 : cx
		top = cy - height / 2
		// a clip on the turned element itself would turn with it
		out += `<g${clip}><g transform="rotate(${n(-deg)} ${n(cx)} ${n(cy)})">`
		clip = ''
	}
	ls.forEach((line, i) => {
		if (!line.runs.length) return
		// baseline from a fixed ascent ratio, not the font's metrics
		const y = top + i * lh + lh / 2 + px * 0.35
		const open = `<text${clip} x="${n(x)}" y="${n(y)}" text-anchor="${anchor}"`
		// tspans without positions: the viewer places them by real glyph widths (ours are guesses)
		out += box.runs
			? `${open}>${line.runs
					.map((r) => `<tspan${fontAttrs(r.style)}>${escapeHtml(r.text)}</tspan>`)
					.join('')}</text>`
			: `${open}${fontAttrs(line.runs[0].style)}>${escapeHtml(line.runs[0].text)}</text>`
	})
	return deg ? `${out}</g></g>` : out
}

/** Everything in rows × cols, in sheet px */
function strip(ctx: Ctx, rows: Band[], cols: Band[]): string {
	const { geom } = ctx
	const x0 = cols[0].off
	const y0 = rows[0].off
	const x1 = x0 + extent(cols)
	const y1 = y0 + extent(rows)
	const out = [rect(x0, y0, x1 - x0, y1 - y0, BG)]

	// gridlines on the far edge of every visible rank, plus the leading edges inside the strip
	let d = `M${n(x0 + 0.5)} ${n(y0)}V${n(y1)}M${n(x0)} ${n(y0 + 0.5)}H${n(x1)}`
	for (const c of cols) d += `M${n(c.off + c.size - 0.5)} ${n(y0)}V${n(y1)}`
	for (const r of rows) d += `M${n(x0)} ${n(r.off + r.size - 0.5)}H${n(x1)}`
	out.push(`<path d="${d}" stroke="${GRID_COLOR}" stroke-width="1" fill="none"/>`)

	const range = {
		r0: rows[0].idx,
		c0: cols[0].idx,
		r1: rows[rows.length - 1].idx,
		c1: cols[cols.length - 1].idx
	}
	const boxes = layoutViewport(ctx.session, ctx.sheetId, { range, geom })

	// overflowing text and merges hide the gridlines they cover; fills then win over that
	for (const b of boxes) {
		if (b.overflowLeft || b.overflowRight)
			out.push(rect(b.clip.x, b.y, b.clip.w - 1, b.h - 1, BG))
		else if (geom.merges.mergeAt(b.r, b.c)) out.push(rect(b.x, b.y, b.w - 1, b.h - 1, BG))
	}
	for (const b of boxes) {
		if (b.style.fill) out.push(rect(b.x, b.y, b.w - 1, b.h - 1, attr(b.style.fill, BG)))
	}
	// conditional-formatting data bars sit on the fill, under the text
	for (const b of boxes) {
		const bar = b.cf?.bar
		if (!bar) continue
		const w = Math.max(1, (b.w - 3) * bar.ratio)
		out.push(rect(b.x + 1, b.y + 2, w, b.h - 5, attr(bar.color, FG), ' fill-opacity="0.6"'))
	}
	for (const b of boxes) if (b.cf?.icon) out.push(icon(b, b.cf.icon))
	for (const b of boxes) if (b.text) out.push(text(ctx, b))

	// borders sit on the gridlines: left/top on the previous rank's, right/bottom on this one's;
	// leading edges of the strip would fall outside its clip, so pull them inside
	for (const b of boxes) {
		const bd = b.style.borders
		if (!bd) continue
		const l = Math.max(b.x - 0.5, x0 + 0.5)
		const t = Math.max(b.y - 0.5, y0 + 0.5)
		const r = b.x + b.w - 0.5
		const btm = b.y + b.h - 0.5
		out.push(side(bd.t, l, t, r, t), side(bd.b, l, btm, r, btm))
		out.push(side(bd.l, l, t, l, btm), side(bd.r, r, t, r, btm))
	}
	return out.join('')
}

/** One page: strips stacked top-down (the repeated head, then the body), scaled to fit */
function pageSvg(ctx: Ctx, pw: number, ph: number, strips: Band[][], cols: Band[]): string {
	const cw = extent(cols)
	const ch = strips.reduce((acc, s) => acc + extent(s), 0)
	const k = Math.min(1, cw ? pw / cw : 1, ch ? ph / ch : 1)
	const body: string[] = []
	let y = 0
	for (const rows of strips) {
		const h = extent(rows)
		if (!h || !cw) continue
		const id = `${ctx.uid}p${ctx.nextId++}`
		body.push(
			`<defs><clipPath id="${id}">${rect(0, y, cw, h, BG)}</clipPath></defs>`,
			`<g clip-path="url(#${id})"><g transform="translate(${n(-cols[0].off)} ${n(y - rows[0].off)})">`,
			strip(ctx, rows, cols),
			'</g></g>'
		)
		y += h
	}
	return (
		`<svg xmlns="http://www.w3.org/2000/svg" width="${n(pw)}" height="${n(ph)}" viewBox="0 0 ${n(pw)} ${n(ph)}">` +
		`<g transform="scale(${n(k * 10000) / 10000})">${body.join('')}</g></svg>`
	)
}

/**
 * Render a range. Without `page`: one SVG at the natural size. With `page`: pages of `w`×`h`
 * px, down first then across, breaking only between rows / columns. Throws when the range's
 * sheet or boundary ids are gone, and `RangeTooLargeError` past `MAX_RENDER_CELLS`.
 */
export function renderRangeSvg(session: SheetSession, range: IdRange, page?: RenderPage): string[] {
	const rank = rankOf(session, range)
	if (rank && (rank.r1 - rank.r0 + 1) * (rank.c1 - rank.c0 + 1) > MAX_RENDER_CELLS) {
		throw new RangeTooLargeError()
	}
	const geom = rank && sheetGeometry(session, range.sheet, estimateWidth)
	if (!rank || !geom) throw new Error('Range not found')
	session.beginRender()
	const rows = bands(geom.rows, rank.r0, rank.r1)
	const cols = bands(geom.cols, rank.c0, rank.c1)
	const ctx: Ctx = {
		session,
		sheetId: range.sheet,
		geom,
		uid: `tr${Math.random().toString(36).slice(2, 8)}`,
		nextId: 0
	}
	const fullW = extent(cols)
	if (!page) return [pageSvg(ctx, fullW, extent(rows), [rows], cols)]

	const scale = page.fitWidth && fullW > page.w ? page.w / fullW : 1
	const room = page.h / scale
	const head = page.repeatHead && rows.length > 1 ? rows.slice(0, 1) : []
	// A head as tall as the page cannot repeat
	const headH = head.length && extent(head) < room ? extent(head) : 0
	const rowRuns = runs(rows, room, room - headH)
	const colRuns: Array<[number, number]> = page.fitWidth ? [[0, cols.length]] : runs(cols, page.w)
	const pages: string[] = []
	for (const [c0, c1] of colRuns) {
		for (const [r0, r1] of rowRuns) {
			const body = rows.slice(r0, r1)
			pages.push(
				pageSvg(
					ctx,
					page.w,
					page.h,
					headH && r0 > 0 ? [head, body] : [body],
					cols.slice(c0, c1)
				)
			)
		}
	}
	return pages
}

// vim: ts=4
