// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

/** File-type icons and placeholders resolve through the manifest visuals, never federated input. */

import { jest } from '@jest/globals'
import { act, render } from '@testing-library/react'
import * as React from 'react'

jest.unstable_mockModule('@cloudillo/core', async () => ({
	...(await (await import('./helpers.js')).coreSubmodules())
}))

const { setAppVisuals } = await import('@cloudillo/core')
const { AppIcon } = await import('../components/AppIcon/AppIcon.js')
const { FileTypeIcon } = await import('../components/AppIcon/FileTypeIcon.js')
const { FilePlaceholder } = await import('../components/AppIcon/FilePlaceholder.js')
const { BUILTIN_GLYPHS } = await import('../components/AppIcon/glyphs.js')

const QUILLO_D = 'M1 2h3z'

beforeEach(() => {
	setAppVisuals({ glyphs: {}, types: {} })
})

function paths(container: HTMLElement) {
	return Array.from(container.querySelectorAll('path')).map((p) => p.getAttribute('d'))
}

describe('AppIcon', () => {
	it('draws the generic glyph for an unknown app before any visuals arrive', () => {
		const { container } = render(<AppIcon app="nope" />)
		const generic = BUILTIN_GLYPHS.generic.filter((s) => s.el === 'path').map((s) => s.d)
		expect(paths(container)).toEqual(generic)
	})
})

describe('FileTypeIcon', () => {
	it('draws the generic glyph for an unregistered cloudillo type', () => {
		const { container } = render(<FileTypeIcon contentType="cloudillo/evil" tile={false} />)
		const generic = BUILTIN_GLYPHS.generic.filter((s) => s.el === 'path').map((s) => s.d)
		expect(paths(container)).toEqual(generic)
	})

	it('ignores inherited keys', () => {
		const { container } = render(<FileTypeIcon contentType="cloudillo/constructor" />)
		expect(container.querySelector('svg')).not.toBeNull()
	})

	it("draws the owning app's glyph once visuals arrive", () => {
		const { container } = render(<FileTypeIcon contentType="cloudillo/quillo" tile={false} />)
		act(() => {
			setAppVisuals({
				glyphs: { quillo: [{ el: 'path', cls: 'gf', edge: 'fg', sw: 2, d: QUILLO_D }] },
				types: { 'cloudillo/quillo': { app: 'quillo' } }
			})
		})
		const p = container.querySelector('path')
		expect(paths(container)).toEqual([QUILLO_D])
		expect(p?.getAttribute('class')).toBe('gf e-fg')
		expect(p?.getAttribute('style')).toContain('stroke-width: 2')
	})
})

describe('FilePlaceholder', () => {
	it('draws the builtin text sketch for text/plain', () => {
		const { container } = render(<FilePlaceholder contentType="text/plain" />)
		const svg = container.querySelector('svg')
		expect(svg?.getAttribute('class')).toBe('c-file-placeholder fp-text')
		expect(svg?.querySelectorAll('.fp-ink')).toHaveLength(6)
	})

	it("uses the owning manifest's placeholder", () => {
		setAppVisuals({
			glyphs: {},
			types: {
				'cloudillo/x': {
					app: 'x',
					placeholder: {
						base: 'landscape',
						shapes: [{ el: 'circle', cls: 'fp-ink', r: 3, rot: 5 }]
					}
				}
			}
		})
		const { container } = render(<FilePlaceholder contentType="cloudillo/x" />)
		expect(container.querySelector('svg')?.getAttribute('class')).toContain('fp-x')
		expect(container.querySelector('circle')?.getAttribute('transform')).toBe('rotate(5 60 45)')
	})
})

// vim: ts=4
