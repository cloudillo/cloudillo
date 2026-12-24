// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** xlsx border styles */
export const BORDER_STYLES = [
	'thin',
	'medium',
	'thick',
	'dashed',
	'dotted',
	'double',
	'hair',
	'mediumDashed',
	'dashDot',
	'mediumDashDot',
	'dashDotDot',
	'mediumDashDotDot',
	'slantDashDot'
] as const
export type BorderStyle = (typeof BORDER_STYLES)[number]

/** Excel's font size range, pt */
export const MIN_FONT_SIZE = 1
export const MAX_FONT_SIZE = 409

/** Excel's limit for the length of a number format */
export const MAX_NUM_FMT = 255

export interface Border {
	style: BorderStyle
	color?: string
}

export interface Borders {
	t?: Border
	r?: Border
	b?: Border
	l?: Border
}

/** Cell style; an absent property means the default */
export interface Style {
	fontFamily?: string
	fontSize?: number // pt
	bold?: boolean
	italic?: boolean
	underline?: boolean
	strike?: boolean
	color?: string // font colour, CSS colour string
	fill?: string // background, CSS colour string
	hAlign?: 'left' | 'center' | 'right' | 'justify'
	vAlign?: 'top' | 'middle' | 'bottom'
	wrap?: boolean
	rotation?: number // degrees, -90..90
	numFmt?: string // Excel number format code
	borders?: Borders
}

/** Partial update: `undefined` keeps, `null` clears (per border side too) */
export type StylePatch = {
	[K in Exclude<keyof Style, 'borders'>]?: Style[K] | null
} & {
	borders?: { [S in keyof Borders]?: Border | null } | null
}

/** Content hash of a canonical `Style` — the `styleReg` key */
export type StyleId = string & { readonly __brand: 'StyleId' }

const isEmpty = (v: unknown) =>
	v === undefined ||
	v === null ||
	v === false ||
	v === '' ||
	(typeof v === 'object' && Object.keys(v as object).length === 0)

/** Recursively drop empty values (undefined/null/false/''/{}) and sort keys */
function canonical(v: unknown): unknown {
	if (typeof v !== 'object' || v === null) return v
	const out: Record<string, unknown> = {}
	for (const k of Object.keys(v).sort()) {
		const c = canonical((v as Record<string, unknown>)[k])
		if (!isEmpty(c)) out[k] = c
	}
	return out
}

export function canonicalStyle(style: Style): Style {
	return canonical(style) as Style
}

/** Colours come from peers and the PDF export skips `sanitizeSvg`: allow-list them */
export function safeColor<D extends string | undefined>(c: unknown, d: D): string | D {
	// no colour is this long, and consumers match the result again with slower patterns
	if (typeof c !== 'string' || c.length > 64) return d
	const s = c.trim()
	return /^(#[0-9a-f]{3,8}|rgba?\([\d\s.,%]+\)|[a-z]+)$/i.test(s) ? s : d
}

const oneOf = <T>(v: unknown, known: readonly T[]) => known.find((k) => k === v)
const text = (v: unknown, max: number) => (typeof v === 'string' && v.length <= max ? v : undefined)
const clamped = (v: unknown, min: number, max: number) =>
	typeof v === 'number' && Number.isFinite(v) ? Math.max(min, Math.min(max, v)) : undefined
const flag = (v: unknown) => v === true || undefined
const record = (v: unknown) =>
	typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : undefined

function decodeBorder(u: unknown): Border | undefined {
	const b = record(u)
	const style = oneOf(b?.style, BORDER_STYLES)
	return style && { style, color: safeColor(b?.color, undefined) }
}

/** The valid part of a stored style (any peer can write one); canonical, never throws */
export function decodeStyle(u: unknown): Style {
	const s = record(u)
	if (!s) return {}
	const b = record(s.borders)
	return canonicalStyle({
		fontFamily: text(s.fontFamily, 64),
		fontSize: clamped(s.fontSize, MIN_FONT_SIZE, MAX_FONT_SIZE),
		bold: flag(s.bold),
		italic: flag(s.italic),
		underline: flag(s.underline),
		strike: flag(s.strike),
		color: safeColor(s.color, undefined),
		fill: safeColor(s.fill, undefined),
		hAlign: oneOf(s.hAlign, ['left', 'center', 'right', 'justify'] as const),
		vAlign: oneOf(s.vAlign, ['top', 'middle', 'bottom'] as const),
		wrap: flag(s.wrap),
		rotation: clamped(s.rotation, -90, 90),
		numFmt: text(s.numFmt, MAX_NUM_FMT),
		borders: b && {
			t: decodeBorder(b.t),
			r: decodeBorder(b.r),
			b: decodeBorder(b.b),
			l: decodeBorder(b.l)
		}
	})
}

/** cyrb53 (53-bit non-cryptographic hash), base36 */
function cyrb53(str: string): string {
	let h1 = 0xdeadbeef
	let h2 = 0x41c6ce57
	for (let i = 0; i < str.length; i++) {
		const ch = str.charCodeAt(i)
		h1 = Math.imul(h1 ^ ch, 2654435761)
		h2 = Math.imul(h2 ^ ch, 1597334677)
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909)
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909)
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)
}

/** Stable short id: cyrb53 of the canonical (sorted-key) JSON */
export function styleId(style: Style): StyleId {
	return cyrb53(JSON.stringify(canonicalStyle(style))) as StyleId
}

/** Adds `s` to `reg`; undefined for the default style, which needs no entry */
export function registerStyle(reg: Record<string, Style>, s: Style): StyleId | undefined {
	const c = canonicalStyle(s)
	if (!Object.keys(c).length) return undefined
	const id = styleId(c)
	reg[id] ??= c
	return id
}

/** Apply `patch` over `base`; the result is canonical */
export function mergeStyle(base: Style, patch: StylePatch): Style {
	const { borders, ...rest } = patch
	const out: Record<string, unknown> = { ...base }
	for (const [k, v] of Object.entries(rest)) {
		if (v !== undefined) out[k] = v
	}
	if (borders === null) out.borders = undefined
	else if (borders) {
		const b: Record<string, unknown> = { ...base.borders }
		for (const [side, v] of Object.entries(borders)) {
			if (v !== undefined) b[side] = v
		}
		out.borders = b
	}
	return canonicalStyle(out as Style)
}
