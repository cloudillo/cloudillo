// SPDX-FileCopyrightText: Szilárd Hajba
// SPDX-License-Identifier: MPL-2.0

import { sanitizeDocxBody, sanitizeMarkdownHtml } from '../render/sanitize.js'

function parse(html: string): HTMLElement {
	const div = document.createElement('div')
	div.innerHTML = html
	return div
}

describe('sanitizeMarkdownHtml', () => {
	it('opens external links in a new tab without an opener, anchors in place', () => {
		const out = parse(sanitizeMarkdownHtml('<a href="https://x.org">x</a><a href="#x">toc</a>'))
		const [ext, anchor] = out.querySelectorAll('a')
		expect(ext.getAttribute('target')).toBe('_blank')
		expect(ext.getAttribute('rel')).toBe('noopener noreferrer')
		expect(anchor.hasAttribute('target')).toBe(false)
		expect(anchor.hasAttribute('rel')).toBe(false)
	})

	it('strips forms, inputs and style', () => {
		const out = parse(
			sanitizeMarkdownHtml('<form><input name="p"></form><style>*{}</style><p>ok</p>')
		)
		expect(out.querySelector('form, input, style')).toBeNull()
		expect(out.textContent).toBe('ok')
	})

	it('drops classes and fixed positioning, keeps other inline style', () => {
		const out = parse(
			sanitizeMarkdownHtml('<div class="c-button" style="position:fixed;color:red">x</div>')
		)
		const div = out.querySelector('div') as HTMLElement
		expect(div.hasAttribute('class')).toBe(false)
		expect(div.style.position).toBe('')
		expect(div.style.color).toBe('red')
	})

	it('opens SVG <a> and <area> links in a new tab', () => {
		const out = parse(
			sanitizeMarkdownHtml(
				'<svg><a href="https://x.org"><text>x</text></a></svg>' +
					'<map name="m"><area href="https://y.org"></map>'
			)
		)
		expect(out.querySelector('svg a')?.getAttribute('target')).toBe('_blank')
		expect(out.querySelector('area')?.getAttribute('target')).toBe('_blank')
	})

	it('strips absolute positioning, z-index and transform', () => {
		const out = parse(
			sanitizeMarkdownHtml(
				'<div style="position:absolute;z-index:9;transform:scale(2);color:red">x</div>' +
					'<p style="position:relative">y</p>'
			)
		)
		const div = out.querySelector('div') as HTMLElement
		expect(div.style.position).toBe('')
		expect(div.style.zIndex).toBe('')
		expect(div.style.transform).toBe('')
		expect(div.style.color).toBe('red')
		expect((out.querySelector('p') as HTMLElement).style.position).toBe('relative')
	})

	it('prefixes ids and rewrites in-page links to match', () => {
		const out = parse(
			sanitizeMarkdownHtml(
				'<h2 id="popper-container">h</h2><a href="#popper-container">t</a>'
			)
		)
		expect(out.querySelector('h2')?.id).toBe('user-content-popper-container')
		expect(out.querySelector('a')?.getAttribute('href')).toBe('#user-content-popper-container')
	})
})

describe('sanitizeDocxBody', () => {
	it('keeps inline style and data: images, drops forms and handlers', () => {
		const body = parse(
			'<p style="color: red" onclick="alert(1)">t</p>' +
				'<img src="data:image/png;base64,AAAA"><form><input></form>'
		)
		sanitizeDocxBody(body)
		const p = body.querySelector('p')
		expect(p?.getAttribute('style')).toBe('color: red')
		expect(p?.hasAttribute('onclick')).toBe(false)
		expect(body.querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,AAAA')
		expect(body.querySelector('form, input')).toBeNull()
	})

	it('drops a <style> element but keeps style attributes', () => {
		const body = parse('<style>body{display:none}</style><p style="color: red">t</p>')
		sanitizeDocxBody(body)
		expect(body.querySelector('style')).toBeNull()
		expect(body.querySelector('p')?.getAttribute('style')).toBe('color: red')
	})

	it('keeps docx classes, drops app classes and sticky positioning', () => {
		const body = parse(
			'<p class="docx_heading1 c-button" style="position:sticky">t</p><span class="c-panel">s</span>'
		)
		sanitizeDocxBody(body)
		const p = body.querySelector('p') as HTMLElement
		expect(p.className).toBe('docx_heading1')
		expect(p.style.position).toBe('')
		expect(body.querySelector('span')?.hasAttribute('class')).toBe(false)
	})
})

// vim: ts=4
