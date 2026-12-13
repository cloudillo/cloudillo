// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

// App glyphs and file placeholders, gathered from the manifests. The shell fills this from its
// registry and forwards it to iframe apps in the bus init payload. Shaped for useSyncExternalStore.

import type { AppManifest, AppVisuals, FilePlaceholderSpec, VisualShape } from '@cloudillo/types'
import { tVisualShape } from '@cloudillo/types'
import * as T from '@symbion/runtype'

let visuals: AppVisuals = { glyphs: {}, types: {} }
const listeners = new Set<() => void>()

export function getAppVisuals(): AppVisuals {
	return visuals
}

export function setAppVisuals(v: AppVisuals) {
	// a push with nothing new must not wake every icon
	if (JSON.stringify(v) === JSON.stringify(visuals)) return
	visuals = v
	for (const cb of listeners) cb()
}

export function subscribeAppVisuals(cb: () => void): () => void {
	listeners.add(cb)
	return () => {
		listeners.delete(cb)
	}
}

type ContentTypeHandler = NonNullable<AppManifest['contentTypes']>[number]

/**
 * mimeType → owning app. First claim wins; a later `primary` claim takes over only from a
 * non-primary owner, so a second primary cannot steal it. Shared by the shell's mime map.
 */
export function mimeOwners(
	manifests: AppManifest[]
): Record<string, { app: AppManifest; ct: ContentTypeHandler }> {
	const out: Record<string, { app: AppManifest; ct: ContentTypeHandler }> = {}
	for (const app of manifests) {
		for (const ct of app.contentTypes ?? []) {
			// Would set the prototype rather than a key
			if (ct.mimeType === '__proto__') continue
			const cur = out[ct.mimeType]
			if (!cur || (ct.priority === 'primary' && cur.ct.priority !== 'primary')) {
				out[ct.mimeType] = { app, ct }
			}
		}
	}
	return out
}

// Caps on what a manifest may forward to every app: an oversized sketch is dropped, not drawn
const MAX_SHAPES = 64
const MAX_PATH = 1024
const MAX_GLYPHS = 128
const MAX_TYPES = 256
const MAX_MIME = 128
// app ids end up in CSS class names (`fp-<app>`)
const APP_ID = /^[a-z0-9-]{1,64}$/
const fits = (shapes: VisualShape[]) =>
	shapes.length <= MAX_SHAPES && shapes.every((s) => !s.d || s.d.length <= MAX_PATH)

const isObj = (v: unknown): v is Record<string, unknown> =>
	!!v && typeof v === 'object' && !Array.isArray(v)

/** A whole shape list, or undefined: one bad or oversized shape drops the list, never part of it */
function sanitizeShapes(raw: unknown): VisualShape[] | undefined {
	if (!Array.isArray(raw) || raw.length > MAX_SHAPES) return
	const out: VisualShape[] = []
	for (const s of raw) {
		const r = T.decode(tVisualShape, s, { unknownFields: 'drop' })
		if (!T.isOk(r)) return
		out.push(r.ok)
	}
	return fits(out) ? out : undefined
}

function sanitizePlaceholder(raw: unknown): FilePlaceholderSpec | undefined {
	if (!isObj(raw)) return
	const shapes = sanitizeShapes(raw.shapes)
	if (!shapes) return
	if (raw.base === undefined) return { shapes }
	return raw.base === 'portrait' || raw.base === 'landscape'
		? { base: raw.base, shapes }
		: undefined
}

/**
 * Lenient, capped copy of untrusted visuals (a manifest, or the bus init payload): whatever
 * does not validate is dropped on its own, so one bad or newer shape never fails the rest.
 */
export function sanitizeAppVisuals(raw: unknown): AppVisuals {
	const out: AppVisuals = { glyphs: {}, types: {} }
	if (!isObj(raw)) return out
	if (isObj(raw.glyphs)) {
		let n = 0
		for (const [id, g] of Object.entries(raw.glyphs)) {
			if (n >= MAX_GLYPHS) break
			const shapes = APP_ID.test(id) ? sanitizeShapes(g) : undefined
			if (shapes) {
				out.glyphs[id] = shapes
				n++
			}
		}
	}
	if (isObj(raw.types)) {
		let n = 0
		for (const [mt, t] of Object.entries(raw.types)) {
			if (n >= MAX_TYPES) break
			if (
				mt === '__proto__' ||
				mt.length > MAX_MIME ||
				!isObj(t) ||
				typeof t.app !== 'string' ||
				!APP_ID.test(t.app)
			)
				continue
			out.types[mt] = { app: t.app, placeholder: sanitizePlaceholder(t.placeholder) }
			n++
		}
	}
	return out
}

/** First glyph of an app id wins; mimeType owners as `mimeOwners` */
export function appVisualsFromManifests(manifests: AppManifest[]): AppVisuals {
	const out: AppVisuals = { glyphs: {}, types: {} }
	for (const m of manifests) {
		if (m.glyph && !Object.hasOwn(out.glyphs, m.id)) out.glyphs[m.id] = m.glyph
	}
	for (const [mt, { app, ct }] of Object.entries(mimeOwners(manifests))) {
		out.types[mt] = { app: app.id, placeholder: ct.placeholder }
	}
	return sanitizeAppVisuals(out)
}

/** A faint `fp-ink` text bar of a file placeholder (120×90 box) */
export const ink = (x: number, y: number, width: number, height = 3, rx = 1.5): VisualShape => ({
	el: 'rect',
	cls: 'fp-ink',
	x,
	y,
	width,
	height,
	rx
})

/** Text document sketch: quillo's, and plain text's (which no app owns) */
export const TEXT_PLACEHOLDER: FilePlaceholderSpec = {
	base: 'portrait',
	shapes: [
		ink(43, 26, 22, 5, 2),
		ink(43, 36, 34),
		ink(43, 42, 34),
		ink(43, 48, 22),
		ink(43, 58, 34),
		ink(43, 64, 18)
	]
}

// vim: ts=4
