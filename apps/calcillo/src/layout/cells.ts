// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// Cell boxes for any painter (canvas, SVG, PDF): position, text, alignment and Excel
// text overflow. No React, no DOM, no Yjs — text measuring is injected.

import type { Scalar } from '../engine/value'
import type { CfIcon, CfResult } from '../format/condfmt'
import { type CellInput, decodeRunStyle } from '../model/cell'
import type { ColId, RowId, SheetId } from '../model/ids'
import type { RankRange } from '../model/range'
import type { Hyperlink } from '../model/records'
import {
	type Border,
	type BorderStyle,
	MAX_FONT_SIZE,
	MIN_FONT_SIZE,
	type Style
} from '../model/style'
import type { CellDisplay, SheetSession } from '../session/session'
import type { AxisLayout } from './geometry'
import type { MergeIndex } from './merges'
import type { TextRun } from './runs'

/** Horizontal text padding inside a cell, px */
export const CELL_PAD = 3
/** Excel's default font size, pt */
export const DEFAULT_FONT_SIZE = 11

export interface SheetGeometry {
	rows: AxisLayout<RowId>
	cols: AxisLayout<ColId>
	merges: MergeIndex
	/** Text width in px; default estimates 0.6em per character */
	measure?: (text: string, style: Style) => number
	/** Stored hyperlink of a cell (injected: layout reads no Yjs) */
	link?: (row: RowId, col: ColId) => Hyperlink | undefined
}

/** Link text colour (readable on light and dark backgrounds) */
export const LINK_COLOR = '#3b82f6'
const LINK_SCHEMES = new Set(['http:', 'https:', 'mailto:'])

/** The normalized URL when it may be navigated (http, https, mailto), else null (plain text) */
export function safeLinkUrl(url: string): string | null {
	try {
		const u = new URL(url.trim())
		return LINK_SCHEMES.has(u.protocol) ? u.href : null
	} catch {
		return null
	}
}

/** Stored link of cell (r, c) — a merge's link is its top-left's */
function linkOf(geom: SheetGeometry, r: number, c: number): Hyperlink | undefined {
	const m = geom.merges.mergeAt(r, c)
	const row = geom.rows.ids.idAt(m ? m.r0 : r)
	const col = geom.cols.ids.idAt(m ? m.c0 : c)
	return row && col ? geom.link?.(row, col) : undefined
}

/** Navigable link of cell (r, c); null when none or unsafe */
export function linkAt(geom: SheetGeometry, r: number, c: number): string | null {
	const link = linkOf(geom, r, c)
	return link ? safeLinkUrl(link.url) : null
}

/** Tooltip of the link `linkAt` gives; '' when there is none (any peer can store a non-string) */
export function linkTip(geom: SheetGeometry, r: number, c: number): string {
	const tip: unknown = linkAt(geom, r, c) && linkOf(geom, r, c)?.tooltip
	return typeof tip === 'string' ? tip : ''
}

export interface Viewport {
	/** Visible ranks, normalized, inclusive */
	range: RankRange
	geom: SheetGeometry
}

export interface Rect {
	x: number
	y: number
	w: number
	h: number
}

export type HAlign = 'left' | 'center' | 'right'

/** One painted cell (a merge is one box at its top-left rank); coordinates are sheet px */
export interface CellBox extends Rect {
	r: number
	c: number
	text: string
	/** Mixed formatting (rich-text input only); styles are complete, link and CF included */
	runs?: TextRun[]
	style: Style
	align: HAlign
	color?: string
	/** Conditional formatting; its `patch` is already merged into `style` and `color` */
	cf?: CfResult
	/** Navigable hyperlink (safe scheme only; underline + LINK_COLOR already applied) */
	link?: Hyperlink
	/** px the text spills into empty neighbours */
	overflowLeft: number
	overflowRight: number
	/** Text clip: the box widened by the overflow */
	clip: Rect
}

export function fontPx({ fontSize }: Style): number {
	// peer data: anything may be stored
	const ok = typeof fontSize === 'number' && Number.isFinite(fontSize) && fontSize > 0
	const pt = ok ? Math.max(MIN_FONT_SIZE, Math.min(fontSize, MAX_FONT_SIZE)) : DEFAULT_FONT_SIZE
	return (pt * 4) / 3
}

/** xlsx border style → [line width, dash pattern] */
const BORDER_LINE: Record<BorderStyle, [width: number, dash: number[]]> = {
	thin: [1, []],
	hair: [1, [1, 2]],
	dotted: [1, [2, 2]],
	dashed: [1, [3, 3]],
	dashDot: [1, [2, 5, 2]],
	dashDotDot: [1, [2, 2, 5, 2, 2]],
	double: [1, []],
	medium: [2, []],
	mediumDashed: [2, [3, 3]],
	mediumDashDot: [2, [2, 5, 2]],
	mediumDashDotDot: [2, [2, 2, 5, 2, 2]],
	slantDashDot: [2, [2, 5, 2]],
	thick: [3, []]
}

type Line = [x1: number, y1: number, x2: number, y2: number]

/** One border side along (x1, y1)–(x2, y2), shared by the canvas grid and the SVG embed */
export function borderStroke(
	{ style }: Border,
	...[x1, y1, x2, y2]: Line
): { width: number; dash: number[]; lines: Line[] } {
	const [width, dash] = BORDER_LINE[style]
	if (style !== 'double') return { width, dash, lines: [[x1, y1, x2, y2]] }
	// two hairlines either side of the gridline
	const dx = y1 === y2 ? 0 : 1
	const dy = y1 === y2 ? 1 : 0
	const lines: Line[] = [
		[x1 - dx, y1 - dy, x2 - dx, y2 - dy],
		[x1 + dx, y1 + dy, x2 + dx, y2 + dy]
	]
	return { width, dash, lines }
}

const ICON_COLOR: Record<CfIcon, string> = {
	arrowDown: '#c0392b',
	arrowSide: '#e6a817',
	arrowUp: '#27ae60',
	lightRed: '#c0392b',
	lightYellow: '#e6a817',
	lightGreen: '#27ae60'
}

/** What placing an icon needs of a cell's box */
type IconBox = Pick<CellBox, 'x' | 'y' | 'h' | 'style'>

const iconSize = (box: IconBox) => Math.min(box.h - 6, fontPx(box.style))

export type IconShape = { fill: string } & (
	| { points: [x: number, y: number][] }
	| { points?: undefined; cx: number; cy: number; r: number }
)

/** CF icon at the cell's left edge, vertically centred (left-aligned text moves past it) */
export function iconShape(box: IconBox, name: CfIcon): IconShape | null {
	const s = iconSize(box)
	if (s <= 0) return null
	const x = box.x + CELL_PAD
	const y = box.y + (box.h - s) / 2
	const fill = Object.hasOwn(ICON_COLOR, name) ? ICON_COLOR[name] : '#888'
	const poly = (...points: [number, number][]): IconShape => ({ fill, points })
	if (name === 'arrowUp') return poly([x + s / 2, y], [x + s, y + s], [x, y + s])
	if (name === 'arrowDown') return poly([x, y], [x + s, y], [x + s / 2, y + s])
	if (name === 'arrowSide') return poly([x, y], [x + s, y + s / 2], [x, y + s])
	return { fill, cx: x + s / 2, cy: y + s / 2, r: s / 2 }
}

/** Width the text of a cell wraps in */
export const textRoom = (box: CellBox) => box.w - 2 * CELL_PAD

/** Degrees the text is turned counterclockwise, -90..90 (peer data: anything may be stored) */
export function rotationOf({ rotation }: Style): number {
	const ok = typeof rotation === 'number' && Number.isFinite(rotation)
	return ok ? Math.max(-90, Math.min(90, rotation)) : 0
}

/** Left end, centre or right end of the text, as `box.align` says */
function textX(box: CellBox): number {
	if (box.align === 'left') {
		return box.x + CELL_PAD + (box.cf?.icon ? iconSize(box) + CELL_PAD : 0)
	}
	return box.align === 'right' ? box.x + box.w - CELL_PAD - 1 : box.x + box.w / 2
}

/** Top of a text `height` px high, as `vAlign` says */
function textTop({ y, h, style }: CellBox, height: number): number {
	if (style.vAlign === 'top') return y + 2
	return style.vAlign === 'middle' ? y + (h - height) / 2 : y + h - 3 - height
}

/**
 * Centre of a `w` × `h` text block turned by `deg` (see `rotationOf`): what it covers then is
 * aligned in the cell like unturned text
 */
// Turned text breaks only at newlines and is clipped to its own cell. Excel wraps it to
// the row height and lets slanted text run into empty neighbours; add that if it matters
export function rotatedBlock(
	box: CellBox,
	w: number,
	h: number,
	deg: number
): { cx: number; cy: number } {
	const a = (deg * Math.PI) / 180
	const sin = Math.abs(Math.sin(a))
	const cos = Math.abs(Math.cos(a))
	const bw = w * cos + h * sin
	const bh = w * sin + h * cos
	const x = textX(box)
	const cx = box.align === 'left' ? x + bw / 2 : box.align === 'right' ? x - bw / 2 : x
	return { cx, cy: textTop(box, bh) + bh / 2 }
}

/** Where `lines` lines of text go: `x` is their left end, centre or right end, as `box.align` says */
export function textBlock(
	box: CellBox,
	lines: number
): { x: number; top: number; lineHeight: number; height: number } {
	const lineHeight = Math.round(fontPx(box.style) * 1.2)
	const height = lines * lineHeight
	return { x: textX(box), top: textTop(box, height), lineHeight, height }
}

/** Headless text width: 0.6em per character */
export const estimateWidth = (text: string, style: Style) => text.length * fontPx(style) * 0.6

/** What a painter draws: the cell's runs, or its whole text as one */
export const boxRuns = (box: CellBox): TextRun[] =>
	box.runs ?? [{ text: box.text, style: { ...box.style, color: box.color } }]

/** Runs of a rich-text input: `base`, then the run's attributes, then the CF patch */
function richRuns(
	input: CellInput | undefined,
	text: string,
	base: Style,
	patch: Style | undefined
): TextRun[] | undefined {
	if (!input || !('rt' in input)) return undefined
	const runs: TextRun[] = []
	for (const { insert, attributes } of input.rt) {
		if (typeof insert !== 'string' || !insert) continue
		runs.push({ text: insert, style: { ...base, ...decodeRunStyle(attributes), ...patch } })
	}
	// a number format may have changed the text (`"No. "@`): then the runs do not apply
	return runs.map((r) => r.text).join('') === text ? runs : undefined
}

const EMPTY: CellDisplay = { text: '', value: null, style: {} }

function displayAt(
	session: SheetSession,
	sheetId: SheetId,
	geom: SheetGeometry,
	r: number,
	c: number
): CellDisplay {
	const row = geom.rows.ids.idAt(r)
	const col = geom.cols.ids.idAt(c)
	return row && col ? session.display(sheetId, row, col) : EMPTY // virtual tail
}

function defaultAlign(value: Scalar): HAlign {
	if (typeof value === 'number') return 'right'
	if (typeof value === 'boolean' || (value !== null && typeof value === 'object')) return 'center'
	return 'left'
}

/** px gained by spilling from column `c` in `dir`, up to `need`; stops at content or a merge */
function spill(
	session: SheetSession,
	sheetId: SheetId,
	geom: SheetGeometry,
	r: number,
	c: number,
	dir: 1 | -1,
	need: number
): number {
	let got = 0
	for (let k = c + dir; k >= 0 && got < need; k += dir) {
		if (k >= geom.cols.length) return need // the virtual tail is always blank
		if (geom.merges.mergeAt(r, k) || displayAt(session, sheetId, geom, r, k).text) break
		got += geom.cols.sizeOf(k)
	}
	return Math.min(got, need)
}

/** Digits are narrower than the average character of `estimateWidth` */
const estimateDigits = (text: string, style: Style) => text.length * fontPx(style) * 0.55

/** The text of a number, or `###` when it is wider than `room`: a cut number reads as another one */
// Excel first rounds a General number to the width; add that if ### shows too often
function fitNumber({ text, style }: CellDisplay, room: number, geom: SheetGeometry): string {
	if (!text || rotationOf(style)) return text
	const { measure = estimateWidth } = geom
	const width = measure === estimateWidth ? estimateDigits : measure
	if (width(text, style) <= room) return text
	return '#'.repeat(Math.max(1, Math.floor(room / width('#', style))))
}

/** Box of cell (r, c); null when covered by a merge or hidden */
export function layoutCell(
	session: SheetSession,
	sheetId: SheetId,
	r: number,
	c: number,
	geom: SheetGeometry
): CellBox | null {
	const { rows, cols, merges } = geom
	const m = merges.mergeAt(r, c)
	if (m && (m.r0 !== r || m.c0 !== c)) return null
	const x = cols.offsetOf(c)
	const y = rows.offsetOf(r)
	const w = cols.offsetOf((m ? m.c1 : c) + 1) - x
	const h = rows.offsetOf((m ? m.r1 : r) + 1) - y
	if (!w || !h) return null

	const rowId = rows.ids.idAt(r)
	const colId = cols.ids.idAt(c)
	const cf = rowId && colId ? session.condFormat(sheetId, rowId, colId) : undefined
	const stored = rowId && colId ? geom.link?.(rowId, colId) : undefined
	const link = stored && safeLinkUrl(stored.url) ? stored : undefined
	const raw = displayAt(session, sheetId, geom, r, c)
	// a link underlines; CF wins over the cell style, the link and the number-format colour (Excel)
	const base = link ? { ...raw.style, underline: true } : raw.style
	const d: CellDisplay = { ...raw, style: cf?.patch ? { ...base, ...cf.patch } : base }
	const fmtColor = cf?.patch?.color ?? (link ? LINK_COLOR : d.color)
	const color = fmtColor ?? d.style.color
	const input = rowId && colId && d.text ? session.input(sheetId, rowId, colId) : undefined
	const text = typeof d.value === 'number' ? fitNumber(d, w - 2 * CELL_PAD, geom) : d.text
	const runs =
		text === d.text ? richRuns(input, d.text, { ...d.style, color }, cf?.patch) : undefined
	const ha = d.style.hAlign
	const align: HAlign = ha && ha !== 'justify' ? ha : ha ? 'left' : defaultAlign(d.value)
	let overflowLeft = 0
	let overflowRight = 0
	// Excel: only unwrapped text overflows; a number that does not fit is `###` (`fitNumber`), and
	// turned text is clipped here (`rotatedBlock`)
	const plain = !d.style.wrap && !rotationOf(d.style)
	if (!m && d.text && typeof d.value === 'string' && plain) {
		const measure = geom.measure ?? estimateWidth
		const textW = runs
			? runs.reduce((sum, r) => sum + measure(r.text, r.style), 0)
			: measure(d.text, d.style)
		const need = textW + 2 * CELL_PAD - w
		if (need > 0) {
			const half = align === 'center' ? need / 2 : need
			if (align !== 'left') overflowLeft = spill(session, sheetId, geom, r, c, -1, half)
			if (align !== 'right') overflowRight = spill(session, sheetId, geom, r, c, 1, half)
		}
	}

	const box: CellBox = {
		r,
		c,
		x,
		y,
		w,
		h,
		text,
		style: d.style,
		align,
		overflowLeft,
		overflowRight,
		clip: { x: x - overflowLeft, y, w: w + overflowLeft + overflowRight, h }
	}
	if (runs) box.runs = runs
	if (color) box.color = color
	if (cf) box.cf = cf
	if (link) box.link = link
	return box
}

/**
 * Boxes for every visible cell of `viewport.range` (empty ones too: fills and borders), a
 * merge once even when its top-left is scrolled out. Covered and hidden cells are skipped.
 */
// Text overflowing *into* the range from a cell outside it is not laid out; the caller widens
// the range by a margin if that pop-in shows
export function layoutViewport(
	session: SheetSession,
	sheetId: SheetId,
	viewport: Viewport
): CellBox[] {
	const { range, geom } = viewport
	const out: CellBox[] = []
	for (let r = range.r0; r <= range.r1; r++) {
		for (let c = range.c0; c <= range.c1; c++) {
			const m = geom.merges.mergeAt(r, c)
			let tr = r
			let tc = c
			if (m && (m.r0 !== r || m.c0 !== c)) {
				// lay out a merge from its first visible cell only
				if (r !== Math.max(m.r0, range.r0) || c !== Math.max(m.c0, range.c0)) continue
				tr = m.r0
				tc = m.c0
			}
			const box = layoutCell(session, sheetId, tr, tc, geom)
			if (box) out.push(box)
		}
	}
	return out
}

// vim: ts=4
