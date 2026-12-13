// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import type { AppManifest, VisualShape } from '@cloudillo/types'
import * as T from '@symbion/runtype'

import {
	appVisualsFromManifests,
	getAppVisuals,
	sanitizeAppVisuals,
	setAppVisuals,
	subscribeAppVisuals
} from '../app-visuals.js'
import { tAuthInitRes } from '../message-bus/types.js'

const G: VisualShape[] = [{ el: 'rect', cls: 'gf', x: 1 }]
const P = { shapes: [{ el: 'path', cls: 'fp-ink', d: 'M0 0' }] as VisualShape[] }

function m(id: string, extra: Partial<AppManifest> = {}): AppManifest {
	return { id, name: id, version: '1.0.0', kind: 'bundled', ...extra }
}

describe('appVisualsFromManifests', () => {
	it('maps glyphs and content types', () => {
		const v = appVisualsFromManifests([
			m('a', { glyph: G, contentTypes: [{ mimeType: 'cloudillo/a', placeholder: P }] })
		])
		expect(v.glyphs).toEqual({ a: G })
		expect(v.types['cloudillo/a']).toEqual({ app: 'a', placeholder: P })
	})

	it('lets a primary handler win a shared mimeType', () => {
		const v = appVisualsFromManifests([
			m('a', { contentTypes: [{ mimeType: 'text/x' }] }),
			m('b', { contentTypes: [{ mimeType: 'text/x', priority: 'primary' }] }),
			m('c', { contentTypes: [{ mimeType: 'text/x' }] })
		])
		expect(v.types['text/x'].app).toBe('b')
	})

	it('keeps the first glyph and the first primary handler', () => {
		const v = appVisualsFromManifests([
			m('a', { glyph: G, contentTypes: [{ mimeType: 'text/x', priority: 'primary' }] }),
			m('a', { glyph: [], contentTypes: [{ mimeType: 'text/x', priority: 'primary' }] }),
			m('b', { contentTypes: [{ mimeType: 'text/x', priority: 'primary' }] })
		])
		expect(v.glyphs.a).toEqual(G)
		expect(v.types['text/x'].app).toBe('a')
	})

	it('drops oversized glyphs and placeholders', () => {
		const many = Array.from({ length: 65 }, () => G[0])
		const long = {
			shapes: [{ el: 'path', cls: 'fp-ink', d: 'M0 0'.repeat(300) }] as VisualShape[]
		}
		const v = appVisualsFromManifests([
			m('a', { glyph: many, contentTypes: [{ mimeType: 'text/x', placeholder: long }] })
		])
		expect(v.glyphs).toEqual({})
		expect(v.types['text/x']).toEqual({ app: 'a', placeholder: undefined })
	})

	it('skips manifests without visuals', () => {
		expect(appVisualsFromManifests([m('a')])).toEqual({ glyphs: {}, types: {} })
	})
})

describe('sanitizeAppVisuals', () => {
	it('drops only the glyph with an unknown cls or el', () => {
		const v = sanitizeAppVisuals({
			glyphs: {
				a: G,
				b: [{ el: 'rect', cls: 'evil" onload="x' }],
				c: [G[0], { el: 'script', cls: 'gf' }]
			},
			types: {}
		})
		expect(v.glyphs).toEqual({ a: G })
	})

	it('drops bad app ids', () => {
		const glyphs = JSON.parse('{"a b": [], "__proto__": [], "ok": []}')
		const v = sanitizeAppVisuals({
			glyphs,
			types: {
				'text/x': { app: 'a b' },
				'text/y': { app: '__proto__' },
				'text/z': { app: 'ok' }
			}
		})
		expect(Object.keys(v.glyphs)).toEqual(['ok'])
		expect(Object.keys(v.types)).toEqual(['text/z'])
	})

	it('drops a __proto__ mimeType', () => {
		const fromManifest = appVisualsFromManifests([
			m('a', { contentTypes: [{ mimeType: '__proto__', priority: 'primary' }] })
		])
		const fromRaw = sanitizeAppVisuals({
			glyphs: {},
			types: JSON.parse('{"__proto__": {"app": "ok"}}')
		})
		for (const v of [fromManifest, fromRaw]) {
			expect(Object.getPrototypeOf(v.types)).toBe(Object.prototype)
			expect(Object.hasOwn(v.types, '__proto__')).toBe(false)
		}
	})

	it('caps the glyph count', () => {
		const glyphs = Object.fromEntries(Array.from({ length: 200 }, (_, i) => [`a${i}`, G]))
		expect(Object.keys(sanitizeAppVisuals({ glyphs, types: {} }).glyphs)).toHaveLength(128)
	})

	it('gives empty visuals for non-objects', () => {
		for (const raw of [null, 'x', 1, [], { glyphs: 1 }]) {
			expect(sanitizeAppVisuals(raw)).toEqual({ glyphs: {}, types: {} })
		}
	})

	it('does not wake listeners for an equal payload', () => {
		const v = sanitizeAppVisuals({ glyphs: { a: G }, types: {} })
		setAppVisuals(v)
		let calls = 0
		const off = subscribeAppVisuals(() => {
			calls++
		})
		setAppVisuals(JSON.parse(JSON.stringify(v)))
		expect(calls).toBe(0)
		setAppVisuals({ glyphs: {}, types: {} })
		expect(calls).toBe(1)
		expect(getAppVisuals()).toEqual({ glyphs: {}, types: {} })
		off()
	})
})

describe('auth:init.res', () => {
	it('still decodes with invalid appVisuals', () => {
		const r = T.decode(tAuthInitRes, {
			cloudillo: true,
			v: 2,
			type: 'auth:init.res',
			replyTo: 1,
			ok: true,
			data: { idTag: 'a.b', theme: 'glass', appVisuals: { glyphs: { a: [{ el: 'nope' }] } } }
		})
		expect(T.isOk(r)).toBe(true)
	})
})

// vim: ts=4
